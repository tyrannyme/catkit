import assert from "node:assert/strict";
import { afterEach, mock } from "node:test";
import { callPlayground } from "../agent/lib/playground.ts";
import type { PlaygroundCapture } from "../src/shared/playground-agent.ts";
import { studioTest } from "./studio-window.ts";

const packId = "11111111-1111-4111-8111-111111111111";
const sceneId = "22222222-2222-4222-8222-222222222222";
const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const result: PlaygroundCapture = {
  packId,
  sceneId,
  scene: {
    id: sceneId,
    name: "Test",
    objects: [],
    background: "cream",
    ground: "plain",
    lighting: "studio",
    camera: [4, 3, 5],
  },
  models: [],
  captures: [],
  width: 1,
  height: 1,
  base64: pixel,
  camera: { position: [4, 3, 5], target: [0, 0, 0], projection: "perspective", fov: 36 },
  objects: [],
  bounds: null,
  selectedObjectId: null,
};
afterEach(() => {
  mock.restoreAll();
});
function respond(value: unknown) {
  mock.method(globalThis, "fetch", async () => Response.json({ ok: true, result: value }));
}

studioTest(
  "playground client accepts renderer pixels but rejects stale pack and scene replies",
  async () => {
    respond(result);
    assert.deepEqual(await callPlayground(packId, sceneId, { type: "inspect" }), result);
    for (const stale of [
      { ...result, packId: sceneId },
      { ...result, sceneId: packId },
    ]) {
      mock.restoreAll();
      respond(stale);
      await assert.rejects(
        callPlayground(packId, sceneId, { type: "inspect" }),
        /different pack or scene/,
      );
    }
  },
);

studioTest(
  "playground client rejects missing, invalid, truncated, and wrong-sized image data",
  async () => {
    for (const base64 of [
      undefined,
      "not a png",
      Buffer.from("unrelated bytes").toString("base64"),
      pixel.slice(0, -12),
    ]) {
      respond({ ...result, base64 });
      await assert.rejects(callPlayground(packId, sceneId, { type: "inspect" }), /malformed|PNG/);
      mock.restoreAll();
    }
    respond({ ...result, width: 64, height: 64 });
    await assert.rejects(
      callPlayground(packId, sceneId, { type: "capture", width: 64, height: 64 }),
      /PNG dimensions/,
    );
    mock.restoreAll();
    respond(result);
    await assert.rejects(
      callPlayground(packId, sceneId, { type: "capture", width: 64, height: 64 }),
      /requested dimensions/,
    );
  },
);

studioTest(
  "camera replies validate and preserve the resulting preview image and geometry",
  async () => {
    respond(result);
    const camera = await callPlayground(packId, sceneId, { type: "camera", frameAll: true });
    assert.equal(camera.base64, pixel);
    assert.deepEqual(camera.camera, result.camera);
    mock.restoreAll();
    respond({ ...result, base64: undefined });
    await assert.rejects(
      callPlayground(packId, sceneId, { type: "camera", frameAll: true }),
      /malformed/,
    );
    mock.restoreAll();
    respond({ ...result, camera: { ...result.camera, position: [1, 2] } });
    await assert.rejects(
      callPlayground(packId, sceneId, { type: "camera", frameAll: true }),
      /malformed/,
    );
    mock.restoreAll();
    respond({ ...result, bounds: { min: [1, 0, 0], max: [0, 1, 1] } });
    await assert.rejects(callPlayground(packId, sceneId, { type: "inspect" }), /malformed/);
  },
);

studioTest("playground inspection preserves hidden flags for agent edits", async () => {
  const object = {
    id: "33333333-3333-4333-8333-333333333333",
    modelId: "44444444-4444-4444-8444-444444444444",
    position: [0, 0, 0] as [number, number, number],
    rotation: [0, 0, 0] as [number, number, number],
    scale: 1,
    hidden: true,
  };
  respond({
    ...result,
    scene: { ...result.scene, objects: [object] },
    objects: [{ id: object.id, modelId: object.modelId, bounds: null, hidden: true }],
  });
  const inspection = await callPlayground(packId, sceneId, { type: "inspect" });
  assert.equal(inspection.scene.objects[0]!.hidden, true);
  assert.equal(inspection.objects[0]!.hidden, true);
});
