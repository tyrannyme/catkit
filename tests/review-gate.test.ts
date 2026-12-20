import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { rememberAgentRoles } from "../agent/lib/agent-roles.ts";
import type { CheckFacts } from "../agent/lib/model-checks.ts";
import { readyReviewer } from "../agent/lib/ready-review.ts";
import { reviewerTools } from "../agent/lib/review-tools.ts";
import editModel from "../agent/tools/edit_model.ts";
import reviewTool from "../agent/tools/review.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import {
  addModel,
  addRevision,
  createPack,
  getPack,
  findReviewRender,
  savePackModule,
  updateModel,
  updateModelReviews,
  updatePack,
  addReference,
  updateReference,
} from "../src/main/store.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
const soundFacts: CheckFacts = {
  objects: [
    { name: "Body", triangles: 12, degenerate: 0, min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] },
  ],
  materials: ["Wood"],
  parts: 1,
  bounds: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] },
  touch: 0.01,
  pairs: [],
  floating: [],
  overlaps: [],
  gaps: [],
  inverted: [],
};
const render = {
  report: {
    coordinateSystem: "Z-up",
    meshCount: 1,
    vertices: 8,
    triangles: 12,
    bounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] },
    objects: [],
    materials: [],
    warnings: [],
  },
  previewBase64: "AAAA",
};
const approve = '{"verdict":"ready","defects":[]}';

/** A pack in a temporary data folder, with Blender and the reviewer stubbed. */
function gate(t: TestContext) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-review-gate-"));
  process.env.CATKIT_DATA_DIR = directory;
  const stubs = { ...readyReviewer };
  readyReviewer.measure = async () => soundFacts;
  readyReviewer.render = (async () => render) as typeof readyReviewer.render;
  readyReviewer.judge = async () => approve;
  t.after(() => {
    Object.assign(readyReviewer, stubs);
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pack = createPack("Gate");
  const built = (name: string) => {
    const model = addModel(pack.id, name, "A lantern.");
    addRevision(pack.id, model.id, glb, "blender", "Create");
    return model;
  };
  const statusOf = (id: string) => getPack(pack.id).models.find((item) => item.id === id)!.status;
  const ready = (modelId: string) =>
    editModel.execute!({ packId: pack.id, modelId, status: "ready" }, {} as never) as Promise<{
      status: string;
      readyReview: Record<string, unknown> & { verdict: string; next?: string };
    }>;
  return { pack, built, statusOf, ready, directory };
}

const roles = (choice: Record<string, unknown>) => {
  const text = eveMessageBody("gpt-6-luna", "Finish it", [], { roles: choice } as never)
    .message[0]!;
  if (text.type === "text") rememberAgentRoles(text.text);
};
const inSession = (work: (t: TestContext) => Promise<void>) => (t: TestContext) =>
  contextStorage.run(new ContextContainer(), () => work(t));

test(
  "checks that could not run keep a model in progress, whatever the setup allows",
  inSession(async (t) => {
    const { built, ready } = gate(t);
    readyReviewer.measure = async () => {
      throw new Error("Blender is not running");
    };
    let judged = 0;
    readyReviewer.judge = async () => {
      judged += 1;
      return approve;
    };
    for (const choice of [{ reviewUnavailable: "ready" }, { skipReview: true }]) {
      roles(choice);
      const result = await ready(built("Lantern").id);
      assert.equal(result.status, "in-progress");
      assert.equal(result.readyReview.verdict, "unavailable");
      assert.equal(result.readyReview.unchecked, true);
      assert.match(String(result.readyReview.reason), /checks could not run.*not running/);
      assert.match(result.readyReview.next!, /checks could not run/);
    }
    assert.equal(judged, 0, "the reviewer never judges an unchecked model");
  }),
);

test(
  "a revision saved during the review is not marked ready by that review",
  inSession(async (t) => {
    const { pack, built, statusOf, ready } = gate(t);
    const single = built("Lantern");
    readyReviewer.judge = async () => {
      addRevision(pack.id, single.id, glb, "blender", "Newer work");
      return approve;
    };
    const result = await ready(single.id);
    assert.equal(result.status, "in-progress");
    assert.equal(statusOf(single.id), "in-progress");
    assert.equal(result.readyReview.superseded, true);
    assert.match(result.readyReview.next!, /another revision was selected/);

    const batched = built("Lamp");
    readyReviewer.judge = async () => {
      addRevision(pack.id, batched.id, glb, "blender", "Newer work");
      return approve;
    };
    const { reviews } = (await reviewTool.execute!(
      { packId: pack.id, models: [batched.id], scope: "Lamp", mode: "ready" },
      {} as never,
    )) as { reviews: Array<{ status?: string; superseded?: true }> };
    assert.equal(reviews[0]!.status, undefined);
    assert.equal(reviews[0]!.superseded, true);
    assert.equal(statusOf(batched.id), "in-progress");
  }),
);

test(
  "approving a model doesn't cancel the open review of another that shares its module",
  inSession(async (t) => {
    const { pack, built, statusOf, ready } = gate(t);
    const modules = { parts: savePackModule(pack.id, "parts", "RADIUS = 1\n").path };
    const [cup, bowl] = ["Cup", "Bowl"].map((name) => {
      const model = built(name);
      addRevision(pack.id, model.id, glb, "blender", "Use the module", { modules });
      return model;
    });
    readyReviewer.judge = async () => {
      updateModel(pack.id, bowl!.id, { status: "ready" });
      return approve;
    };
    const result = await ready(cup!.id);
    assert.equal(result.readyReview.superseded, undefined);
    assert.equal(statusOf(cup!.id), "ready");

    readyReviewer.judge = async () => {
      updateModel(pack.id, bowl!.id, { brief: "A wider bowl." });
      return approve;
    };
    const changed = await ready(bowl!.id);
    assert.equal(changed.readyReview.superseded, true);
    assert.match(changed.readyReview.next!, /brief, acceptance or references/);
  }),
);

test(
  "rebuilding and approving a model the brief mentions doesn't cancel an open review",
  inSession(async (t) => {
    const { pack, built, statusOf, ready } = gate(t);
    const shade = built("Shade");
    const lantern = built("Lantern");
    updateModel(pack.id, lantern.id, { brief: "A brass lantern to stand beside the Shade." });
    readyReviewer.judge = async () => {
      addRevision(pack.id, shade.id, glb, "blender", "Newer shade");
      updateModel(pack.id, shade.id, { status: "ready" });
      return approve;
    };
    const result = await ready(lantern.id);
    assert.equal(result.readyReview.superseded, undefined);
    assert.equal(statusOf(lantern.id), "ready");
  }),
);

test(
  "a ready model stays ready only on a revision a review approved",
  inSession(async (t) => {
    const { pack, built, statusOf, ready } = gate(t);
    const model = built("Lantern");
    const first = getPack(pack.id).models[0]!.selectedRevisionId!;
    readyReviewer.judge = async () => '{"verdict":"revise","defects":["The handle floats."]}';
    await ready(model.id);
    addRevision(pack.id, model.id, glb, "blender", "Fixed");
    readyReviewer.judge = async () => approve;
    const second = getPack(pack.id).models[0]!.selectedRevisionId!;
    await ready(model.id);
    assert.equal(statusOf(model.id), "ready");

    updateModel(pack.id, model.id, { selectedRevisionId: first });
    assert.equal(statusOf(model.id), "in-progress", "the rejected revision isn't ready");

    updateModel(pack.id, model.id, { selectedRevisionId: second, status: "ready" });
    updateModel(pack.id, model.id, { selectedRevisionId: second });
    assert.equal(statusOf(model.id), "ready", "selecting the same revision changes nothing");
  }),
);

test(
  "a reply CatKit can't read is unavailable, never an approval",
  inSession(async (t) => {
    const { built, ready } = gate(t);
    for (const reply of [
      '{"verdict":"revise","defects":[{"part":"lid","issue":"floats"}]}',
      '{"verdict":"revise"}',
      '{"verdict":"maybe","defects":[]}',
      '{"verdict":"ready","defects":"none"}',
    ]) {
      readyReviewer.judge = async () => reply;
      const result = await ready(built("Lantern").id);
      assert.equal(result.readyReview.verdict, "unavailable", reply);
      assert.equal(result.status, "in-progress", reply);
    }
  }),
);

test(
  "a family defect finds its models by name, and blocks all when it names none",
  inSession(async (t) => {
    const { pack, built } = gate(t);
    const family = async (models: string[]) => {
      const a = built("Pawn A");
      const b = built("Pawn B");
      readyReviewer.judge = async () =>
        JSON.stringify({
          reviews: [a, b].map((model) => ({ modelId: model.id, verdict: "ready", defects: [] })),
          family: [{ defect: "The bases float.", models }],
        });
      const { reviews } = (await reviewTool.execute!(
        { packId: pack.id, models: [a.id, b.id], scope: "Pawns", mode: "ready" },
        {} as never,
      )) as { reviews: Array<{ modelId: string; verdict: string }> };
      return reviews.map((review) => review.verdict);
    };
    assert.deepEqual(await family(["pawn a"]), ["revise", "ready"]);
    assert.deepEqual(await family(["Pawn Z"]), ["revise", "revise"]);
  }),
);

test(
  "a model with nothing built can't be marked ready",
  inSession(async (t) => {
    const { pack, statusOf, ready } = gate(t);
    roles({ reviewUnavailable: "ready" });
    const model = addModel(pack.id, "Empty", "");
    const result = await ready(model.id);
    assert.equal(result.readyReview.verdict, "unavailable");
    assert.equal(statusOf(model.id), "planned");
  }),
);

for (const fallback of ["keep", "ready"]) {
  test(
    `cancelling a review preserves the prior status and history with fallback ${fallback}`,
    inSession(async (t) => {
      const { pack, built, statusOf } = gate(t);
      roles({ reviewUnavailable: fallback });
      const model = built("Lamp");
      const status = fallback === "keep" ? "ready" : "in-progress";
      updateModel(pack.id, model.id, { status });
      for (const tool of ["review", "edit"]) {
        const controller = new AbortController();
        const reason = new Error("Stopped by user");
        readyReviewer.judge = async () => {
          controller.abort(reason);
          if (tool === "review") throw reason;
          return approve;
        };
        const ctx = { abortSignal: controller.signal } as never;
        const result =
          tool === "review"
            ? reviewTool.execute!(
                { packId: pack.id, models: [model.id], mode: "ready", scope: "Lamp" },
                ctx,
              )
            : editModel.execute!({ packId: pack.id, modelId: model.id, status: "ready" }, ctx);
        await assert.rejects(result as Promise<unknown>, reason);
        assert.equal(statusOf(model.id), status);
        assert.equal(getPack(pack.id).models[0]!.reviews?.length ?? 0, 0);
      }
    }),
  );
}

for (const stage of ["measure", "render", "play"] as const) {
  test(
    `cancellation during ${stage} stops the review before judging`,
    inSession(async (t) => {
      const { pack, built } = gate(t);
      const model = built("Lamp");
      if (stage === "play")
        addRevision(
          pack.id,
          model.id,
          fs.readFileSync(new URL("../fixtures/jointed-critter.glb", import.meta.url)),
          "blender",
          "Animated",
        );
      const controller = new AbortController();
      readyReviewer[stage] = async () => {
        controller.abort();
        throw new Error("interrupted");
      };
      await assert.rejects(
        editModel.execute!({ packId: pack.id, modelId: model.id, status: "ready" }, {
          abortSignal: controller.signal,
        } as never) as Promise<unknown>,
        { name: "AbortError" },
      );
    }),
  );
}

test(
  "a missing GLB is unchecked even when unavailable reviews may mark ready",
  inSession(async (t) => {
    const { pack, built, ready, directory } = gate(t);
    roles({ reviewUnavailable: "ready" });
    for (const cached of [false, true]) {
      const model = built("Lamp");
      if (cached) await ready(model.id);
      const revision = getPack(pack.id).models.at(-1)!.revisions[0]!;
      fs.unlinkSync(path.join(directory, "packs", pack.id, revision.path));
      const result = await ready(model.id);
      assert.equal(result.readyReview.unchecked, true);
      assert.equal(result.status, "in-progress");
    }
  }),
);

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1sAAAAASUVORK5CYII=";
for (const field of [
  "budget",
  "pack budget",
  "brief",
  "criteria",
  "reference",
  "reference bytes",
]) {
  test(
    `changing the ${field} during judging supersedes the result`,
    inSession(async (t) => {
      const { pack, built, ready, directory } = gate(t);
      const model = built("Lamp");
      addReference(pack.id, "Sketch", png, "image/png");
      const ref = getPack(pack.id).references[0]!;
      readyReviewer.judge = async () => {
        switch (field) {
          case "budget":
            updateModel(pack.id, model.id, { triangleBudget: 2 });
            break;
          case "pack budget":
            updatePack(pack.id, { triangleBudget: 2 });
            break;
          case "brief":
            updateModel(pack.id, model.id, { brief: "A red lantern." });
            break;
          case "criteria":
            updateModelReviews(pack.id, model.id, { acceptance: { requiredParts: ["Lid"] } });
            break;
          case "reference":
            updateReference(pack.id, ref.id, { note: "Match the brass handle." });
            break;
          case "reference bytes":
            fs.appendFileSync(path.join(directory, "packs", pack.id, ref.path), "updated");
            break;
        }
        return approve;
      };
      const result = await ready(model.id);
      assert.equal(result.readyReview.superseded, true);
      assert.equal(result.status, "in-progress");
      assert.equal(getPack(pack.id).models[0]!.reviews?.length ?? 0, 0);
    }),
  );
}

test(
  "present findings join new defects once, even when the judge says ready",
  inSession(async (t) => {
    const { pack, built, ready } = gate(t);
    for (const defects of [[], ["Handle floats.", "Rim clips."]]) {
      const model = built("Lamp");
      readyReviewer.judge = async () =>
        JSON.stringify({ verdict: "revise", defects: ["Handle floats.", "Base floats."] });
      await ready(model.id);
      updateModel(pack.id, model.id, { brief: "A revised lantern." });
      readyReviewer.judge = async () =>
        JSON.stringify({
          verdict: "ready",
          defects,
          previous: [
            { finding: 1, status: "present" },
            { finding: 2, status: "fixed" },
          ],
        });
      const result = await ready(model.id);
      assert.equal(result.status, "in-progress");
      assert.deepEqual(result.readyReview.defects, defects.length ? defects : ["Handle floats."]);
    }
  }),
);

test(
  "a single candidate must match any supplied identifiers",
  inSession(async (t) => {
    const { built, ready } = gate(t);
    for (const fields of [
      { modelId: "other" },
      { name: "Other" },
      { modelId: "other", name: "Lamp" },
      { modelId: null },
    ]) {
      const model = built("Lamp");
      readyReviewer.judge = async () =>
        JSON.stringify({ ...fields, verdict: "ready", defects: [] });
      const result = await ready(model.id);
      assert.equal(result.readyReview.verdict, "unavailable");
      assert.equal(result.status, "in-progress");
    }
    readyReviewer.judge = async () =>
      JSON.stringify({ verdict: "ready", name: "LAMP", defects: [] });
    assert.equal((await ready(built("Lamp").id)).status, "ready");
  }),
);

for (const source of ["tool", "missing seed", "missing tool"]) {
  test(
    `a changed reference invalidates the review using the bytes seen at the ${source} read`,
    inSession(async (t) => {
      const { pack, built, ready, directory } = gate(t);
      const model = built("Lamp");
      const fromTool = source !== "missing seed";
      for (let i = 0; i < (fromTool ? 5 : 1); i++)
        addReference(pack.id, `Concept ${i}`, png, "image/png");
      const reference = getPack(pack.id).references.at(-1)!;
      const file = path.join(directory, "packs", pack.id, reference.path);
      if (source.startsWith("missing")) fs.unlinkSync(file);
      readyReviewer.judge = async ({ tools }) => {
        if (fromTool) {
          const read = tools!.view_reference!.execute!(
            { referenceId: reference.id },
            {} as never,
          ) as Promise<unknown>;
          if (source === "missing tool") await assert.rejects(read, /ENOENT/);
          else await read;
        }
        fs.writeFileSync(file, "changed");
        return approve;
      };
      const first = await ready(model.id);
      readyReviewer.judge = async () => approve;
      const again = await ready(model.id);
      assert.equal(again.readyReview.carriedOver, undefined);
      assert.equal(first.readyReview.superseded, true);
      assert.equal(again.status, "ready");
    }),
  );
}

test(
  "a twin supplies its own contacts if the first model could not render them",
  inSession(async (t) => {
    const { pack, built } = gate(t);
    const first = built("First");
    const second = built("Second");
    const views: string[] = [];
    const original = readyReviewer.render;
    readyReviewer.render = async (options) => {
      views.push(options.view!);
      if (options.view === "contacts" && options.userPrompt.endsWith("First"))
        throw new Error("render failed");
      return original(options);
    };
    let prompt = "";
    readyReviewer.judge = async (input) => {
      prompt = input.prompt;
      return approve;
    };
    await reviewTool.execute!(
      { packId: pack.id, models: [first.id, second.id], mode: "ready", scope: "Twins" },
      {} as never,
    );
    assert.deepEqual(views, ["review", "contacts", "review", "contacts"]);
    assert.doesNotMatch(prompt, /shares geometry with "First"/);
  }),
);

test(
  "a twin's playback is never reused as contact close-ups",
  inSession(async (t) => {
    const { pack, built } = gate(t);
    const models = [built("First"), built("Second")];
    const animated = fs.readFileSync(new URL("../fixtures/jointed-critter.glb", import.meta.url));
    for (const model of models) addRevision(pack.id, model.id, animated, "blender", "Animated");
    readyReviewer.play = async (packId, modelId, revisionId) => ({
      packId,
      modelId,
      revisionId,
      clips: [],
      framesPerClip: 6,
      views: ["three-quarter", "side"],
      frameSize: 256,
      width: 1536,
      height: 768,
      base64: "RkFNRVM=",
    });
    readyReviewer.judge = async () =>
      JSON.stringify({
        reviews: models.map(({ id }) => ({ modelId: id, verdict: "ready", defects: [] })),
      });
    await reviewTool.execute!(
      { packId: pack.id, models: models.map(({ id }) => id), mode: "ready", scope: "Twins" },
      {} as never,
    );
    const [leader, twin] = getPack(pack.id).models;
    assert.ok(findReviewRender(pack.id, leader!.id, leader!.selectedRevisionId!, "contacts"));
    assert.equal(findReviewRender(pack.id, twin!.id, twin!.selectedRevisionId!, "contacts"), null);
  }),
);

test(
  "view_model renders the revision it looked up even when the selection changes",
  inSession(async (t) => {
    const { pack, built } = gate(t);
    const model = built("Lamp");
    const revision = getPack(pack.id).models[0]!.selectedRevisionId!;
    const other = fs.readFileSync(new URL("../fixtures/cart.glb", import.meta.url));
    const exists = fs.existsSync;
    t.mock.method(fs, "existsSync", (file: fs.PathLike) => {
      if (String(file).endsWith(`${revision}-view-front.png`))
        addRevision(pack.id, model.id, other, "blender", "New");
      return exists(file);
    });
    let rendered: Uint8Array | undefined;
    const { tools } = reviewerTools({
      packId: pack.id,
      candidates: [],
      shown: new Map(),
      render: async (options) => {
        rendered = options.model;
        return readyReviewer.render(options);
      },
    });
    await tools.view_model!.execute!({ modelId: model.id, view: "front" }, {} as never);
    assert.notEqual(getPack(pack.id).models[0]!.selectedRevisionId, revision);
    assert.ok(rendered && glb.equals(rendered));
  }),
);
