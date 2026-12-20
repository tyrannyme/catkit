import { writeGlb } from "../src/shared/glb.ts";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import capture from "../agent/tools/capture_playground.ts";
import inspect from "../agent/tools/playground_context.ts";
import readCapture from "../agent/tools/read_capture.ts";
import camera, { cameraInputSchema } from "../agent/tools/set_playground_camera.ts";
import ground, { groundInputSchema } from "../agent/tools/ground_playground.ts";
import {
  addModel,
  addRevision,
  createPack,
  getPack,
  setScene,
  replaceScene,
} from "../src/main/store.ts";
import { groundSceneFromInspection } from "../src/renderer/viewport-agent.ts";
import { groundSurfaceHeightAt } from "../src/shared/scene-environment.ts";
import type { PlaygroundCapture } from "../src/shared/playground-agent.ts";
import { studioTest } from "./studio-window.ts";

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAlElEQVR4nO3QMREAMBDDsPAn/YWhoR60+7zb7mfTAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA9DiOHSbdjxEgAAAABJRU5ErkJggg==";
let directory: string;
let previousDirectory: string | undefined;
beforeEach(() => {
  previousDirectory = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-playground-tools-"));
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  mock.restoreAll();
  if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousDirectory;
  fs.rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const pack = createPack("Scene tools");
  const model = addModel(pack.id, "Lantern");
  addRevision(
    pack.id,
    model.id,
    fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url)),
    "sample",
    "Fixture",
  );
  const scene = getPack(pack.id).scenes[0]!;
  const object = {
    id: crypto.randomUUID(),
    modelId: model.id,
    position: [1, 0, 2] as [number, number, number],
    rotation: [0, 0, 0] as [number, number, number],
    scale: 1,
  };
  scene.objects.push(object);
  setScene(pack.id, scene);
  return { pack, model, scene, object };
}

function response(packId: string, sceneId: string): PlaygroundCapture {
  const pack = getPack(packId);
  return {
    scene: pack.scenes.find((scene) => scene.id === sceneId)!,
    models: pack.models.map(({ id, name, selectedRevisionId }) => ({
      id,
      name,
      selectedRevisionId,
    })),
    captures: pack.captures,
    packId,
    sceneId,
    base64: pixel,
    camera: {
      position: [4, 3, 6],
      target: [0, 1, 0],
      projection: "orthographic",
      fov: 45,
      viewHeight: 8,
    },
    objects: [],
    bounds: null,
    width: 64,
    height: 64,
    selectedObjectId: null,
  };
}

test("scene batches duplicate original transforms and apply all changes together", async () => {
  const { pack, model, scene, object } = fixture();
  const result = await arrange.execute!(
    {
      packId: pack.id,
      updates: [{ objectId: object.id, position: [5, 0, 2] }],
      duplicates: [{ objectId: object.id }],
      additions: [{ modelId: model.id, position: [-2, 0, 0] }],
      lighting: "warm",
    },
    {} as never,
  );
  assert.ok("createdObjectIds" in result);
  assert.equal(result.createdObjectIds.length, 2);
  const saved = getPack(pack.id).scenes[0]!;
  assert.equal(saved.id, scene.id);
  assert.equal(saved.lighting, "warm");
  assert.deepEqual(saved.objects[0]!.position, [5, 0, 2]);
  assert.deepEqual(saved.objects[1]!.position, object.position);
  assert.notEqual(saved.objects[1]!.id, object.id);
});

test("scene batches report fit, the new objects and the scene size", async () => {
  const { pack, model } = fixture();
  const result = await arrange.execute!(
    { packId: pack.id, additions: [{ modelId: model.id, position: [-2, 0, 0] }] },
    {} as never,
  );
  assert.ok("createdObjectIds" in result);
  const output = await arrange.toModelOutput!(result);
  assert.equal(output.type, "json");
  assert.deepEqual(output.value, {
    sceneId: result.scene.id,
    fit: { count: 0, issues: [] },
    objectCount: 2,
    createdObjectIds: result.createdObjectIds,
    createdObjects: [
      {
        id: result.createdObjectIds[0],
        modelId: model.id,
        position: [-2, 0, 0],
        rotation: [0, 0, 0],
        scale: 1,
      },
    ],
  });
});

test("clear empties a scene of any size for a new layout, groups included", async () => {
  const { pack, model, object } = fixture();
  const run = async (input: object) => {
    const result = await arrange.execute!({ packId: pack.id, ...input }, {} as never);
    assert.ok("scene" in result);
    return result.scene;
  };
  await run({
    arrays: [
      { modelId: model.id, shape: "grid", count: 200, spacing: 1, position: [0, 0, 0], group: "A" },
      {
        modelId: model.id,
        shape: "grid",
        count: 200,
        spacing: 1,
        position: [30, 0, 0],
        group: "B",
      },
    ],
    lighting: "dusk",
  });
  assert.equal(getPack(pack.id).scenes[0]!.objects.length, 401);
  const scene = await run({
    clear: true,
    additions: [{ modelId: model.id, position: [1, 0, 0] }],
    // A copy of what was there may stay.
    duplicates: [{ objectId: object.id }],
  });
  assert.equal(scene.objects.length, 2);
  assert.deepEqual([scene.groups ?? [], scene.lighting], [[], "dusk"]);
  for (const wrong of [
    { clear: true, updates: [{ objectId: scene.objects[0]!.id, scale: 2 }] },
    { clear: true, removals: [scene.objects[0]!.id] },
  ])
    await assert.rejects(run(wrong));
  assert.equal((await run({ clear: true })).objects.length, 0);
});

test("invalid scene batches never partially persist and explicit unknown scenes are rejected", () => {
  const { pack, scene, object } = fixture();
  for (const input of [
    { packId: pack.id, updates: [{ objectId: object.id, scale: 2 }], removals: [object.id] },
    { packId: pack.id, removals: [object.id, object.id] },
    { packId: pack.id, removals: [crypto.randomUUID()] },
    {
      packId: pack.id,
      removals: [object.id],
      additions: [
        { modelId: crypto.randomUUID(), position: [0, 0, 0] as [number, number, number] },
      ],
    },
    { packId: pack.id, sceneId: crypto.randomUUID(), lighting: "warm" as const },
  ]) {
    assert.throws(() => arrange.execute!(input, {} as never));
    assert.deepEqual(getPack(pack.id).scenes[0], scene);
  }
  assert.equal(arrangementSchema.safeParse({ packId: pack.id }).success, false);
  assert.equal(
    arrangementSchema.safeParse({ packId: pack.id, updates: [{ objectId: object.id }] }).success,
    false,
  );
});

studioTest(
  "inspection returns pixels without saving, capture saves and rereads pixels only from its pack",
  async () => {
    const { pack, scene } = fixture();
    const commands: string[] = [];
    mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      commands.push(JSON.parse(init.body as string).command.type);
      const freshScene = getPack(pack.id).scenes[0]!;
      freshScene.lighting = "warm";
      setScene(pack.id, freshScene);
      return Response.json({ ok: true, result: response(pack.id, scene.id) });
    });
    const preview = await inspect.execute!({ packId: pack.id }, {} as never);
    assert.deepEqual(getPack(pack.id).captures, []);
    assert.ok("base64" in preview);
    assert.equal(
      preview.scene.lighting,
      "warm",
      "metadata must come from the same renderer snapshot as the image",
    );
    const vision = await inspect.toModelOutput!(preview);
    assert.equal(vision.type, "content");
    if (vision.type !== "content") throw new Error("Expected vision output");
    assert.deepEqual(vision.value[1], {
      type: "file",
      data: { type: "data", data: pixel },
      mediaType: "image/png",
    });

    const result = await capture.execute!({ packId: pack.id, width: 64, height: 64 }, {} as never);
    assert.ok("path" in result);
    const captured = await capture.toModelOutput!(result);
    if (captured.type !== "content" || captured.value[0]?.type !== "text")
      throw new Error("Expected text and vision output");
    // The view leaves the scene to playground_context, so repeated captures stay small.
    assert.deepEqual(Object.keys(JSON.parse(captured.value[0].text)).sort(), [
      "bounds",
      "camera",
      "height",
      "hiddenObjectCount",
      "objectCount",
      "packId",
      "path",
      "sceneId",
      "selectedObjectId",
      "width",
    ]);
    assert.deepEqual(getPack(pack.id).captures, [result.path]);
    assert.equal(
      fs.readFileSync(path.join(directory, "packs", pack.id, result.path)).toString("base64"),
      pixel,
    );
    const read = await readCapture.execute!({ packId: pack.id, path: result.path }, {} as never);
    assert.ok("base64" in read);
    assert.equal(read.base64, pixel);
    const other = createPack("Other");
    assert.throws(
      () => readCapture.execute!({ packId: other.id, path: result.path }, {} as never),
      /not found in this pack/,
    );
    assert.throws(
      () => readCapture.execute!({ packId: pack.id, path: "../pack.json" }, {} as never),
      /not found in this pack/,
    );
    assert.deepEqual(commands, ["inspect", "capture"]);
  },
);

studioTest("failed or cancelled capture never adds a gallery entry", async () => {
  const { pack, scene } = fixture();
  mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: false, error: "Model failed to load" }),
  );
  await assert.rejects(
    async () => capture.execute!({ packId: pack.id, width: 64, height: 64 }, {} as never),
    /Model failed to load/,
  );
  assert.deepEqual(getPack(pack.id).captures, []);
  mock.restoreAll();
  const abort = new AbortController();
  mock.method(globalThis, "fetch", async () => {
    abort.abort(new Error("Cancelled capture"));
    return Response.json({ ok: true, result: response(pack.id, scene.id) });
  });
  await assert.rejects(
    async () =>
      capture.execute!({ packId: pack.id, width: 64, height: 64 }, {
        abortSignal: abort.signal,
      } as never),
    /Cancelled capture/,
  );
  assert.deepEqual(getPack(pack.id).captures, []);
});

studioTest(
  "camera saves actual renderer state without overwriting scene changes made while awaiting it",
  async () => {
    const { pack, scene } = fixture();
    mock.method(globalThis, "fetch", async () => {
      const changed = getPack(pack.id).scenes[0]!;
      changed.objects[0]!.position = [9, 0, 0];
      setScene(pack.id, changed);
      return Response.json({ ok: true, result: response(pack.id, scene.id) });
    });
    const preview = await camera.execute!(
      { packId: pack.id, frameAll: true, projection: "orthographic" },
      {} as never,
    );
    const saved = getPack(pack.id).scenes[0]!;
    assert.deepEqual(saved.camera, [4, 3, 6]);
    assert.deepEqual(saved.cameraTarget, [0, 1, 0]);
    assert.equal(saved.cameraProjection, "orthographic");
    assert.equal(saved.cameraViewHeight, 8);
    assert.deepEqual(saved.objects[0]!.position, [9, 0, 0]);
    assert.deepEqual(getPack(pack.id).captures, [], "camera previews are transient");
    assert.ok("scene" in preview);
    assert.deepEqual(preview.camera.position, saved.camera);
    const output = await camera.toModelOutput!(preview);
    assert.equal(output.type, "content");
    if (output.type !== "content") throw new Error("Expected camera vision output");
    assert.deepEqual(output.value[1], {
      type: "file",
      data: { type: "data", data: pixel },
      mediaType: "image/png",
    });
  },
);

studioTest(
  "camera focus persists actual loaded depth and returns the post-focus preview",
  async () => {
    const { pack, scene, object } = fixture();
    const commands: string[] = [];
    mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      const input = JSON.parse(init.body as string);
      commands.push(input.command.type);
      assert.equal(input.command.focusObjectId, undefined, "focus is resolved from loaded bounds");
      const result = response(pack.id, scene.id);
      result.camera = {
        position: [0, 2, 8],
        target: [0, 2, 0],
        projection: "perspective",
        fov: 36,
      };
      result.objects = [
        { id: object.id, modelId: object.modelId, bounds: { min: [4, 0, -1], max: [6, 4, 1] } },
      ];
      return Response.json({ ok: true, result });
    });
    const result = await camera.execute!(
      { packId: pack.id, focusObjectId: object.id },
      {} as never,
    );
    assert.ok("scene" in result);
    assert.deepEqual(commands, ["camera", "inspect"]);
    assert.equal(result.scene.postprocessing?.focusDistance, 8);
    assert.equal(result.scene.postprocessing?.depthOfField, true);
    assert.equal(getPack(pack.id).scenes[0]!.postprocessing?.enabled, true);
    assert.deepEqual(getPack(pack.id).captures, []);
  },
);

test("visibility updates persist, duplicate state, and reject focus on a hidden object", async () => {
  const { pack, object } = fixture();
  const input = { packId: pack.id, updates: [{ objectId: object.id, hidden: true }] };
  assert.equal(arrangementSchema.safeParse(input).success, true);
  await arrange.execute!(input, {} as never);
  assert.equal(getPack(pack.id).scenes[0]!.objects[0]!.hidden, true);
  await assert.rejects(async () => {
    await camera.execute!({ packId: pack.id, focusObjectId: object.id }, {} as never);
  }, /hidden/);
  const duplicated = await arrange.execute!(
    { packId: pack.id, duplicates: [{ objectId: object.id }] },
    {} as never,
  );
  assert.ok("createdObjectIds" in duplicated);
  assert.equal(
    getPack(pack.id).scenes[0]!.objects.find((item) => item.id === duplicated.createdObjectIds[0])
      ?.hidden,
    true,
  );
  await arrange.execute!(
    { packId: pack.id, updates: [{ objectId: object.id, hidden: false }] },
    {} as never,
  );
  assert.equal(getPack(pack.id).scenes[0]!.objects[0]!.hidden, false);
});

test("camera input rejects ambiguous and degenerate commands", () => {
  const packId = crypto.randomUUID();
  const objectId = crypto.randomUUID();
  for (const command of [
    {},
    { frameAll: false },
    { frameAll: true, frameObjectIds: [objectId] },
    { frameObjectIds: [objectId, objectId] },
    { frameAll: true, position: [1, 2, 3] },
    { position: [0, 0, 0], target: [0, 0, 0] },
  ])
    assert.equal(cameraInputSchema.safeParse({ packId, ...command }).success, false);
  assert.equal(
    cameraInputSchema.safeParse({ packId, frameAll: true, view: "top", projection: "orthographic" })
      .success,
    true,
  );
});

test("grounding uses loaded bounds, handles the surrounding floor, and preserves other transforms", () => {
  const { pack, scene, object } = fixture();
  scene.terrain = {
    shape: "rectangle",
    width: 8,
    depth: 8,
    thickness: 0.4,
    center: [0, 0],
    topColor: "#668844",
    sideColor: "#443322",
    hillHeight: 1,
    hillScale: 3,
    hillSeed: 17,
  };
  object.position = [1, 2, 2];
  object.rotation = [0.2, 0.3, 0.4];
  object.scale = 1.5;
  const outside = {
    ...object,
    id: crypto.randomUUID(),
    position: [10, 4, 0] as [number, number, number],
  };
  scene.objects.push(outside);
  const inspection = response(pack.id, scene.id);
  inspection.scene = structuredClone(scene);
  inspection.objects = [
    { id: object.id, modelId: object.modelId, bounds: { min: [0, -1.2, 1], max: [2, 4, 3] } },
    { id: outside.id, modelId: outside.modelId, bounds: { min: [9, 1, -1], max: [11, 6, 1] } },
  ];
  const one = groundSceneFromInspection(inspection, [object.id]);
  const hill = groundSurfaceHeightAt(scene.terrain, 1, 2);
  assert.ok(hill > 0);
  assert.deepEqual(one.objects[0]!.position, [1, 2 + hill + 1.2, 2]);
  assert.deepEqual(one.objects[1]!.position, [10, 4, 0]);
  assert.deepEqual(one.objects[0]!.rotation, object.rotation);
  assert.equal(one.objects[0]!.scale, object.scale);
  const all = groundSceneFromInspection(inspection);
  assert.deepEqual(all.objects[1]!.position, [10, 2.58, 0]);
  assert.deepEqual(inspection.scene.objects[0]!.position, [1, 2, 2]);
  assert.throws(
    () => groundSceneFromInspection(inspection, [crypto.randomUUID()]),
    /Unknown scene object/,
  );
  inspection.objects[0]!.bounds = null;
  assert.throws(() => groundSceneFromInspection(inspection), /no loaded bounds/);
});

studioTest("ground tool validates instances and returns a live preview", async () => {
  const { pack, scene, object } = fixture();
  assert.equal(groundInputSchema.safeParse({ packId: pack.id, objectIds: [] }).success, false);
  assert.equal(
    groundInputSchema.safeParse({ packId: pack.id, objectIds: [object.id, object.id] }).success,
    false,
  );
  await assert.rejects(async () => {
    await ground.execute!({ packId: pack.id, objectIds: [crypto.randomUUID()] }, {} as never);
  }, /Unknown scene object/);
  let command: unknown;
  mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    command = JSON.parse(init.body as string).command;
    return Response.json({ ok: true, result: response(pack.id, scene.id) });
  });
  const preview = await ground.execute!({ packId: pack.id, objectIds: [object.id] }, {} as never);
  assert.deepEqual(command, { type: "ground", objectIds: [object.id] });
  assert.ok("base64" in preview);
  const output = await ground.toModelOutput!(preview);
  assert.equal(output.type, "content");
  if (output.type !== "content") throw new Error("Expected ground vision output");
  assert.equal(output.value[1]?.type, "file");
});

test("arrays add rows of new objects and extend copies from their source", async () => {
  const { pack, model, object } = fixture();
  const input = {
    packId: pack.id,
    arrays: [
      {
        modelId: model.id,
        shape: "row",
        count: 3,
        spacing: 2,
        position: [0, 0, -4],
        group: "Lamps",
      },
      { objectIds: [object.id], shape: "grid", count: 4, spacing: [1, 3], columns: 2 },
    ],
  };
  assert.equal(arrangementSchema.safeParse(input).success, true);
  const result = await arrange.execute!(arrangementSchema.parse(input), {} as never);
  assert.ok("createdObjectIds" in result);
  // Three new lamps and three copies; the source counts as the grid's first.
  assert.equal(result.createdObjectIds.length, 6);
  const saved = getPack(pack.id).scenes[0]!;
  const lamps = saved.groups?.find((group) => group.name === "Lamps");
  assert.ok(lamps);
  const row = saved.objects.filter((item) => item.groupId === lamps.id);
  assert.deepEqual(
    row.map((item) => item.position),
    [
      [-2, 0, -4],
      [0, 0, -4],
      [2, 0, -4],
    ],
  );
  assert.deepEqual(saved.objects[0]!.position, [1, 0, 2]);
  assert.deepEqual(
    saved.objects.slice(-3).map((item) => item.position),
    [
      [2, 0, 2],
      [1, 0, 5],
      [2, 0, 5],
    ],
  );
  const output = await arrange.toModelOutput!(result);
  assert.equal(output.type, "json");
  assert.deepEqual((output.value as { createdGroupIds: string[] }).createdGroupIds, [lamps.id]);
});

test("array input needs one source and each shape's size", () => {
  const packId = crypto.randomUUID();
  const modelId = crypto.randomUUID();
  const objectId = crypto.randomUUID();
  for (const array of [
    { shape: "row", count: 3, spacing: 1 },
    { modelId, objectIds: [objectId], shape: "row", count: 3, spacing: 1, position: [0, 0, 0] },
    { modelId, shape: "row", count: 3, spacing: 1 },
    { modelId, shape: "circle", count: 3, position: [0, 0, 0] },
    { modelId, shape: "row", count: 3, spacing: [1, 2], position: [0, 0, 0] },
    { objectIds: [objectId], shape: "row", count: 1, spacing: 1 },
  ])
    assert.equal(
      arrangementSchema.safeParse({ packId, arrays: [array] }).success,
      false,
      JSON.stringify(array),
    );
});

test("align and distribute use the models' bounds", async () => {
  const { pack, model, object } = fixture();
  const added = await arrange.execute!(
    {
      packId: pack.id,
      additions: [
        { modelId: model.id, position: [4, 1, 0], scale: 2 },
        { modelId: model.id, position: [9, 0.5, 3] },
      ],
    },
    {} as never,
  );
  assert.ok("createdObjectIds" in added);
  const ids = [object.id, ...added.createdObjectIds];
  await arrange.execute!(
    {
      packId: pack.id,
      align: [{ objectIds: ids, axis: "y", to: "min" }],
      distribute: [{ objectIds: ids, axis: "x" }],
    },
    {} as never,
  );
  const saved = getPack(pack.id).scenes[0]!.objects;
  const bounds = (await import("../src/shared/glb-complexity.ts")).inspectGlbComplexity(
    fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url)),
  ).bounds!;
  // Bottoms level with the lowest one: the scale 1 objects share a height, and the
  // doubled one sits so its own bottom meets theirs.
  const bottom = (item: (typeof saved)[number]) => item.position[1] + bounds.min[1] * item.scale;
  const lowest = Math.min(...[1, 0, 0.5].map((y, index) => y + bounds.min[1] * [1, 2, 1][index]!));
  for (const item of saved) assert.ok(Math.abs(bottom(item) - lowest) < 1e-9);
  // The middle one is spaced so both gaps match, and the ends stay.
  const width = bounds.max[0] - bounds.min[0];
  const [first, middle, last] = saved;
  assert.equal(first!.position[0], 1);
  assert.equal(last!.position[0], 9);
  const gapBefore = middle!.position[0] + bounds.min[0] * 2 - (first!.position[0] + bounds.max[0]);
  const gapAfter = last!.position[0] + bounds.min[0] - (middle!.position[0] + bounds.max[0] * 2);
  assert.ok(Math.abs(gapBefore - gapAfter) < 1e-9);
  assert.ok(width > 0);
  // Unchanged on the other axes.
  assert.deepEqual(
    saved.map((item) => item.position[2]),
    [2, 0, 3],
  );
});

test("one call adds at most a thousand objects, however its arrays add up", async () => {
  const { pack, model, object } = fixture();
  const rows = Array.from({ length: 6 }, (_, index) => ({
    modelId: model.id,
    shape: "row" as const,
    count: 200,
    spacing: 1,
    position: [0, 0, index] as [number, number, number],
  }));
  assert.equal(arrangementSchema.safeParse({ packId: pack.id, arrays: rows }).success, true);
  assert.throws(
    () => arrange.execute!(arrangementSchema.parse({ packId: pack.id, arrays: rows }), {} as never),
    /would add 1200 objects; one call adds at most 1000/,
  );
  // Copies of a set count every member.
  const sets = [{ objectIds: Array(10).fill(object.id), shape: "row", count: 102, spacing: 1 }];
  assert.throws(
    () => arrange.execute!(arrangementSchema.parse({ packId: pack.id, arrays: sets }), {} as never),
    /would add 1010 objects/,
  );
  assert.equal(getPack(pack.id).scenes[0]!.objects.length, 1);
  // The schema bounds how many arrays and sources a call can name.
  const many = Array.from({ length: 51 }, () => rows[0]!);
  assert.equal(arrangementSchema.safeParse({ packId: pack.id, arrays: many }).success, false);
  const sources = [{ objectIds: Array(201).fill(object.id), shape: "row", count: 2, spacing: 1 }];
  assert.equal(arrangementSchema.safeParse({ packId: pack.id, arrays: sources }).success, false);
  // A thousand is allowed.
  const fits = rows.slice(0, 5);
  const result = await arrange.execute!(
    arrangementSchema.parse({ packId: pack.id, arrays: fits }),
    {} as never,
  );
  assert.ok("createdObjectIds" in result);
  assert.equal(result.createdObjectIds.length, 1000);
});

studioTest(
  "a big scene comes back as a summary, with details only for the objects asked for",
  async () => {
    const { pack, model, scene } = fixture();
    const crate = addModel(pack.id, "Crate");
    const fresh = getPack(pack.id).scenes[0]!;
    for (let index = 0; index < 120; index++)
      fresh.objects.push({
        id: crypto.randomUUID(),
        modelId: index % 2 ? crate.id : model.id,
        position: [index, 0, 0],
        rotation: [0, 0, 0],
        scale: 1,
      });
    setScene(pack.id, fresh);
    mock.method(globalThis, "fetch", async () => {
      const result = response(pack.id, scene.id);
      result.objects = result.scene.objects.map((object) => ({
        id: object.id,
        modelId: object.modelId,
        bounds: {
          min: object.position,
          max: object.position.map((value) => value + 1) as [number, number, number],
        },
      }));
      return Response.json({ ok: true, result });
    });
    type Read = {
      objectCount: number;
      objects?: Array<{ id: string; bounds: unknown; position: number[] }>;
      objectsByModel?: Array<{ name: string; count: number; bounds: { max: number[] } }>;
      scene: Record<string, unknown>;
      models: Array<{ name: string }>;
    };
    const read = async (input: object) =>
      (await inspect.execute!({ packId: pack.id, ...input }, {} as never)) as unknown as Read;
    const summary = await read({});
    assert.equal(summary.objectCount, 121);
    assert.equal(summary.objects, undefined);
    assert.ok(!("objects" in summary.scene), "the scene doesn't repeat the objects");
    assert.deepEqual(
      summary.objectsByModel!.map(({ name, count }) => [name, count]),
      [
        ["Lantern", 61],
        ["Crate", 60],
      ],
    );
    assert.equal(summary.objectsByModel![1]!.bounds.max[0], 120);
    const crates = await read({ objectQuery: "crate" });
    assert.equal(crates.objects!.length, 60);
    assert.ok(crates.objects![0]!.bounds && crates.objects![0]!.position, "transform and bounds");
    const one = await read({ objectIds: [crates.objects![0]!.id] });
    assert.equal(one.objects!.length, 1);
    mock.restoreAll();
  },
);

studioTest("a whole-scene selection comes back as its first IDs and a count", async () => {
  const { pack, scene } = fixture();
  const ids = Array.from({ length: 1368 }, () => crypto.randomUUID());
  mock.method(globalThis, "fetch", async () =>
    Response.json({
      ok: true,
      result: { ...response(pack.id, scene.id), selectedObjectIds: ids },
    }),
  );
  type Selected = { selectedObjectIds: string[]; selectedCount?: number };
  // What the model reads: the camera's text beside its image, and the scene read.
  const preview = await camera.execute!({ packId: pack.id, frameAll: true }, {} as never);
  assert.ok("base64" in preview);
  const viewed = await camera.toModelOutput!(preview);
  if (viewed.type !== "content" || viewed.value[0]!.type !== "text")
    throw new Error("Expected camera text and image");
  const read = await inspect.execute!({ packId: pack.id }, {} as never);
  for (const result of [JSON.parse(viewed.value[0]!.text), read] as Selected[]) {
    assert.deepEqual(result.selectedObjectIds, ids.slice(0, 20));
    assert.equal(result.selectedCount, 1368);
  }
  mock.restoreAll();
});

test("grounding cannot save measurements of a superseded model revision", () => {
  const { pack, model, scene } = fixture();
  const expected = getPack(pack.id).scenes[0]!;
  const revisions = { [model.id]: getPack(pack.id).models[0]!.selectedRevisionId! };
  const next = structuredClone(expected);
  next.objects[0]!.position[1] = 4;
  addRevision(
    pack.id,
    model.id,
    fs.readFileSync(new URL("../fixtures/cart.glb", import.meta.url)),
    "sample",
    "New geometry",
  );
  assert.throws(() => replaceScene(pack.id, expected, next, revisions), /changed while grounding/);
  assert.deepEqual(getPack(pack.id).scenes[0], scene);
});

test("kit parts turn about their own pivots and only fill their own mounts", async () => {
  const { pack, model } = fixture();
  const modelId = model.id;
  addRevision(
    pack.id,
    modelId,
    Buffer.from(
      writeGlb({
        nodes: [
          { name: "Pole", mesh: 0, translation: [9, 0, 0], children: [1] },
          { name: "socket_flag", translation: [0, 2, 0] },
          { name: "Flag", mesh: 1, translation: [5, 0, 0] },
        ],
        meshes: [{}, {}],
      }),
    ),
    "sample",
    "Kit",
  );
  const place = (changes: object) =>
    arrange.execute!(arrangementSchema.parse({ packId: pack.id, ...changes }), {} as never);
  await place({
    clear: true,
    additions: [{ modelId, part: "Pole", position: [4, 0, 1], rotation: [0, Math.PI, 0] }],
    arrays: [
      { shape: "row", modelId, part: "*", position: [0, 0, 0], spacing: 2 },
      { shape: "spots", modelId, part: "Flag", onto: modelId, spot: "socket_flag" },
    ],
  });
  const saved = getPack(pack.id).scenes[0]!;
  assert.deepEqual(
    saved.objects.map((o) => o.part),
    ["Pole", "Pole", "Flag", "Flag", "Flag"],
  );
  assert.deepEqual(
    saved.objects.slice(3).map((o) => o.position),
    [
      [4, 2, 1],
      [-1, 2, 0],
    ],
  );
  assert.equal(saved.objects[3]!.attached?.to, saved.objects[0]!.id);
  await assert.rejects(
    async () =>
      place({ clear: true, additions: [{ modelId, part: "Missing", position: [0, 0, 0] }] }),
    /Missing/,
  );
  assert.deepEqual(getPack(pack.id).scenes[0], saved);
});
