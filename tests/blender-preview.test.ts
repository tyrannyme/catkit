import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  addModel,
  createPack,
  getPack,
  importModel,
  readRevisionScript,
  readRevisionVoxBytes,
  savePackModule,
  updateModel,
} from "../src/main/store.ts";
import createModel from "../agent/tools/blender_create_model.ts";
import refineModel from "../agent/tools/blender_refine_model.ts";
import queryModel from "../agent/tools/blender_query_model.ts";
import { compactBlenderReport } from "../agent/lib/blender-preview.ts";
import { fakeBlender, success } from "./fake-blender.ts";

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

test("creation and refinement return saved-revision previews, with explicit partial failures", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-preview-tools-"));
  const previous = Object.fromEntries(
    ["CATKIT_DATA_DIR", "CATKIT_APP_ROOT"].map((key) => [key, process.env[key]]),
  );
  process.env.CATKIT_DATA_DIR = path.join(directory, "data");
  process.env.CATKIT_APP_ROOT = directory;
  fs.mkdirSync(path.join(directory, "scripts"));
  for (const name of [
    "blender_job.py",
    "blender_palette.py",
    "blender_generators.py",
    "blender_construction.py",
    "blender_clips.py",
    "blender_surfaces.py",
    "blender_polyhaven.py",
    "blender_paint.py",
    "blender_shapes.py",
    "blender_cards.py",
    "blender_voxels.py",
    "blender_psx.py",
    "blender_views.py",
    "blender_outside.py",
    "blender_inspect.py",
  ]) {
    fs.copyFileSync(
      new URL(`../scripts/${name}`, import.meta.url),
      path.join(directory, "scripts", name),
    );
  }
  fs.copyFileSync(
    new URL("../fixtures/lantern.glb", import.meta.url),
    path.join(directory, "fixture.glb"),
  );
  // Deterministic Blender fixture: real headless rendering is covered by blender-inspection.test.ts.
  const root = directory;
  // Called instead of answering a build whose code says "# slow", to run out its time.
  let slow: (() => void) | undefined;
  const blender = await fakeBlender((command) => {
    if (command.type === "get_scene_info") return success({ object_count: 0 });
    const encoded = command.params
      .code!.trim()
      .split("\n")
      .at(-1)!
      .slice("run_catkit_job(json.loads(".length, -2);
    const config = JSON.parse(JSON.parse(encoded));
    if (config.output && config.code.includes("# slow") && slow) return slow();
    if (config.output && config.code.includes("# broken"))
      return { status: "error", message: "NameError: name 'post' is not defined" };
    fs.appendFileSync(path.join(root, "calls"), (config.output ? "export" : "preview") + "\n");
    fs.writeFileSync(path.join(root, "last-modules"), Object.keys(config.modules ?? {}).join(","));
    if (config.output)
      fs.appendFileSync(
        path.join(root, "inputs"),
        (config.sourceInput ? "blend" : config.input ? "glb" : "new") + "\n",
      );
    if (config.output) fs.writeFileSync(path.join(root, "last-code"), config.code);
    if (config.output)
      fs.appendFileSync(
        path.join(root, "vox-inputs"),
        (config.voxInput ? fs.readFileSync(config.voxInput, "utf8") : "-") + "\n",
      );
    if (config.vox && config.code.includes("catkit_voxels"))
      fs.writeFileSync(config.vox, "VOX fake");
    if (!config.output && fs.existsSync(path.join(root, "fail-preview"))) {
      return { status: "error", message: "Render failed" };
    }
    const report: Record<string, unknown> = {
      coordinateSystem: "Z-up",
      meshCount: 1,
      vertices: 8,
      triangles: 12,
      bounds: { min: [0, 0, 0], max: [1, 1, 2], size: [1, 1, 2] },
      objects: [
        {
          name: "Prop",
          vertices: 8,
          triangles: 12,
          polygons: 6,
          uvLayers: [],
          materials: ["Wood"],
          scale: [1, 1, 1],
          negativeScale: false,
        },
      ],
      materials: [{ name: "Wood", usesNodes: true, nodeTypes: ["BSDF_PRINCIPLED"], images: [] }],
      warnings: [],
    };
    if (config.output) {
      fs.copyFileSync(path.join(root, "fixture.glb"), config.output);
      fs.writeFileSync(config.source, "BLENDER-v450task scene");
    } else {
      if (config.input && fs.readFileSync(config.input).toString("utf8", 0, 4) !== "glTF")
        throw new Error("Preview must read exported GLB");
      if (!/catkit_view = "checks"/.test(config.code))
        fs.writeFileSync(path.join(config.work, "preview.png"), Buffer.from(pixel, "base64"));
      if (/catkit_checks = True|catkit_view = "checks"/.test(config.code))
        fs.writeFileSync(
          path.join(config.work, "checks.json"),
          JSON.stringify({
            objects: [
              {
                name: "Prop",
                triangles: 12,
                degenerate: 0,
                min: [-0.5, -0.5, 0],
                max: [0.5, 0.5, 2],
              },
            ],
            materials: ["Wood"],
            parts: 1,
            bounds: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 2] },
            touch: 0.01,
            pairs: [],
            floating: [],
            overlaps: [],
            gaps: [],
            inverted: [],
          }),
        );
    }
    if (config.code.includes("print("))
      report.printed = /catkit_view = /.test(config.code)
        ? "[CatKit preview] renderer=CPU\n"
        : "Prop\n";
    if (config.code.includes("catkit_fit_check"))
      fs.writeFileSync(path.join(config.work, "fit-check.png"), Buffer.from(pixel, "base64"));
    if (config.output && config.code.includes("catkit_paint_surface"))
      fs.writeFileSync(
        path.join(config.work, "paint-views.json"),
        JSON.stringify([{ label: "shoes", location: [0, 0, 0.1], camera: [0, -1, 0.3] }]),
      );
    if (!config.output && config.code.includes("catkit_paint_views = "))
      fs.writeFileSync(path.join(config.work, "paint.png"), Buffer.from(pixel, "base64"));
    fs.writeFileSync(config.report, JSON.stringify(report));
    return success({ executed: true, result: "Done" });
  });
  const ctx = { abortSignal: new AbortController().signal } as never;
  const pack = createPack("Preview tests");
  const model = addModel(pack.id, "Prop");
  const input = {
    packId: pack.id,
    modelId: model.id,
    note: "Create prop",
    userPrompt: "Make a prop",
    code: "# fixture",
    referenceIds: [],
    preview: true,
  };
  try {
    await t.test(
      "create returns image and compact facts while preserving in-progress status",
      async () => {
        const result = await createModel.execute!(input, ctx);
        assert.ok("previewBase64" in result);
        assert.equal(result.previewBase64, pixel);
        assert.equal(result.status, "in-progress");
        assert.equal(result.geometry.materialCount, 1);
        assert.equal("objects" in result.geometry, false);
        // Checks are measured in the preview job and reported beside the image.
        assert.equal(result.checks.status, "pass");
        assert.ok(result.checks.passed.includes("floating parts"));
        assert.equal("blenderResult" in result, false);
        assert.equal(getPack(pack.id).models[0]!.selectedRevisionId, result.revisionId);
        const vision = await createModel.toModelOutput!(result);
        assert.equal(vision.type, "content");
        if (vision.type !== "content") throw new Error("Missing vision content");
        assert.equal(vision.value[1]!.type, "file");
        assert.equal(fs.readFileSync(path.join(directory, "calls"), "utf8"), "export\npreview\n");
        assert.equal(fs.readFileSync(path.join(directory, "inputs"), "utf8"), "new\n");
      },
    );
    await t.test(
      "refine preview failure preserves its revision and reports the failure",
      async () => {
        fs.writeFileSync(path.join(directory, "fail-preview"), "");
        const result = await refineModel.execute!({ ...input, note: "Refine prop" }, ctx);
        assert.ok("previewError" in result);
        assert.match(result.previewError!, /Render failed/);
        assert.equal(result.previewBase64, undefined);
        assert.equal(result.revisionCount, 2);
        assert.equal(result.status, "in-progress");
        assert.equal(result.inputFormat, "blend");
        assert.match(result.verification, /Revision saved, but preview failed/);
        assert.equal(getPack(pack.id).models[0]!.selectedRevisionId, result.revisionId);
        assert.equal(
          getPack(pack.id).models[0]!.revisions[1]!.parentRevisionId,
          getPack(pack.id).models[0]!.revisions[0]!.id,
        );
        assert.equal(fs.readFileSync(path.join(directory, "inputs"), "utf8"), "new\nblend\n");
      },
    );
    await t.test(
      "preview can be deferred without hiding that visual verification is absent",
      async () => {
        const before = fs.readFileSync(path.join(directory, "calls"), "utf8");
        const firstRevisionId = getPack(pack.id).models[0]!.revisions[0]!.id;
        updateModel(pack.id, model.id, { selectedRevisionId: firstRevisionId });
        const result = await refineModel.execute!({ ...input, preview: false }, ctx);
        assert.ok("geometry" in result);
        assert.equal(result.previewBase64, undefined);
        assert.equal(result.previewError, undefined);
        assert.match(result.verification, /Preview skipped/);
        assert.equal(result.parentRevisionId, firstRevisionId);
        assert.equal(result.inputFormat, "blend");
        assert.equal(getPack(pack.id).models[0]!.revisions[2]!.parentRevisionId, firstRevisionId);
        // The checks need no render, so a short measuring job still runs. Blender
        // still fails here, which leaves them unavailable rather than passed.
        assert.equal(
          fs.readFileSync(path.join(directory, "calls"), "utf8"),
          before + "export\npreview\n",
        );
        assert.equal(result.checks.status, "unavailable");
      },
    );
    await t.test("a revision without Blender source imports its GLB", async () => {
      importModel(
        pack.id,
        model.id,
        "Prop",
        fs.readFileSync(path.join(directory, "fixture.glb")).toString("base64"),
      );
      const result = await refineModel.execute!({ ...input, preview: false }, ctx);
      assert.ok("geometry" in result);
      assert.equal(result.inputFormat, "glb");
      assert.equal(
        fs.readFileSync(path.join(directory, "inputs"), "utf8"),
        "new\nblend\nblend\nglb\n",
      );
    });
    await t.test("a query reads the model and saves nothing", async () => {
      fs.rmSync(path.join(directory, "fail-preview"), { force: true });
      const revisions = getPack(pack.id).models[0]!.revisions.length;
      savePackModule(pack.id, "prop_parts", '"""Shared prop parts."""\nSIZE = 1\n');
      const result = await queryModel.execute!(
        {
          packId: pack.id,
          modelId: model.id,
          userPrompt: "Which parts?",
          code: "import prop_parts\nprint('Prop')",
        },
        ctx,
      );
      if (Symbol.asyncIterator in result) throw new Error("Unexpected streamed query");
      assert.equal(result.printed, "Prop\n");
      assert.equal(getPack(pack.id).models[0]!.revisions.length, revisions);
      // Like create and refine, a query can import the pack's modules; it gets the ones it names.
      assert.equal(fs.readFileSync(path.join(directory, "last-modules"), "utf8"), "prop_parts");
    });
    const revisions = () => getPack(pack.id).models[0]!.revisions;
    const select = (index: number) =>
      updateModel(pack.id, model.id, { selectedRevisionId: revisions()[index]!.id });
    const lastInput = () =>
      fs.readFileSync(path.join(directory, "inputs"), "utf8").trim().split("\n").at(-1);
    const editInput = { ...input, code: null, note: "Edit prop" };
    await t.test(
      "edits rerun a complete script from an empty scene and save it whole",
      async () => {
        select(0);
        const created = revisions()[0]!;
        const result = await refineModel.execute!(
          { ...editInput, edits: [{ oldText: "# fixture", newText: "# fixture\nprint('Prop')" }] },
          ctx,
        );
        assert.ok("geometry" in result);
        assert.equal(result.inputFormat, "empty");
        assert.equal(result.scriptBase, "empty");
        assert.equal(result.parentRevisionId, created.id);
        assert.equal(result.editedRevisionId, created.id);
        assert.equal(lastInput(), "new");
        const script = "# fixture\nprint('Prop')";
        assert.equal(fs.readFileSync(path.join(directory, "last-code"), "utf8"), script);
        assert.equal(readRevisionScript(pack.id, model.id, result.revisionId!), script);
        assert.equal(revisions().at(-1)!.scriptBase, "empty");
      },
    );
    await t.test("edits to a scene edit rerun it on that revision's parent", async () => {
      select(1);
      const sceneEdit = revisions()[1]!;
      assert.equal(sceneEdit.scriptBase, "parent");
      const result = await refineModel.execute!(
        { ...editInput, edits: [{ oldText: "fixture", newText: "fixture, wider" }] },
        ctx,
      );
      assert.ok("geometry" in result);
      assert.equal(result.inputFormat, "blend");
      assert.equal(lastInput(), "blend");
      assert.equal(result.parentRevisionId, sceneEdit.parentRevisionId);
      assert.equal(result.editedRevisionId, sceneEdit.id);
      assert.equal(revisions().at(-1)!.scriptBase, "parent");
    });
    await t.test("refinements need exactly one input and an editable script", async () => {
      const count = revisions().length;
      const edits = [{ oldText: "# fixture", newText: "# changed" }];
      await assert.rejects(
        refineModel.execute!({ ...input, edits }, ctx) as Promise<unknown>,
        /exactly one of edits or code/,
      );
      await assert.rejects(
        refineModel.execute!(editInput, ctx) as Promise<unknown>,
        /exactly one of edits or code/,
      );
      await assert.rejects(
        refineModel.execute!({ ...editInput, edits, rebuild: true }, ctx) as Promise<unknown>,
        /rebuild applies to code/,
      );
      await assert.rejects(
        refineModel.execute!(
          { ...editInput, edits: [{ oldText: "# missing", newText: "" }] },
          ctx,
        ) as Promise<unknown>,
        /Edit 1 of 1: oldText was not found/,
      );
      const imported = revisions().findIndex((revision) => revision.source === "import");
      select(imported);
      await assert.rejects(
        refineModel.execute!({ ...editInput, edits }, ctx) as Promise<unknown>,
        /no editable script: it was imported[\s\S]*rebuild: true/,
      );
      assert.equal(revisions().length, count);
    });
    await t.test("rebuild saves code as a complete script that edits can change", async () => {
      const result = await refineModel.execute!({ ...input, rebuild: true }, ctx);
      assert.ok("geometry" in result);
      assert.equal(result.inputFormat, "empty");
      assert.equal(lastInput(), "new");
      assert.equal(revisions().at(-1)!.scriptBase, "empty");
      const edited = await refineModel.execute!(
        { ...editInput, edits: [{ oldText: "# fixture", newText: "# rebuilt" }] },
        ctx,
      );
      assert.ok("geometry" in edited);
      assert.equal(edited.inputFormat, "empty");
      assert.equal(readRevisionScript(pack.id, model.id, edited.revisionId!), "# rebuilt");
    });
    await t.test("voxel models save a .vox that jobs on their scene read", async () => {
      const lastVoxInput = () =>
        fs.readFileSync(path.join(directory, "vox-inputs"), "utf8").trim().split("\n").at(-1);
      const built = await refineModel.execute!(
        { ...input, code: "catkit_voxels().box((0, 0, 0), (3, 3, 3), '#cc8844')", rebuild: true },
        ctx,
      );
      assert.ok("geometry" in built);
      assert.equal(lastVoxInput(), "-");
      assert.equal(revisions().at(-1)!.voxPath, revisions().at(-1)!.path.replace(".glb", ".vox"));
      assert.equal(
        readRevisionVoxBytes(pack.id, model.id, built.revisionId!)?.toString(),
        "VOX fake",
      );
      // A scene edit gets its scene's .vox as catkit_source_vox.
      const edited = await refineModel.execute!({ ...input, code: "# recolour" }, ctx);
      assert.ok("geometry" in edited);
      assert.equal(lastVoxInput(), "VOX fake");
      assert.equal(revisions().at(-1)!.voxPath, undefined);
    });
    await t.test("the build's printed output and fit check survive the preview", async () => {
      const result = await refineModel.execute!(
        { ...input, code: "print('Prop')\ncatkit_fit_check(body, views)", rebuild: true },
        ctx,
      );
      if (Symbol.asyncIterator in result) throw new Error("Unexpected streamed refinement");
      assert.equal(result.geometry.printed, "Prop\n");
      assert.equal(result.fitCheckBase64, pixel);
      const vision = await refineModel.toModelOutput!(result);
      if (vision.type !== "content") throw new Error("Missing vision content");
      assert.equal(vision.value.length, 3);
      assert.match(JSON.stringify(vision.value[0]), /fit_check's overlay/);
    });
    await t.test("the preview shows close-ups of what catkit_paint_surface painted", async () => {
      const result = await refineModel.execute!(
        { ...input, code: "catkit_paint_surface(body).save()", rebuild: true },
        ctx,
      );
      if (Symbol.asyncIterator in result) throw new Error("Unexpected streamed refinement");
      assert.equal(result.paintBase64, pixel);
      assert.deepEqual(result.paintPanels, ["shoes"]);
      const vision = await refineModel.toModelOutput!(result);
      if (vision.type !== "content") throw new Error("Missing vision content");
      assert.equal(vision.value.length, 3);
      assert.match(JSON.stringify(vision.value[0]), /close-ups of the painted places/);
    });
    await t.test(
      "a build past the time limit says so through create and refine, unwrapped",
      async (t) => {
        t.mock.timers.enable({ apis: ["setTimeout"] });
        slow = () => t.mock.timers.tick(180_000);
        const count = revisions().length;
        const fresh = addModel(pack.id, "Slow prop");
        const timedOut = (error: unknown) => {
          assert.match(String(error), /ran past CatKit's 180 s time limit/);
          assert.match(String(error), /cheaper .* split the work into stages/);
          assert.doesNotMatch(
            String(error),
            /Creation failed|edited script failed|inspect Blender/,
          );
          return true;
        };
        await assert.rejects(
          createModel.execute!(
            { ...input, modelId: fresh.id, code: "# slow" },
            ctx,
          ) as Promise<unknown>,
          timedOut,
        );
        select(0);
        await assert.rejects(
          refineModel.execute!(
            { ...editInput, edits: [{ oldText: "# fixture", newText: "# slow" }] },
            ctx,
          ) as Promise<unknown>,
          timedOut,
        );
        // A script that raises is still reported as the edited script failing.
        await assert.rejects(
          refineModel.execute!(
            { ...editInput, edits: [{ oldText: "# fixture", newText: "# broken" }] },
            ctx,
          ) as Promise<unknown>,
          /edited script failed.*NameError/,
        );
        slow = undefined;
        assert.equal(revisions().length, count);
      },
    );
  } finally {
    await blender.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the geometry summary lists clips on an armature the model brought", () => {
  const report = {
    coordinateSystem: "Blender",
    meshCount: 1,
    vertices: 8,
    triangles: 12,
    bounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] },
    objects: [],
    materials: [],
    warnings: [],
    clips: [],
    rigClips: [{ name: "run", loop: true, seconds: 0.4167, rig: "Armature" }],
  } as unknown as Parameters<typeof compactBlenderReport>[0];
  const summary = compactBlenderReport(report) as Record<string, unknown>;
  assert.deepEqual(summary.rigClips, report.rigClips);
  assert.equal("clips" in summary, false);
  assert.match(String(summary.clipsNext), /play_model_clips/);
});
