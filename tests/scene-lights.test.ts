import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as THREE from "three";
import { defaultSceneLight, sceneLightsSchema } from "../src/shared/scene-lights.ts";
import { createViewportLights } from "../src/renderer/viewport-lights.ts";
import type { PlaygroundScene } from "../src/shared/pack.ts";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import { createPack, getPack, setScene } from "../src/main/store.ts";

const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const point = defaultSceneLight("point", id(1));
const spot = defaultSceneLight("spot", id(2));
const scene: PlaygroundScene = {
  id: id(3),
  name: "Lighting",
  objects: [],
  background: "slate",
  lighting: "dusk",
  ground: "plain",
  camera: [4, 3, 5],
};

test("local lights validate spot direction, IDs and aggregate shadow costs", () => {
  assert.equal(sceneLightsSchema.safeParse([point, spot]).success, true);
  assert.equal(sceneLightsSchema.safeParse([point, point]).success, false);
  assert.equal(sceneLightsSchema.safeParse([{ ...point, intensity: Infinity }]).success, false);
  assert.equal(sceneLightsSchema.safeParse([{ ...point, distance: 0 }]).success, false);
  assert.equal(sceneLightsSchema.safeParse([{ ...spot, target: spot.position }]).success, false);
  assert.equal(
    sceneLightsSchema.safeParse(
      Array.from({ length: 3 }, (_, i) => ({ ...point, id: id(i), castShadow: true })),
    ).success,
    false,
  );
  assert.equal(
    sceneLightsSchema.safeParse(
      Array.from({ length: 5 }, (_, i) => ({ ...spot, id: id(i), castShadow: true })),
    ).success,
    false,
  );
  assert.equal(
    sceneLightsSchema.safeParse(Array.from({ length: 12 }, (_, i) => ({ ...point, id: id(i) })))
      .success,
    true,
  );
  assert.equal(
    sceneLightsSchema.safeParse(Array.from({ length: 13 }, (_, i) => ({ ...point, id: id(i) })))
      .success,
    false,
  );
});

test("light edits retain renderer objects, release shadow maps, and isolate model view and scene switches", () => {
  const world = new THREE.Scene();
  const lights = createViewportLights(world);
  lights.update({ ...scene, lights: [{ ...point, castShadow: true }, spot] }, "playground");
  const p = world.children.find(
    (item): item is THREE.PointLight => item instanceof THREE.PointLight,
  )!;
  const s = world.children.find(
    (item): item is THREE.SpotLight => item instanceof THREE.SpotLight,
  )!;
  assert.ok(p);
  assert.ok(s);
  assert.equal(p.intensity, 12);
  assert.equal(p.distance, 6);
  assert.deepEqual(p.position.toArray(), point.position);
  assert.ok(world.children.includes(s.target));
  assert.ok(spot.type === "spot");
  assert.deepEqual(s.target.position.toArray(), spot.target);
  const target = new THREE.RenderTarget(1, 1);
  let disposed = 0;
  target.addEventListener("dispose", () => disposed++);
  p.shadow.map = target;
  lights.update({ ...scene, lights: [{ ...point, intensity: 24 }, spot] }, "playground");
  assert.equal(
    world.children.find((item) => item instanceof THREE.PointLight),
    p,
  );
  assert.equal(p.intensity, 24);
  assert.equal(disposed, 1);
  assert.equal(p.shadow.map, null);
  lights.update({ ...scene, lights: [point, spot] }, "model");
  assert.deepEqual(world.children, []);
  lights.update({ ...scene, lights: [spot] }, "playground");
  assert.equal(world.children.length, 2);
  lights.update(scene, "playground");
  assert.deepEqual(world.children, []);
  lights.update({ ...scene, lights: [point, spot] }, "playground");
  lights.dispose();
  assert.deepEqual(world.children, []);
});

test("light arrays persist through agent changes, reject invalid saves atomically and clear explicitly", async () => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-lights-"));
  process.env.CATKIT_DATA_DIR = directory;
  try {
    const pack = createPack("Lantern lighting");
    await arrange.execute!(
      arrangementSchema.parse({ packId: pack.id, lights: [point, spot] }),
      {} as never,
    );
    const saved = getPack(pack.id).scenes[0]!;
    assert.deepEqual(saved.lights, [point, spot]);
    assert.throws(() => setScene(pack.id, { ...saved, lights: [{ ...point, distance: -1 }] }));
    assert.deepEqual(getPack(pack.id).scenes[0], saved);
    await arrange.execute!(arrangementSchema.parse({ packId: pack.id, lights: null }), {} as never);
    assert.equal(getPack(pack.id).scenes[0]!.lights, undefined);
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
