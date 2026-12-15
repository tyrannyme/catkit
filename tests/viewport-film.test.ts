import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  changedPixels,
  clipFit,
  createFilm,
  createFilmPreview,
  filmCamera,
  filmFrames,
} from "../src/renderer/viewport-film.ts";
import type { ClipTimeline } from "../src/renderer/viewport-clips.ts";
import { startGif } from "../src/shared/gif.ts";
import type { SceneObject } from "../src/shared/pack.ts";
import type { PlaygroundCamera } from "../src/shared/playground-agent.ts";
import type { z } from "zod";
import { filmSchema, putShot, shotSchema, type ShotFilm } from "../src/shared/scene-shots.ts";

const camera: PlaygroundCamera = {
  position: [0, 2, 10],
  target: [0, 0, 0],
  projection: "perspective",
  fov: 50,
};
const shotOf = (film: z.input<typeof filmSchema>, at = camera) => ({
  name: "Pass",
  width: 320,
  height: 180,
  camera: at,
  film: filmSchema.parse(film) as ShotFilm,
});
const near = (actual: number[], expected: number[], epsilon = 1e-3) =>
  assert.ok(
    actual.every((value, index) => Math.abs(value - expected[index]!) < epsilon),
    `${actual.map((value) => value.toFixed(4))} is not ${expected}`,
  );

test("a looping clip runs whole cycles, and one that changes speed much says which length wouldn't", () => {
  const walk = { duration: 1, loop: true };
  assert.deepEqual(clipFit(walk, { seconds: 4, loop: true }), { rate: 1 });
  assert.deepEqual(clipFit({ duration: 0.97, loop: true }, { seconds: 4, loop: true }), {
    rate: 0.97,
  });
  const { rate, better } = clipFit({ duration: 1.5, loop: true }, { seconds: 4, loop: true });
  assert.equal(rate, 1.125);
  assert.equal(better, 4.5);
  assert.equal(clipFit({ duration: 9, loop: true }, { seconds: 3, loop: true }).rate, 3);
  assert.deepEqual(clipFit({ duration: 1.5, loop: true }, { seconds: 4 }), { rate: 1 });
  assert.deepEqual(clipFit({ duration: 1.5, loop: false }, { seconds: 4, loop: true }), {
    rate: 1,
  });
});

test("the camera orbits its target, and a loop that isn't a whole turn swings back", () => {
  const turn = shotOf({ seconds: 4, orbit: 360, loop: true });
  near(filmCamera(turn, 0).position, [0, 2, 10]);
  near(filmCamera(turn, 1).position, [10, 2, 0]);
  near(filmCamera(turn, 4).position, [0, 2, 10]);
  const swing = shotOf({ seconds: 4, orbit: 90, loop: true });
  near(filmCamera(swing, 2).position, [10, 2, 0]);
  near(filmCamera(swing, 4).position, [0, 2, 10]);
  near(filmCamera(shotOf({ seconds: 4, orbit: 90 }), 4).position, [10, 2, 0]);
});

test("the camera passes through its keys and holds the first and last", () => {
  const key = (at: number, x: number, fov?: number) => ({
    at,
    position: [x, 2, 10] as [number, number, number],
    target: [x, 0, 0] as [number, number, number],
    ...(fov && { fov }),
  });
  const pan = shotOf({ seconds: 4, cameraKeys: [key(1, 0), key(3, 8, 30)] });
  near(filmCamera(pan, 0).position, [0, 2, 10]);
  // Two keys are a straight line at an even speed.
  near(filmCamera(pan, 1.5).position, [2, 2, 10]);
  near([filmCamera(pan, 2).fov], [40]);
  near(filmCamera(pan, 4).target, [8, 0, 0]);
  const bend = shotOf({ seconds: 4, cameraKeys: [key(0, 0), key(1, 5), key(4, 6)] });
  near(filmCamera(bend, 1).position, [5, 2, 10]);
  const speed = (at: number) =>
    (filmCamera(bend, at + 1e-3).position[0] - filmCamera(bend, at).position[0]) / 1e-3;
  assert.ok(Math.abs(speed(1 - 2e-3) - speed(1 + 1e-3)) < 0.05, "no jolt at a key");
});

test("a film's frames leave out the one that repeats, and a GIF has at most 20 a second", () => {
  assert.deepEqual(filmFrames({ seconds: 4, fps: 30, loop: true }, "webm", false), {
    fps: 30,
    count: 120,
    lead: 0,
    shown: [0, 15, 30, 45, 60, 75, 90, 105],
  });
  const gif = filmFrames({ seconds: 4, fps: 60, loop: true }, "gif", true);
  assert.deepEqual([gif.fps, gif.count, gif.lead], [20, 80, 10]);
  assert.equal(filmFrames({ seconds: 4, fps: 30 }, "webm", true).lead, 0);
  assert.equal(filmFrames({ seconds: 4, fps: 30, loop: true }, "sheet", true).lead, 0);
  const short = filmFrames({ seconds: 0.2, fps: 10, loop: true }, "webm", true);
  assert.deepEqual([short.count, short.lead], [2, 1]);
  assert.deepEqual([...new Set(short.shown)], [0, 1]);
});

type Placed = { root: THREE.Object3D; content: THREE.Object3D };
/** Objects as the viewport places them: a root that moves, holding the model. */
function stage(models: Record<string, THREE.Object3D>) {
  const scene = new THREE.Scene();
  const placed = new Map<string, Placed>();
  const objects: SceneObject[] = [];
  const view = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100);
  const add = (id: string, position: [number, number, number], more: Partial<SceneObject> = {}) => {
    const modelId = more.modelId ?? id;
    const root = new THREE.Group();
    const content = models[modelId]!;
    root.add(content);
    root.position.set(...position);
    scene.add(root);
    scene.updateMatrixWorld(true);
    placed.set(id, { root, content });
    objects.push({ id, modelId, position, rotation: [0, 0, 0], scale: 1, ...more } as SceneObject);
    return root;
  };
  const film = (motion: z.input<typeof filmSchema>, at = camera) =>
    createFilm({
      shot: shotOf(motion, at),
      objects,
      placed: (id) => placed.get(id),
      nameOf: (id) => id,
      aim(to) {
        view.position.set(...to.position);
        view.lookAt(...to.target);
        view.updateMatrixWorld();
        return view;
      },
    });
  return { add, film, objects };
}
const box = () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
async function critter() {
  const bytes = fs.readFileSync(new URL("../fixtures/jointed-critter.glb", import.meta.url));
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset), "");
  gltf.scene.animations = gltf.animations;
  for (const clip of gltf.animations) clip.userData = { loop: clip.name === "walk" };
  return gltf.scene;
}

test("an object flies its path facing along it, then stands where the scene has it", () => {
  const { add, film } = stage({ Kite: box() });
  const root = add("Kite", [0, 5, 0]);
  const made = film({
    seconds: 4,
    objects: [
      {
        objectId: "Kite",
        path: [
          [-4, 1, 0],
          [0, 1, 0],
          [4, 1, 0],
        ],
        turn: true,
      },
    ],
  });
  made.poseAt(1);
  near(root.position.toArray(), [-2, 1, 0]);
  near(new THREE.Vector3(0, 0, 1).applyQuaternion(root.quaternion).toArray(), [1, 0, 0]);
  made.poseAt(99);
  near(root.position.toArray(), [4, 1, 0]);
  made.restore();
  near(root.position.toArray(), [0, 5, 0]);
  near(root.quaternion.toArray(), [0, 0, 0, 1]);
});

test("a piece rides its spot through a clip and a path, and one on a still object stays", async () => {
  const parts = await critter();
  const { add, film } = stage({ Critter: parts, Bell: box(), Post: box(), Sign: box() });
  // The bell's copies of the objects come first, so a parent is posed before its piece all the same.
  const foot = parts.getObjectByName("leg_l")!;
  const bell = add("Bell", [0, 0.5, 0.2], { attached: { to: "Critter", spot: "leg_l" } });
  const body = add("Critter", [0, 0, 0]);
  add("Post", [3, 0, 0]);
  const sign = add("Sign", [3, 1, 0], { attached: { to: "Post", spot: "top" } });
  const from = new THREE.Matrix4();
  const seat = () => {
    body.updateMatrixWorld(true);
    bell.updateMatrixWorld(true);
    return from.copy(foot.matrixWorld).invert().multiply(bell.matrixWorld).elements.slice();
  };
  const before = seat();
  const made = film({
    seconds: 2,
    loop: true,
    objects: [
      {
        objectId: "Critter",
        clip: "Walk",
        path: [
          [0, 0, 0],
          [4, 0, 0],
        ],
      },
    ],
  });
  for (const at of [0.2, 0.7, 1.3]) {
    made.poseAt(at);
    near(seat(), before);
  }
  near([body.position.x], [2.6]);
  assert.ok(bell.position.x > 2);
  near(sign.position.toArray(), [3, 1, 0]);
  made.restore();
  near(bell.position.toArray(), [0, 0.5, 0.2]);
});

test("a model's entry films every copy, and a copy's own entry replaces it", async () => {
  const [first, second] = [await critter(), await critter()];
  const { add, film, objects } = stage({ one: first, two: second });
  add("one", [0, 0, 0]);
  add("two", [2, 0, 0]);
  for (const object of objects) object.modelId = "Critter";
  const pose = (root: THREE.Object3D) => {
    const parts: number[] = [];
    root.traverse((part) => parts.push(...part.quaternion.toArray(), ...part.position.toArray()));
    return parts;
  };
  const made = film({
    seconds: 1,
    objects: [
      { objectId: "two", clip: "die" },
      { modelId: "Critter", clip: "walk" },
    ],
  });
  made.poseAt(0.3);
  assert.notDeepEqual(pose(first), pose(second));
  made.restore();
  assert.throws(
    () => film({ seconds: 1, objects: [{ modelId: "Critter", clip: "fly" }] }),
    /Critter has no fly clip; it has die, hit, walk\./,
  );
  assert.throws(
    () => film({ seconds: 1, objects: [{ modelId: "Bird", clip: "fly" }] }),
    /The scene has no Bird to film\./,
  );
  assert.throws(
    () => film({ seconds: 1, objects: [{ objectId: "gone", clip: "fly" }] }),
    /The scene has no object gone to film\./,
  );
  const stuck: [number, number, number][] = [
    [1, 0, 0],
    [1, 0, 0],
  ];
  assert.throws(
    () => film({ seconds: 1, objects: [{ objectId: "one", path: stuck }] }),
    /must lead somewhere/,
  );
});

test("a loop that jumps says what does, and one that only jumps out of sight doesn't", async () => {
  const { add, film } = stage({ Kite: box(), Critter: await critter() });
  add("Kite", [0, 1, 0]);
  add("Critter", [0, 0, 0]);
  const path = (from: number, to: number) => ({
    objectId: "Kite",
    path: [
      [from, 1, 0],
      [to, 1, 0],
    ] as [number, number, number][],
  });
  const causes = (motion: object, at?: PlaygroundCamera) => {
    const made = film({ seconds: 4, loop: true, ...motion }, at);
    const found = made.jumps();
    made.restore();
    return found;
  };
  assert.deepEqual(causes({ objects: [path(-2, 2)] }), [
    "Kite's path is open: it ends 4.00 m from its start, in the picture",
  ]);
  assert.deepEqual(causes({ objects: [path(-40, 40)] }), []);
  const bend: [number, number, number][] = [
    [0, 1, 0],
    [2, 1, 0],
    [2, 1, 2],
    [0, 1, 0],
  ];
  assert.deepEqual(causes({ objects: [{ objectId: "Kite", path: bend, turn: true }] }), [
    "Kite's path ends facing another way than it starts",
  ]);
  assert.deepEqual(
    causes({ objects: [{ objectId: "Kite", path: bend.slice(0, 3), closed: true, turn: true }] }),
    [],
  );
  assert.deepEqual(causes({ objects: [{ objectId: "Critter", clip: "walk" }] }), []);
  assert.deepEqual(causes({ objects: [{ objectId: "Critter", clip: "die" }] }), [
    "Critter's die clip plays once and holds its last pose",
  ]);
  const key = (at: number, x: number) => ({
    at,
    position: [x, 2, 10],
    target: [x, 0, 0],
  });
  assert.deepEqual(causes({ cameraKeys: [key(0, 0), key(4, 3)] }), [
    "The last camera key shows another view than the first",
  ]);
});

test("the seam counts what changed, but not an edge that shimmers by a pixel", () => {
  const [width, height] = [8, 4];
  const picture = (lit: (x: number, y: number) => boolean) => {
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1)
        if (!lit(x, y)) pixels.fill(40, (y * width + x) * 4, (y * width + x) * 4 + 3);
    return pixels;
  };
  const half = picture((x) => x < 4);
  assert.equal(changedPixels(half, half, width), 0);
  assert.equal(
    changedPixels(
      half,
      picture((x) => x < 5),
      width,
    ),
    0,
  );
  assert.equal(
    changedPixels(
      half,
      picture((x) => x < 7),
      width,
    ),
    3 / width,
  );
  assert.equal(
    changedPixels(
      picture(() => true),
      picture(() => false),
      width,
    ),
    1,
  );
});

test("the film's timeline plays, steps, stops at its end and leaves the camera to who takes it", () => {
  const { add, film } = stage({ Kite: box() });
  const root = add("Kite", [0, 0, 0]);
  const made = film({
    seconds: 2,
    fps: 10,
    objects: [
      {
        objectId: "Kite",
        path: [
          [0, 0, 0],
          [2, 0, 0],
        ],
      },
    ],
  });
  let shown: ClipTimeline | null = null;
  const preview = createFilmPreview(made, (timeline) => (shown = timeline));
  const at = () => shown!.time;
  assert.deepEqual([shown!.clip, shown!.length, shown!.fps], ["Pass", 2, 10]);
  preview.advance(1000);
  preview.advance(1050);
  near([at(), root.position.x], [0.05, 0.05]);
  preview.change({ step: 1 });
  near([at()], [0.2]);
  assert.equal(preview.playing(), false);
  preview.change({ time: 1.95, playing: true });
  preview.advance(2000);
  preview.advance(2090);
  near([at()], [2]);
  assert.equal(preview.playing(), false, "a film that doesn't loop stops");
  assert.equal(preview.following(), true);
  preview.pause();
  assert.equal(preview.following(), false);
});

test("a GIF holds its frames, speed and endless loop, and what stays still costs little", () => {
  const [width, height] = [64, 64];
  const palette = [
    [0, 0, 0],
    [250, 40, 40],
  ];
  const frame = (x: number) => {
    const pixels = new Uint8Array(width * height * 4).fill(0);
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    for (let y = 0; y < height; y += 1) pixels.set([250, 40, 40], (y * width + x) * 4);
    return pixels;
  };
  const bytesOf = (frames: number[]) => {
    const gif = startGif(width, height, palette, 50);
    for (const x of frames) gif.add(frame(x));
    return Buffer.from(gif.finish());
  };
  const gif = bytesOf([1, 2, 3]);
  assert.equal(gif.subarray(0, 6).toString(), "GIF89a");
  assert.ok(gif.includes("NETSCAPE2.0"));
  // One block for each frame, at 5 hundredths of a second.
  const control = Buffer.from([0x21, 0xf9, 0x04]);
  const delays: number[] = [];
  for (let i = gif.indexOf(control); i >= 0; i = gif.indexOf(control, i + 1))
    delays.push(gif.readUInt16LE(i + 4));
  assert.deepEqual(delays, [5, 5, 5]);
  assert.ok(bytesOf([1, 1]).length < bytesOf([1, 40]).length);
});

test("a film keeps to its limits and stays with its shot until it is taken away", () => {
  const reads = (film: object) => filmSchema.safeParse({ seconds: 4, ...film }).success;
  assert.equal(filmSchema.parse({ seconds: 4 }).fps, 30);
  assert.equal(reads({ seconds: 31 }), false);
  assert.equal(reads({ fps: 24 }), false);
  const path = [
    [0, 0, 0],
    [1, 0, 0],
  ];
  assert.equal(reads({ objects: [{ objectId: "a", path }] }), true);
  assert.equal(reads({ objects: [{ modelId: "a", path }] }), false, "copies would fly as one");
  assert.equal(reads({ objects: [{ objectId: "a", path, closed: true }] }), false);
  assert.equal(reads({ objects: [{ objectId: "a" }] }), false);
  const key = (at: number) => ({ at, position: [0, 0, 1], target: [0, 0, 0] });
  assert.equal(reads({ cameraKeys: [key(0), key(4)] }), true);
  assert.equal(reads({ cameraKeys: [key(0), key(5)] }), false);
  assert.equal(reads({ cameraKeys: [key(2), key(1)] }), false);
  assert.equal(reads({ cameraKeys: [key(0), key(4)], orbit: 90 }), false);

  const shot = { name: "Pass", width: 1280, height: 720, camera };
  const scene = {
    id: "yard",
    name: "Yard",
    objects: [],
    background: "sky",
    ground: "plain",
    lighting: "studio",
    camera: [4, 3, 5],
  } as Parameters<typeof putShot>[0];
  const filmed = putShot(scene, { ...shot, film: filmSchema.parse({ seconds: 4 }) });
  assert.equal(filmed.shot.film!.seconds, 4);
  const kept = putShot(filmed.scene, { ...shot, width: 640 });
  assert.equal(kept.shot.film!.seconds, 4);
  assert.equal("film" in putShot(kept.scene, { ...shot, film: null }).shot, false);
  assert.equal(shotSchema.safeParse({ ...filmed.shot, width: 2560 }).success, false);
});
