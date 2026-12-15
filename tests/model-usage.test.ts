import assert from "node:assert/strict";
import { test } from "node:test";
import { sceneUsage } from "../src/shared/model-usage.ts";

const object = (modelId: string) => ({
  id: crypto.randomUUID(),
  modelId,
  position: [0, 0, 0] as [number, number, number],
  rotation: [0, 0, 0] as [number, number, number],
  scale: 1,
});
const scene = (id: string, models: string[]) =>
  ({ id, name: `Scene ${id}`, objects: models.map(object) }) as never;

test("usage counts each scene's objects of the models, most used first", () => {
  const pack = {
    scenes: [scene("a", ["m1", "m2"]), scene("b", ["m1", "m1", "m1"]), scene("c", ["m3"])],
  };
  assert.deepEqual(sceneUsage(pack, ["m1"]), [
    { sceneId: "b", sceneName: "Scene b", count: 3 },
    { sceneId: "a", sceneName: "Scene a", count: 1 },
  ]);
  assert.deepEqual(
    sceneUsage(pack, ["m1", "m2"]).map((usage) => usage.count),
    [3, 2],
  );
  assert.deepEqual(sceneUsage(pack, ["unused"]), []);
});
