import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { playgroundRoute } from "../src/renderer/conversation-registry.ts";
import { copiesOnScreen, shotScene } from "../src/renderer/viewport-agent.ts";
import type { PlaygroundScene } from "../src/shared/pack.ts";
import type { PlaygroundCamera, PlaygroundShotCommand } from "../src/shared/playground-agent.ts";
import { listShots, packWorld, putShot, removeShot } from "../src/shared/scene-shots.ts";

const camera: PlaygroundCamera = {
  position: [1.000049, 2, 8],
  target: [0, 0, 0],
  projection: "perspective",
  fov: 50,
  viewHeight: 5,
};
const empty: PlaygroundScene = {
  id: "night",
  name: "Night",
  objects: [],
  background: "slate",
  ground: "grid",
  lighting: "dusk",
  camera: [4, 3, 5],
};
const size = { width: 640, height: 360 };

test("saving a shot again moves it and keeps its ID and film", () => {
  const first = putShot(empty, { name: " Game ", ...size, camera });
  assert.equal(first.shot.name, "Game");
  assert.deepEqual(first.shot.camera, {
    position: [1, 2, 8],
    target: [0, 0, 0],
    projection: "perspective",
    fov: 50,
  });
  const film = { seconds: 4, fps: 30 as const };
  const filmed = { ...first.scene, shots: [{ ...first.shot, film }] };
  const again = putShot(filmed, {
    name: "game",
    width: 320,
    height: 180,
    camera: { ...camera, projection: "orthographic" },
  });
  assert.equal(again.scene.shots!.length, 1);
  assert.equal(again.shot.id, first.shot.id);
  assert.deepEqual(again.shot.film, film);
  assert.equal(again.shot.camera.viewHeight, 5);
  assert.deepEqual(again.scene.camera, empty.camera, "the scene's own camera stays");
  assert.equal("shots" in removeShot(again.scene, first.shot.id), false);
});

test("a pack's world needs its scene and its shot", () => {
  const { scene, shot } = putShot(empty, { name: "Game", ...size, camera });
  const world = { sceneId: scene.id, shotId: shot.id, at: [1, 0, 0] as [number, number, number] };
  assert.equal(packWorld({ world, scenes: [scene] })?.shot, shot);
  assert.equal(packWorld({ world, scenes: [empty] }), undefined);
  assert.equal(packWorld({ scenes: [scene] }), undefined);
});

test("a scene's shots are listed without their films, and up to a limit", () => {
  let scene = empty;
  for (let index = 0; index < 40; index++)
    scene = putShot(scene, { name: `Shot ${index}`, ...size, camera }).scene;
  scene.shots![0]!.film = { seconds: 6, fps: 30 };
  const listed = listShots(scene.shots);
  assert.equal(listed.shots?.length, 30);
  assert.equal(listed.shotsOmitted, 10);
  assert.equal(listed.shots![0]!.filmSeconds, 6);
  assert.equal("film" in listed.shots![0]!, false);
  assert.deepEqual(listShots(undefined), {});
});

test("a shot draws no grid and no depth of field, and lends the scene a model it lacks", () => {
  const scene: PlaygroundScene = {
    ...empty,
    postprocessing: { enabled: true, depthOfField: true },
    objects: [{ id: "a", modelId: "torch", position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }],
  };
  const command = (modelId: string): PlaygroundShotCommand => ({
    type: "shot",
    ...size,
    camera,
    subject: { modelId, position: [2, 0, 1] },
  });
  const held = shotScene(scene, command("torch"));
  assert.equal(held.ground, "plain");
  assert.equal(held.postprocessing?.depthOfField, false);
  assert.equal(held.objects.length, 1);
  const lent = shotScene(scene, command("crate"));
  assert.deepEqual(lent.objects.at(-1)?.position, [2, 0, 1]);
  const hidden = { ...scene, objects: [{ ...scene.objects[0]!, hidden: true }] };
  assert.equal(shotScene(hidden, command("torch")).objects.length, 2);
  assert.equal(scene.objects.length, 1, "nothing is saved");
});

test("a model is measured by its largest copy in the picture", () => {
  const box = (x: number, y: number, z: number, edge = 1) => {
    const root = new THREE.Group();
    root.position.set(x, y, z);
    root.add(new THREE.Mesh(new THREE.BoxGeometry(edge, edge, edge)));
    return root;
  };
  // 10 m high and wide at any distance, so a metre is 10 pixels.
  const flat = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
  flat.position.set(0, 0, 10);
  const seen = (...roots: THREE.Object3D[]) => copiesOnScreen(roots, flat, 100, 100);
  assert.deepEqual(seen(box(1, 2, 0)), { width: 10, height: 10, center: [60, 30], cut: false });
  assert.deepEqual(seen(box(5, 0, 0)), { width: 5, height: 10, center: [98, 50], cut: true });
  assert.deepEqual(seen(box(0, 0, 0), box(2, 0, 0, 3))?.width, 30);
  assert.equal(seen(box(8, 0, 0)), undefined);
  assert.equal(seen(box(0, 0, 20)), undefined, "behind an orthographic camera");
  assert.equal(seen(), undefined);

  const lens = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
  assert.equal(copiesOnScreen([box(0, 0, 5)], lens, 100, 100), undefined, "behind the lens");
  // Its front face is 1 m across, 1 m away, where the picture spans 2 m.
  assert.equal(copiesOnScreen([box(0, 0, -1.5)], lens, 100, 100)?.width, 50);
});

test("a shot never takes over the viewport of the conversation the person looks at", () => {
  const command = (type: string) => ({ packId: "pack", command: { type } });
  assert.equal(playgroundRoute(command("inspect"), "pack", null), "studio");
  assert.equal(playgroundRoute(command("shot"), "pack", null), "offscreen");
});
