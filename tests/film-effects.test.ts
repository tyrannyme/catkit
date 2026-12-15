import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import * as THREE from "three";
import type {} from "../src/renderer/globals.d.ts";
import { viewportEffects } from "../src/renderer/viewport-effects.ts";
import {
  createFilm,
  createFilmPreview,
  filmFrames,
  filmRun,
  previewEffects,
} from "../src/renderer/viewport-film.ts";
import { installViewportHost } from "../src/renderer/viewport-host.ts";
import { effectSetSchema, type SceneEffect } from "../src/shared/effects.ts";
import type { Pack } from "../src/shared/pack.ts";
import { filmSchema, type ShotFilm } from "../src/shared/scene-shots.ts";
import type { z } from "zod";

const table = effectSetSchema.parse({
  format: "catkit-effects",
  version: 1,
  kinds: {
    puff: {
      shape: "glow",
      colors: ["FFFFFF", "888888"],
      life: [20, 50],
      radius: [40, 90],
      vary: 300,
      rise: 600,
      becomes: "ash",
    },
    ash: { shape: "shard", colors: ["888888", "222222"], life: [5, 15], radius: [20, 5] },
    band: { shape: "ribbon", colors: ["FFFFFF", "446688"], life: [12, 12], radius: [60, 0] },
  },
  effects: {
    smoke: {
      loop: 30,
      emit: [{ kind: "puff", for: 30, every: 2, count: 2, spread: 30, speed: [200, 900] }],
    },
    slow: { loop: 50, emit: [{ kind: "puff", for: 50, every: 5, speed: [100, 300] }] },
    trail: { loop: 40, emit: [{ kind: "band", for: 40 }] },
    burst: { emit: [{ kind: "ash", count: 6, spread: 180, speed: [500, 500], inherit: 500 }] },
  },
});

beforeEach(() =>
  installViewportHost({
    getPackText: () => assert.fail(),
    readAssetBytes: async () => new TextEncoder().encode(JSON.stringify(table)),
    replaceScene: () => assert.fail(),
  }),
);

const eye = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100);
eye.position.set(0, 3, 20);
eye.updateMatrixWorld();

/** A scene whose kite carries a spot at its tail, with the given effects ready to play. */
async function stage(rows: Omit<SceneEffect, "set">[]) {
  const world = new THREE.Scene();
  const kite = new THREE.Group();
  const spot = new THREE.Group();
  spot.name = "socket_tail";
  spot.position.set(0, 0, -1);
  // As the viewport loads a model: what no clip moves doesn't update itself.
  spot.updateMatrix();
  spot.matrixAutoUpdate = false;
  kite.add(spot);
  world.add(kite);
  let ready = () => {};
  const loaded = new Promise<void>((resolve) => (ready = resolve));
  const effects = viewportEffects(world, (id) => (id === "kite" ? kite : undefined), ready);
  const pack = { id: "pack", effectSets: [{ name: "demo", version: "1" }] } as unknown as Pack;
  effects.update(
    pack,
    rows.map((row) => ({ set: "demo", ...row })),
  );
  await loaded;
  /** In the order of the meshes' making, which decides between particles at one depth. */
  const inOrder = () =>
    world.children
      .filter((mesh): mesh is THREE.Mesh => mesh instanceof THREE.Mesh && mesh.visible)
      .map((mesh) => {
        const { color, opacity } = mesh.material as THREE.MeshBasicMaterial;
        const knots =
          mesh.userData.shape === "ribbon"
            ? [...mesh.geometry.getAttribute("position").array].map((value) => value.toFixed(5))
            : [];
        return [
          mesh.userData.shape,
          ...mesh.matrixWorld.elements.map((value) => value.toFixed(5)),
          ...knots,
          color.getHexString(),
          opacity.toFixed(5),
        ].join(" ");
      });
  const drawn = () => inOrder().toSorted();
  /** The film of a shot as the viewport makes it: its effects run, and each wanted frame drawn. */
  const shoot = (motion: z.input<typeof filmSchema>, format: "webm" | "gif" | "sheet") => {
    const parsed = filmSchema.parse(motion) as ShotFilm;
    const shot = {
      name: "Pass",
      width: 320,
      height: 180,
      camera: {
        position: [0, 3, 20] as [number, number, number],
        target: [0, 0, 0] as [number, number, number],
        projection: "perspective" as const,
        fov: 50,
      },
      film: parsed,
    };
    const made = createFilm({
      shot,
      objects: [
        { id: "kite", modelId: "Kite", position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      ],
      placed: () => ({ root: kite, content: kite }),
      nameOf: (id) => id,
      aim: () => eye,
    });
    const { fps, count } = filmFrames(parsed, format, false);
    const needs = effects.film({ seconds: count / fps, loop: parsed.loop === true })!;
    return { made, needs, fps, count };
  };
  const film = (motion: z.input<typeof filmSchema>, format: "webm" | "gif" | "sheet" = "webm") => {
    const { made, needs, fps, count } = shoot(motion, format);
    const ahead = Math.ceil(needs.warm * fps) + 1;
    const run = filmRun(made, { warm: needs.warm, play: effects.play }, { fps, count, ahead });
    const at = (index: number) => {
      run.reach(index);
      effects.tick(0, eye);
      return drawn();
    };
    return { needs, count, at };
  };
  /** The film of a shot as the viewport plays it, drawn at a time on the display's clock. */
  const preview = (motion: z.input<typeof filmSchema>) => {
    const { made, needs } = shoot(motion, "webm");
    const playing = createFilmPreview(made, () => {});
    const run = previewEffects(playing, { warm: needs.warm, play: effects.play });
    const at = (now: number) => {
      playing.advance(now);
      run();
      effects.tick(0, eye);
      return drawn();
    };
    return { playing, at, kite };
  };
  return { effects, film, preview, drawn, inOrder };
}

const circle: [number, number, number][] = [
  [4, 1, 0],
  [0, 1, 4],
  [-4, 1, 0],
  [0, 1, -4],
];
const flight = (path: [number, number, number][], closed = false) => [
  { objectId: "kite", path, closed, turn: true },
];
const tail = { to: "kite", spot: "socket_tail" };

test("a loop's effects are in full swing at its start and run from its end into it", async () => {
  const { film } = await stage([
    { effect: "smoke", position: [0, 0, 0], seed: 4, wind: [300, 0, 0] },
    { effect: "smoke", attach: tail, amount: 500 },
    { effect: "trail", attach: tail },
    { effect: "burst", position: [2, 0, 0] },
  ]);
  for (const format of ["webm", "gif"] as const) {
    const motion = { seconds: 2, loop: true, objects: flight(circle, true) };
    const { needs, count, at } = film(motion, format);
    assert.deepEqual([needs.joins, needs.notes], [true, []]);
    const first = at(0);
    assert.ok(first.length > 40, `${first.length} particles at the first frame`);
    const middle = at(count / 2);
    assert.notDeepEqual(middle, first);
    assert.deepEqual(at(count), first, `a ${format} joins`);
    // A GIF is drawn twice, the first time only here and there, and films are made again.
    assert.deepEqual(at(0), first);
    assert.deepEqual(at(count / 2), middle);
    assert.deepEqual(
      film(motion, format).at(count / 2),
      middle,
      "another film has the same frames",
    );
  }
});

test("a film draws its particles in the same order whatever the viewport drew before", async () => {
  const orders = [];
  for (const before of [0, 40]) {
    const { effects, film, inOrder } = await stage([
      { effect: "smoke", position: [0, 0, 0] },
      { effect: "trail", attach: tail },
    ]);
    for (let frame = 0; frame < before; frame += 1) effects.tick(frame / 60, eye);
    const { at } = film({ seconds: 2, loop: true, objects: flight(circle, true) });
    orders.push([0, 7, 31, 59].map((index) => (at(index), inOrder())));
  }
  assert.deepEqual(orders[1], orders[0]);
});

test("a loop film says which length its effects would join at, and which can't", async () => {
  const { film } = await stage([
    { effect: "slow", position: [0, 0, 0] },
    { effect: "slow", position: [1, 0, 0] },
    { effect: "smoke", position: [0, 0, 0] },
  ]);
  const { joins, notes } = film({ seconds: 2, loop: true }).needs;
  assert.equal(joins, false);
  assert.deepEqual(notes, [
    "Effects that don't loop in step with the film fade from its end into its start: slow. A film of 2.5 seconds needs no fade for them.",
  ]);
  assert.equal(film({ seconds: 2.5, loop: true }).needs.joins, true);
  assert.deepEqual(film({ seconds: 2 }).needs.notes, []);
  // 30 births a pass at a third of the amount leave part of one over.
  const part = await stage([{ effect: "smoke", position: [0, 0, 0], amount: 333 }]);
  assert.deepEqual([part.film({ seconds: 2, loop: true }).needs.joins], [false]);
});

test("an effect that plays once plays with the film, and once in each pass of a loop", async () => {
  const { film } = await stage([{ effect: "burst", position: [0, 0, 0] }]);
  const once = film({ seconds: 1 });
  assert.deepEqual(
    [once.at(-1), once.at(0), once.at(20)].map((drawn) => drawn.length),
    [0, 6, 0],
  );
  const { at, count } = film({ seconds: 1, loop: true });
  assert.equal(at(0).length, 6);
  assert.equal(at(count - 1).length, 0);
  assert.equal(at(count).length, 6);
});

test("a film that plays in the viewport shows its effects as the finished one does", async () => {
  const { film, preview } = await stage([
    { effect: "smoke", position: [0, 0, 0], seed: 4 },
    { effect: "trail", attach: tail },
    { effect: "burst", position: [2, 0, 0] },
  ]);
  const motion = { seconds: 2, fps: 60 as const, loop: true, objects: flight(circle, true) };
  const { at: made } = film(motion);
  const wanted = new Map([0, 30, 90].map((index) => [index, made(index)]));
  const { playing, at, kite } = preview(motion);
  // A display's frames, some of them late.
  let now = 1000;
  const until = (seconds: number) => {
    for (const end = now + seconds * 1000; now < end - 1e-6;)
      at((now = Math.min(end, now + (now % 3 ? 16 : 50))));
    return at(now);
  };
  assert.deepEqual(at(now), wanted.get(0));
  assert.deepEqual(until(0.5), wanted.get(30));
  assert.deepEqual(until(2), wanted.get(30), "a pass later");
  playing.pause();
  const { x } = kite.position;
  assert.deepEqual(until(1), wanted.get(30), "they wait with it");
  assert.equal(kite.position.x, x);
  for (const index of [90, 0, 30]) {
    playing.change({ time: index / 60 });
    assert.deepEqual(at(now), wanted.get(index), `taken to frame ${index}`);
  }
  playing.change({ playing: true });
  at(now);
  assert.deepEqual(until(1), wanted.get(90));
});

test("a mount that flies on a path has its trail from the first frame, and none back to the start", async () => {
  const { film } = await stage([{ effect: "trail", attach: tail }]);
  const across: [number, number, number][] = [
    [-6, 1, 0],
    [6, 1, 0],
  ];
  const places = (drawn: string[]) => drawn.map((mesh) => Number(mesh.split(" ")[13]));
  const reach = (drawn: string[]) => {
    const knots = drawn.flatMap((mesh) =>
      mesh
        .split(" ")
        .slice(17, 29)
        .filter((_, index) => index % 3 === 0)
        .map(Number),
    );
    return Math.max(...knots.map(Math.abs));
  };
  for (const loop of [false, true]) {
    const { at, count } = film({ seconds: 2, loop, objects: flight(across) });
    const first = places(at(0));
    assert.equal(first.length, loop ? 10 : 11, "the trail breaks only where the loop jumps");
    assert.ok(loop || Math.min(...first) < -7.9, "it comes from before the path's start");
    // At 6 m/s a tick is a tenth of a metre, so no piece of the trail is longer than that.
    for (const index of [0, 1, 2, count - 1, count, count + 1])
      assert.ok(reach(at(index)) < 0.11, `frame ${index} has a trail across the picture`);
  }
});

test("on the viewport's clock a time before the last one starts the effects again", async () => {
  const { effects, drawn } = await stage([{ effect: "smoke", position: [0, 0, 0] }]);
  const at = (time: number) => {
    effects.tick(time, eye);
    return drawn();
  };
  at(100);
  // Frames at 30 a second are two ticks apart, whichever way their times are rounded.
  const frames = Array.from({ length: 60 }, (_, index) => at(100 + index / 30));
  for (let index = 1; index < 8; index += 1)
    assert.equal(frames[index]!.length, 2 * (index + 1), `frame ${index}`);
  const again = frames.map((_, index) => at(index / 30));
  assert.deepEqual(again, frames);
});
