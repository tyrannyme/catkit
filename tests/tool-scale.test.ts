import previewEffects from "../agent/tools/preview_effects.ts";
import inspectGameCamera from "../agent/tools/inspect_game_camera.ts";
import { encodePng } from "../agent/lib/image-limits.ts";
import { runInvocation, type Invocation } from "../src/engine/context.ts";
import { previewSchema, type PreviewRequest } from "../src/shared/effects.ts";
import saveEffectsTool from "../agent/tools/save_effects.ts";
import readEffectsTool from "../agent/tools/read_effects.ts";
import { bank, ramp } from "./ground-fixture.ts";
import { writeGlb } from "../src/shared/glb.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { toolOutput } from "eve/tools";
import { filmView } from "../agent/lib/playground.ts";
import { defineTool, maxToolResultChars, modelOutputChars } from "../agent/lib/define-tool.ts";
import arrangePlayground, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import { inspectionReport } from "../agent/tools/blender_inspect_model.ts";
import editModel from "../agent/tools/edit_model.ts";
import listModels from "../agent/tools/list_models.ts";
import packContext from "../agent/tools/pack_context.ts";
import prepareRelease from "../agent/tools/prepare_release.ts";
import { z } from "zod";
import {
  addModels,
  updateModelReviews,
  sceneFit,
  addReference,
  addRevision,
  createPack,
  getPack,
  savePackModule,
  saveWorkCheckpoint,
  setScene,
} from "../src/main/store.ts";

const run = async (tool: { execute?: unknown }, input: object) =>
  (tool.execute as (input: object, ctx: never) => Promise<unknown>)(input, {} as never);

test("a result over the cap is withheld with a message, images aside", async () => {
  const big = "x".repeat(maxToolResultChars + 1);
  const plain = defineTool({
    description: "Returns what it is given.",
    inputSchema: z.object({ text: z.string() }),
    execute: ({ text }) => ({ text }),
  });
  assert.deepEqual(await run(plain, { text: "small" }), { text: "small" });
  await assert.rejects(
    run(plain, { text: big }),
    /CatKit withheld this result: it was 100,0\d\d characters/,
  );

  const shown = defineTool({
    description: "Shows an image with its text.",
    inputSchema: z.object({ text: z.string() }),
    execute: ({ text }) => ({ text }),
    toModelOutput: ({ text }: { text: string }) =>
      toolOutput.content([
        { type: "text", text },
        // Image data doesn't count: its cost is its pixels.
        { type: "file", data: { type: "data", data: big }, mediaType: "image/png" },
      ]),
  });
  const toModel = (shown as unknown as { toModelOutput: (output: unknown) => Promise<never> })
    .toModelOutput;
  const small = await toModel({ text: "fine" });
  assert.equal(modelOutputChars(small), 4);
  const withheld = (await toModel({ text: big })) as { type: string; value: string };
  assert.equal(withheld.type, "text");
  assert.match(withheld.value, /CatKit withheld this result/);
});

test("pack tools stay small on a pack with hundreds of everything", async (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-tool-scale-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  // Bigger than the largest real pack measured (362 models) on every axis that grew: 400 models, 120 modules,
  // 80 references, a model revised 60 times and a 2,000-object scene.
  const pack = createPack("Huge");
  const effects = Object.fromEntries(
    Array.from({ length: 400 }, (_, i) => [
      "effect_" + i,
      {
        emit: Array.from({ length: 100 }, () => ({
          kind: "spark",
          speed: [100, 200],
          spread: 180,
        })),
      },
    ]),
  );
  const saved = await run(saveEffectsTool, {
    packId: pack.id,
    set: "large",
    kinds: {
      spark: { shape: "streak", life: [1, 10], colors: ["FFFFFF", "888888"], radius: [10, 0] },
    },
    effects,
  });
  for (const result of [
    saved,
    await run(readEffectsTool, { packId: pack.id, set: "large", offset: 0 }),
    await run(readEffectsTool, { packId: pack.id, set: "large", effect: "effect_399", offset: 80 }),
  ]) {
    const chars = JSON.stringify(result).length;
    t.diagnostic("Effect result " + chars + " chars");
    assert(chars < 5000);
  }
  const options = previewSchema.parse({
    packId: pack.id,
    set: "large",
    effects: Object.keys(effects).slice(0, 8),
  });
  const start = performance.now();
  const invocation: Invocation = {
    owner: "scale",
    jobId: null,
    signal: new AbortController().signal,
    blender: () => assert.fail(),
    blenderTurn: () => assert.fail(),
    playground: () => assert.fail(),
    providerTask: () => assert.fail(),
    film: () => assert.fail(),
    effects: async ({ table }: PreviewRequest) => {
      assert.equal(Object.keys(table.effects).length, 1);
      assert.equal(Object.keys(table.kinds).length, 1);
      return {
        strip: "",
        clip: "test.webm",
        peak: { streak: 100 },
        distance: 5,
        coverage: 0.1,
        warnings: [],
        ticks: [0, 1, 2, 3, 4],
      };
    },
    progress: () => {},
  };
  const previews = await runInvocation(invocation, () => run(previewEffects, options));
  const previewChars = JSON.stringify(previews).length;
  t.diagnostic(
    `Eight preview requests on 400 effects, drawing stubbed: ${previewChars} chars in ${Math.round(performance.now() - start)} ms`,
  );
  assert(previewChars < 5000);
  const brief =
    "A chunky toy block with rounded edges, a clear silhouette and palette colours. ".repeat(8);
  const models = addModels(
    pack.id,
    Array.from({ length: 400 }, (_, index) => ({
      name: `Prop ${index}`,
      brief,
      folder: `Folder ${index % 20}/Sub ${index % 7}`,
      tags: ["toy", "block", `set-${index % 9}`],
    })),
  );
  const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  const revised = models[0]!;
  for (let index = 0; index < 60; index++)
    addRevision(pack.id, revised.id, glb, "blender", `Pass ${index}: ${brief.slice(0, 100)}`, {
      script: `# pass ${index}\nbox()\n`,
    });
  for (let index = 0; index < 120; index++)
    savePackModule(
      pack.id,
      `kit_${index}`,
      `"""Shared construction for kit ${index}: ${brief.slice(0, 140)}"""\n${"X = 1\n".repeat(200)}`,
    );
  const png = fs.readFileSync(
    new URL("../fixtures/texture-paint-panel-annotated.png", import.meta.url),
  );
  for (let index = 0; index < 80; index++)
    addReference(
      pack.id,
      `Concept ${index}`,
      png.toString("base64"),
      "image/png",
      brief.slice(0, 300),
    );
  const scene = getPack(pack.id).scenes[0]!;
  setScene(pack.id, {
    ...scene,
    effects: Array.from({ length: 500 }, (_, i) => ({
      set: "large",
      effect: "effect_" + (i % 400),
      position: [i, 0, 0],
    })),
    objects: Array.from({ length: 2000 }, (_, index) => ({
      id: crypto.randomUUID(),
      modelId: models[index % models.length]!.id,
      position: [index % 50, 0, Math.floor(index / 50)],
      rotation: [0, 0.5, 0],
      scale: 1,
      groupId: `group-${index % 150}`,
    })),
    groups: Array.from({ length: 150 }, (_, index) => ({
      id: `group-${index}`,
      name: `Group ${index}`,
    })),
    // Every shot with the longest name one can be given and a film of 60 camera keys.
    shots: Array.from({ length: 200 }, (_, index) => ({
      id: crypto.randomUUID(),
      name: `Shot ${index} ${"along the market street ".repeat(4)}`.slice(0, 80),
      width: 1920,
      height: 1080,
      camera: {
        position: [12.3456, 4.5678, 20.1234] as [number, number, number],
        target: [1.2345, 0.6789, -3.4567] as [number, number, number],
        projection: "perspective" as const,
        fov: 50,
      },
      film: {
        seconds: 30,
        fps: 30 as const,
        cameraKeys: Array.from({ length: 60 }, (_, key) => ({
          at: key / 2,
          position: [key, 4.5678, 20.1234] as [number, number, number],
          target: [1.2345, 0.6789, -3.4567] as [number, number, number],
        })),
      },
    })),
  });

  const placements = (await run(readEffectsTool, {
    packId: pack.id,
    sceneId: scene.id,
    offset: 480,
  })) as { total: number; rows: unknown[] };
  assert.equal(placements.total, 500);
  assert.equal(placements.rows.length, 20);
  t.diagnostic("500 placements, last page " + JSON.stringify(placements).length + " chars");
  // The biggest checkpoint the schema takes, about 35K characters: the index carries it,
  // detail reads don't.
  const note = "Rebuild the stall roofs with the shared kit, then review each colourway. ";
  const full = note.repeat(16).slice(0, 1200);
  saveWorkCheckpoint(pack.id, {
    objective: full,
    completed: Array(12).fill(full),
    next: Array(8).fill(full),
    issues: Array(8).fill(full),
  });

  const none = { modelId: null, sceneId: null, module: null, query: null, includeFullStyle: null };
  const reads: Record<string, object> = {
    "pack_context index": { ...none },
    "pack_context model": { ...none, modelId: revised.id },
    "pack_context scene": { ...none, sceneId: scene.id },
    "pack_context module": { ...none, module: "kit_3" },
  };
  const sizes: Record<string, number> = {};
  for (const [name, input] of Object.entries(reads)) {
    const read = (await run(packContext, { packId: pack.id, ...input })) as object;
    sizes[name] = JSON.stringify(read).length;
    assert.equal("workCheckpoint" in read, name === "pack_context index", name);
  }
  sizes.list_models = JSON.stringify(await run(listModels, { packId: pack.id })).length;
  sizes.prepare_release = JSON.stringify(await run(prepareRelease, { packId: pack.id })).length;
  sizes.edit_model = JSON.stringify(
    await run(editModel, { packId: pack.id, modelId: revised.id, name: "Prop zero" }),
  ).length;
  // The heaviest writes: 1,000 new objects in five groups, then one copy landing
  // in a group of a scene with 150 of them. Results used to list every new object
  // whole and every group with all its members.
  const arrange = async (input: object) => {
    const result = await run(
      arrangePlayground,
      arrangementSchema.parse({ packId: pack.id, ...input }),
    );
    const toModel = (arrangePlayground as unknown as { toModelOutput: (output: unknown) => never })
      .toModelOutput;
    return modelOutputChars(await toModel(result));
  };
  sizes["arrange_playground 1,000 grouped"] = await arrange({
    arrays: Array.from({ length: 5 }, (_, index) => ({
      modelId: revised.id,
      shape: "grid",
      count: 200,
      spacing: 1,
      position: [index * 20, 0, -40],
      group: `Block ${index}`,
    })),
  });
  sizes["arrange_playground duplicate"] = await arrange({
    duplicates: [{ objectId: getPack(pack.id).scenes[0]!.objects[0]!.id }],
  });
  const post = models[1]!;
  addRevision(
    pack.id,
    post.id,
    Buffer.from(
      writeGlb({
        nodes: [
          {
            name: "socket_end_L",
            translation: [-1, 0, 0],
            rotation: [0, -Math.SQRT1_2, 0, Math.SQRT1_2],
          },
          {
            name: "socket_end_R",
            translation: [1, 0, 0],
            rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
          },
          { name: "socket_light", translation: [0, 1, 0] },
        ],
      }),
    ),
    "sample",
    "With mounts",
  );
  const started = performance.now();
  sizes["arrange_playground chain and mounts"] = await arrange({
    arrays: [
      {
        shape: "chain",
        position: [0, 0, 0],
        count: 99,
        run: [{ modelId: post.id, count: 5 }],
        spot: "socket_end_R",
        with: "socket_end_L",
      },
      { shape: "spots", onto: post.id, spot: "socket_light*", modelId: revised.id },
    ],
  });
  t.diagnostic(
    `Chain and mounts in ${getPack(pack.id).scenes[0]!.objects.length} objects: ${Math.round(performance.now() - started)} ms`,
  );
  sizes["arrange_playground reseat"] = await arrange({ reseat: true });
  const ground = addModels(pack.id, [{ name: "Bank" }])[0]!;
  updateModelReviews(pack.id, ground.id, { acceptance: bank });
  addRevision(pack.id, ground.id, Buffer.from(ramp()), "sample", "Bank");
  const mapStart = performance.now();
  sizes["arrange_playground 1,000 tiles"] = await arrange({
    arrays: [
      {
        shape: "map",
        position: [0, 0, 0],
        legend: { b: ground.id },
        rows: Array.from({ length: 25 }, (_, i) =>
          Array(40)
            .fill(i % 2 ? "b2" : "b")
            .join(" "),
        ),
      },
    ],
  });
  const current = getPack(pack.id);
  const fit = sceneFit(current, current.scenes[0]!);
  assert.equal(fit.count, 0, fit.issues.join());
  t.diagnostic(
    "Map and fit check in " +
      current.scenes[0]!.objects.length +
      " objects: " +
      Math.round(performance.now() - mapStart) +
      " ms",
  );
  const kit = addModels(pack.id, [{ name: "Letters" }])[0]!;
  addRevision(
    pack.id,
    kit.id,
    Buffer.from(
      writeGlb({
        nodes: Array.from({ length: 1000 }, (_, i) => ({ name: "Letter " + i, mesh: 0 })),
        meshes: [{ primitives: [] }],
      }),
    ),
    "sample",
    "Kit",
  );
  const kitStart = performance.now();
  sizes["arrange_playground 1,000 parts"] = await arrange({
    arrays: [{ shape: "grid", modelId: kit.id, part: "*", position: [0, 1, 0], spacing: 1 }],
  });
  assert.equal(getPack(pack.id).scenes[0]!.objects.at(-1)?.part, "Letter 999");
  assert.ok(sizes["arrange_playground 1,000 parts"] < 4000);
  t.diagnostic("1,000 kit parts in " + Math.round(performance.now() - kitStart) + " ms");
  const batch = models.slice(-8);
  for (const model of batch) addRevision(pack.id, model.id, glb, "blender", "Lamp");
  const input = {
    packId: pack.id,
    modelIds: batch.map((model) => model.id),
    distances: [1, 2, 3, 4, 5, 6],
    fov: 60,
    width: 320,
    height: 180,
  };
  const sheet = Buffer.from(
    encodePng(new Uint8Array(1920 * 1440 * 4), { width: 1920, height: 1440 }),
  ).toString("base64");
  const cameraStart = performance.now();
  const camera = (await runInvocation(
    {
      ...invocation,
      playground: async (request) => {
        assert.ok("paths" in request);
        assert.equal(request.paths.length, 8);
        assert.ok(JSON.stringify(request).length < 1200);
        return { base64: sheet };
      },
    },
    () => run(inspectGameCamera, input),
  )) as { base64: string; rows: unknown[] };
  assert.equal(camera.rows.length, 8);
  assert.equal(camera.base64, sheet);
  sizes["inspect_game_camera 8 models at 6 distances"] = JSON.stringify(camera, (key, value) =>
    key === "base64" ? undefined : value,
  ).length;
  t.diagnostic(
    "Game camera on 400 models, drawing stubbed, in " +
      Math.round(performance.now() - cameraStart) +
      " ms",
  );
  await assert.rejects(run(inspectGameCamera, { ...input, width: 640, height: 360 }), /megapixels/);
  // A plain view's report beside its image, on a model of 315 meshes; Blender isn't
  // needed to shape it.
  const meshes = Array.from({ length: 315 }, (_, index) => ({
    name: `Market_Stall_Awning_Panel_${index}`,
    vertices: 24 + index,
    triangles: 12 + index,
    polygons: 6 + index,
    uvLayers: ["UVMap", "Paint"],
    materials: ["Canvas", "Wood", "Rope"],
    scale: [1, 1, 1],
    negativeScale: false,
  }));
  sizes["blender_inspect_model perspective"] = JSON.stringify(
    inspectionReport("perspective", {
      coordinateSystem: "Z-up",
      meshCount: meshes.length,
      vertices: 50_000,
      triangles: 60_000,
      bounds: { min: [0, 0, 0], max: [4, 3, 3], size: [4, 3, 3] },
      objects: meshes,
      materials: ["Canvas", "Wood", "Rope"].map((name) => ({
        name,
        usesNodes: true,
        nodeTypes: ["BSDF_PRINCIPLED", "TEX_IMAGE"],
        images: [`${name}.png`],
      })),
      warnings: [],
    }),
  ).length;
  // A film of 200 objects, each with a note about its clip.
  sizes["capture_playground film"] = JSON.stringify(
    filmView({
      seconds: 30,
      fps: 60,
      frames: 1800,
      width: 1920,
      height: 1080,
      seam: { changed: 0.9123, cause: Array(3).fill(full).join("; ") },
      notes: Array(200).fill(full),
      sheet: png.toString("base64"),
    }),
  ).length;
  t.diagnostic(JSON.stringify(sizes));
  // Each well under the cap, so the cap only ever catches a bug.
  for (const [name, size] of Object.entries(sizes))
    assert.ok(size < maxToolResultChars * 0.8, `${name} returned ${size} characters`);
});
