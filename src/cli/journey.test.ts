import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { noBlender as skip, shell } from "../../tests/shell.ts";

// What the guide tells a new agent to do, with the guide's own example, in a real Blender.
test(
  "an MCP client and a shell make a small pack together, as the guide says",
  { skip },
  async (t) => {
    const { folder, relay, run } = shell(t);
    const { use } = await relay();
    const textOf = (content: CallToolResult["content"]) =>
      content.map((part) => (part.type === "text" ? part.text : "")).join("");
    const ask = async (name: string, input: object): Promise<Record<string, any>> => {
      const content = await use(name, input);
      const images = content.filter(({ type }) => type === "image").length;
      const answer = JSON.parse(textOf(content));
      // Without a GPU a build can take longer than a call waits.
      return answer.next?.startsWith("get_job")
        ? ask("get_job", { jobId: answer.jobId })
        : { ...answer, images };
    };
    const packId = "Market";
    const guide = textOf(await use("guide", { topic: "blender" }));
    const [parts, crate] = [...guide.matchAll(/```python\n([\s\S]*?)```/g)].map(
      ([, code]) => code!,
    );

    await ask("create_pack", { name: packId, style: "Chunky wood and iron" });
    const size = { width: 0.6, depth: 0.6, height: 0.5, tolerance: 0.1 };
    const models = ["Crate", "Shelf", "Box"].map((name) => ({
      name,
      brief: `A ${name}`,
      ...(name === "Crate" && { acceptance: { size } }),
    }));
    await ask("plan_models", { packId, models });
    await ask("pack_module", { packId, name: "market_parts", code: parts });
    const plain = `from market_parts import box, material
box("Body", (0.8, 0.3, 0.4), (0, 0, 0), material("Wood", "#9a6a3c"))`;
    const built = await ask("build_models", {
      packId,
      models: [
        { model: "Crate", note: "First", code: crate },
        { model: "Shelf", note: "First", code: plain },
        { model: "Box", note: "First", code: plain.replace("box(", "bax(") },
      ],
    });
    assert.deepEqual([built.built, built.failed, built.images], [2, 1, 1]);
    assert.equal(built.models[0].checks, "pass");
    assert.match(built.models[2].error.message, /^NameError: name 'bax' is not defined/);

    // Someone in a shell fixes the failed one and refines another.
    fs.writeFileSync(path.join(folder, "the box.py"), plain);
    const fixed = await run("model", "build", "Box", "--code", "@the box.py", "--note", "First");
    assert.equal(fixed.code, 0, fixed.out);
    const edits = JSON.stringify([{ oldText: "0.8, 0.3, 0.4", newText: "0.8, 0.3, 0.5" }]);
    const refined = await run("model", "refine", "Shelf", "--edits", edits, "--note", "Taller");
    assert.equal(refined.json().geometry.bounds.size[2], 0.5, refined.out);

    const review = await ask("review", { packId, models: ["Crate", "Shelf", "Box"] });
    // The numbered sheet, and each model's close-ups.
    assert.equal(review.images, 4);
    const defects = ["The wood has no grain."];
    const { reviews } = await ask("submit_review", {
      reviewId: review.reviewId,
      independent: true,
      verdicts: [
        { model: "Crate", verdict: "ready" },
        { model: "Shelf", verdict: "ready" },
        { model: "Box", verdict: "revise", defects },
      ],
    });
    assert.deepEqual(
      reviews.map(({ status }: { status: string }) => status),
      ["ready", "ready", "in-progress"],
    );
    const check = await run("pack", "check");
    assert.equal(check.code, 8);
    assert.equal(check.json().readyModels, 2);
    const out = await run("model", "export", "Crate", "Shelf", "--to", "my models");
    assert.equal(out.code, 0, out.out);
    assert.deepEqual(fs.readdirSync(path.join(folder, "my models")).sort(), [
      "crate.glb",
      "shelf.glb",
    ]);
  },
);

test(
  "the kit in the guide snaps together, and its test build finds a bad joint",
  {
    skip,
  },
  async (t) => {
    const { folder, relay, run } = shell(t);
    const { use } = await relay();
    const codeOf = async (topic: string) => {
      const [text] = await use("guide", { topic });
      assert.ok(text?.type === "text");
      return [...text.text.matchAll(/```python\n([\s\S]*?)```/g)].map(([, code]) => code!);
    };
    const [parts] = await codeOf("blender");
    const [kit, marker, together] = await codeOf("kits");
    await run("pack", "create", "Market");
    const grid = { x: 2, z: 2.4 };
    const pivot = { x: "min", y: "center", reason: "Starts at a grid point" };
    const plans = [
      { name: "Wall", brief: "", acceptance: { grid, pivot } },
      {
        name: "Doorway",
        brief: "",
        acceptance: { grid, pivot, requiredParts: ["DoorHinge", "SocketLamp"] },
      },
      { name: "Hut", brief: "" },
    ];
    await run("model", "plan", "--models", JSON.stringify(plans));
    const save = async (name: string, code: string) => {
      fs.writeFileSync(path.join(folder, `${name}.py`), code);
      const saved = await run("module", "save", name, "--code", `@${name}.py`);
      assert.equal(saved.code, 0, saved.out);
    };
    await save("market_parts", parts!);
    await save("hut_kit", kit!);
    const models = [
      { model: "Wall", code: "import hut_kit\nhut_kit.wall()" },
      { model: "Doorway", code: `import hut_kit\nhut_kit.doorway()\n${marker}` },
      { model: "Hut", code: together },
    ];
    const built = await run("model", "build-many", "--models", JSON.stringify(models));
    assert.equal(built.code, 0, built.out);
    // A panel down to the ground lies in one plane with the post's foot: each piece passes alone.
    await save(
      "hut_kit",
      kit!
        .replace("0.16, 0.18, 2.22", "0.16, 0, 2.22")
        .replace("0, 2, 0.22, 0, 0.2", "0, 2, 0.22, 0.02, 0.2"),
    );
    const worse = await run("model", "build-many", "--module", "hut_kit");
    assert.equal(worse.code, 8, worse.out);
    assert.deepEqual(
      worse.json().models.map(({ name, checks }: Record<string, string>) => [name, checks]),
      [
        ["Wall", "pass"],
        ["Doorway", "pass"],
        ["Hut", "fail"],
      ],
    );
    assert.match(worse.json().models[2].errors[0], /Coincident faces: "Panel.*"Post/);
  },
);
