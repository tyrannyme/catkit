import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { effectSetSchema, effectRows, effectSize, effectText } from "../src/shared/effects.ts";
import {
  createPack,
  readEffects,
  saveEffects,
  addModel,
  addRevision,
  getPack,
  recordEffectReview,
} from "../src/main/store.ts";
import { playEffect } from "../src/shared/effect-player.ts";
import { Vector3, Quaternion, PerspectiveCamera, Scene, type Mesh } from "three";
import { effectDrawing, screenWidths } from "../src/renderer/effect-drawing.ts";
import { starterMount, starterTable } from "../src/shared/starter-effects.ts";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import starter from "../guide/examples/starter.fx.json" with { type: "json" };
import { writeGlb } from "../src/shared/glb.ts";

const page = fs.readFileSync("docs/effects.md", "utf8");
const sample = effectSetSchema.parse(JSON.parse(page.split("```json")[1]!.split("```")[0]!));
test("effect tables reject broken schedules, references and cycles", () => {
  const dot = sample.kinds.dot!;
  for (const change of [
    { becomes: "dot" },
    { leaves: { kind: "dot", every: 2 } },
    { life: [3, 2] },
    { rise: 0.1 },
    { extra: 1 },
    { becomes: "missing" },
  ]) {
    assert(
      !effectSetSchema.safeParse({
        ...sample,
        kinds: { ...sample.kinds, dot: { ...dot, ...change } },
      }).success,
    );
  }
  for (const change of [{ at: 4 }, { at: 2, for: 3 }, { dir: [0, 0, 0] }, { speed: [2, 1] }]) {
    assert(
      !effectSetSchema.safeParse({
        ...sample,
        effects: { a: { loop: 4, emit: [{ kind: "dot", ...change }] } },
      }).success,
    );
  }
});
test("versions restore whole sets and bad edits leave the current version intact", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-effects-"));
  const old = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const id = createPack("Effects").id;
  const set = "test";
  const { version } = saveEffects(id, { set, kinds: sample.kinds, effects: sample.effects });
  assert.throws(() => saveEffects(id, { set, remove: { kinds: ["dust"] } }));
  assert.deepEqual(readEffects(id, set), sample);
  assert.equal(saveEffects(id, { set, remove: { effects: ["pulse"] } }).previous, version);
  assert.deepEqual(readEffects(id, set).effects, {});
  assert.equal(saveEffects(id, { set, restore: version }).version, version);
});

test("published center bounds, birth ticks, credit and stopping", () => {
  const p = playEffect(sample, "pulse");
  assert.deepEqual(
    Array.from({ length: 5 }, (_, tick) => {
      if (tick === 2) p.stop();
      const frame = p.step();
      return [
        frame.filter((x) => !x.age).length,
        frame.map((x) => x.center.y).sort((a, b) => a - b),
      ];
    }),
    [
      [2, [0, 0]],
      [1, [0, 10, 10]],
      [1, [10, 20]],
      [0, [30]],
      [0, []],
    ],
  );
  const q = playEffect(sample, "pulse");
  assert.deepEqual(
    Array.from({ length: 12 }, (_, i) =>
      q.step({ amount: 500 }).some((x) => !x.age && x.name === "dot") ? i : -1,
    ).filter((i) => i >= 0),
    [2, 6, 10],
  );
  const motion = structuredClone(sample),
    dot = motion.kinds.dot!;
  delete dot.becomes;
  delete dot.leaves;
  Object.assign(dot, { rise: 3600, drag: 500, wind: 500 });
  motion.effects.pulse!.emit[0]!.inherit = 500;
  const r = playEffect(motion, "pulse");
  r.step({ velocity: new Vector3(120, 0, 0) });
  assert.deepEqual(r.step({ wind: new Vector3(0, 0, 120) })[0]!.center.toArray(), [0.5, 5.5, 1]);
});

test("streaks follow their own motion, or the world's, as the page says", () => {
  const streak = (motion: "own" | "world", change: object = {}) => {
    const table = structuredClone(sample);
    const dot = table.kinds.dot!;
    delete dot.becomes;
    delete dot.leaves;
    Object.assign(dot, { shape: "streak", drag: 500, motion });
    table.effects.pulse = {
      emit: [{ kind: "dot", speed: [600, 600], inherit: 1000, ...change }],
    };
    const player = playEffect(effectSetSchema.parse(table), "pulse");
    const velocity = new Vector3(120, 0, 0);
    player.step({ velocity });
    const [p] = player.step({ velocity });
    return [p!.center.toArray(), p!.motion.toArray()].map((v) => v.map((x) => +x.toFixed(6)));
  };
  assert.deepEqual(streak("own"), [
    [1, 5, 0],
    [0, 300, 0],
  ]);
  assert.deepEqual(streak("world"), [
    [1, 5, 0],
    [60, 300, 0],
  ]);
  // A local one rides the mount, whose velocity now is what own leaves out.
  assert.deepEqual(streak("own", { space: "local" })[1], [0, 300, 0]);
  assert.deepEqual(streak("world", { space: "local" })[1], [120, 300, 0]);
});

test("births of one tick spread along a moving mount's path, as the page's table says", () => {
  const rows = page
    .split("| Tick | As above |")[1]!
    .split("\n")
    .slice(2, 8)
    .map((line) => line.split("|").slice(2, -1));
  const births = (change: object) => {
    const table = structuredClone(sample);
    delete table.kinds.dot!.leaves;
    delete table.kinds.dot!.becomes;
    Object.assign(table.effects.pulse!.emit[0]!, { every: 1, count: 5, ...change });
    const player = playEffect(effectSetSchema.parse(table), "pulse");
    return rows.map((_, tick) =>
      player
        .step({
          amount: 500,
          position: new Vector3(tick * 150, 0, 0),
          velocity: new Vector3(9000, 0, 0),
        })
        .filter((p) => !p.age)
        .map((p) => +p.center.x.toFixed(6)),
    );
  };
  for (const [column, change] of [{}, { every: 2 }, { inherit: 1000 }, { for: 3 }].entries())
    assert.deepEqual(
      births(change).map((found) => found.join(", ") || "none"),
      rows.map((row) => row[column]!.trim()),
      JSON.stringify(change),
    );
  // Local births ride the mount, and a burst starts at one place.
  const still = [
    [0, 0],
    [150, 150, 150],
    [300, 300],
    [450, 450, 450],
    [600, 600],
  ];
  assert.deepEqual(births({ space: "local" }).slice(0, 5), still);
  assert.deepEqual(births({ for: 0 }), [[0, 0], [], [], [], [600, 600, 600], []]);
});

test("births start again at the mount after the amount was 0", () => {
  const table = structuredClone(sample);
  delete table.kinds.dot!.leaves;
  Object.assign(table.effects.pulse!.emit[0]!, { every: 1, count: 2 });
  const player = playEffect(table, "pulse");
  const spans = [1000, 1000, 0, 1000, 1000].map((amount, tick) => {
    const x = player
      .step({ amount, position: new Vector3(tick * 100), velocity: new Vector3(6000) })
      .filter((p) => !p.age && p.name === "dot")
      .map((p) => Math.round(p.center.x));
    return x.map((at) => at - tick * 100);
  });
  assert.deepEqual(spans, [[0, 0], [-50, 0], [], [0, 0], [-50, 0]]);
});

test("particles near the eye stay within a share of the picture's height", () => {
  const table = structuredClone(sample);
  for (const shape of ["streak", "ribbon", "ball"] as const)
    table.kinds[shape] = { shape, colors: ["FFFFFF", "FFFFFF"], life: [9, 9], radius: [900, 900] };
  table.effects.near = {
    emit: ["streak", "ribbon", "ball"].map((kind) => ({ kind, for: 9, speed: [600, 600] })),
  };
  const player = playEffect(table, "near");
  player.step();
  player.step({ position: new Vector3(500, 0, 0) });
  const camera = new PerspectiveCamera(60, 2, 0.1, 100);
  const tallest = (distance: number, limits?: typeof screenWidths) => {
    const world = new Scene();
    camera.position.set(0, 0, distance);
    camera.updateMatrixWorld();
    effectDrawing(world, limits).draw(player.particles, camera);
    const found: Record<string, number> = {};
    for (const mesh of world.children as Mesh[]) {
      const { shape } = mesh.userData as { shape: string };
      const points = mesh.geometry.getAttribute("position");
      const corner = (i: number) => new Vector3().fromBufferAttribute(points, i);
      const width = shape === "ball" ? mesh.scale.x * 2 : corner(0).distanceTo(corner(1));
      const away = mesh.position.distanceTo(camera.position);
      const share = width / (2 * away * Math.tan(Math.PI / 6));
      const key = shape === "ball" ? "body" : shape;
      found[key] = Math.max(found[key] ?? 0, +(share * 1000).toFixed(1));
    }
    return found;
  };
  assert.deepEqual(tallest(1), screenWidths);
  assert.deepEqual(tallest(1, { streak: 100, ribbon: 100, body: 100 }), {
    streak: 100,
    ribbon: 100,
    body: 100,
  });
  // Far away nothing is cut: 1.8 m wide at 80 m is 19 thousandths.
  assert.equal(tallest(80).body, 19.5);
});

test("a starter's mount names the sizes that suit what it is on, as a share for the studio", () => {
  for (const name of Object.keys(starter.effects)) {
    const note = starterMount(starterTable, name)!;
    const sizes = /Size (\d+) suits a person, (\d+) a vehicle and (\d+) something 100 m/.exec(note);
    assert.ok(sizes, name);
    const [person, vehicle, large] = sizes.slice(1).map((size) => effectSize.parse(Number(size)));
    assert.ok(person! < vehicle! && vehicle! < large!, note);
    assert.ok(starterMount(starterTable, name, true)!.includes(`Size ${person! / 10}% suits`));
  }
});

test("the energy bolt takes its color from tint", () => {
  const lit = (tint?: string) =>
    playEffect(starterTable, "energy_bolt")
      .step(tint ? { tint } : {})
      .find((p) => p.local)!.color;
  assert.deepEqual([lit(), lit("FF4A3C")], [0xffffff, 0xff4a3c]);
});

test("size is bounded and only full-loop ribbons stay joined", () => {
  for (const size of [-1, 100001, 1.5]) assert.throws(() => playEffect(sample, "pulse", { size }));
  for (const size of [0, 100000])
    assert.equal(playEffect(sample, "pulse", { size }).step()[0]!.radius, size / 100);
  for (const [at, duration] of [
    [0, 60],
    [10, 50],
    [0, 50],
  ] as const) {
    const p = playEffect(
      effectSetSchema.parse({
        ...sample,
        kinds: { dust: { ...sample.kinds.dust, shape: "ribbon" } },
        effects: { trail: { loop: 60, emit: [{ kind: "dust", at, for: duration }] } },
      }),
      "trail",
    );
    const ids = [];
    for (let i = 0; i <= 60 + at; i++) if (p.step().length) ids.push(p.particles.at(-1)!.strip);
    assert.equal(ids[0] === ids.at(-1), at === 0 && duration === 60);
  }
});

test("scene placements survive row edits and verdicts bind to a version", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-fx-"));
  const old = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const packId = createPack("Scene").id,
    set = "demo";
  const first = saveEffects(packId, { set, kinds: sample.kinds, effects: sample.effects });
  await arrange.execute!(
    arrangementSchema.parse({ packId, effects: [{ set, effect: "pulse", position: [0, 1, 0] }] }),
    {} as never,
  );
  assert.equal(getPack(packId).scenes[0]!.effects?.[0]?.effect, "pulse");
  assert.throws(() => saveEffects(packId, { set, remove: { effects: ["pulse"] } }));
  const review = () =>
    recordEffectReview(packId, set, first.version, [
      { model: "pulse", verdict: "ready", defects: [] },
    ]);
  review();
  saveEffects(packId, { set, effects: { pulse: { emit: [{ kind: "dust" }] } } });
  assert.throws(review, /changed/);
  assert(!getPack(packId).effectSets![0]!.reviews);
});

test("the starter ships eight stand-alone effects with live particles and repeatable loop samples", () => {
  const table = effectSetSchema.parse(starter);
  assert.equal(Object.keys(table.effects).length, 8);
  for (const [name, row] of Object.entries(table.effects)) {
    const part = effectSetSchema.parse(JSON.parse(effectText(effectRows(table, name))));
    const player = playEffect(part, name, { repeatSamples: true });
    const births = () =>
      player
        .step()
        .filter((p) => !p.age)
        .map((p) => [p.name, p.seed, p.life]);
    const first = births();
    assert(first.length > 0);
    if (row.loop) {
      for (let i = 1; i < row.loop; i++) player.step();
      assert.deepEqual(
        births().filter(([kind]) => row.emit.some((e) => e.kind === kind)),
        first,
      );
    }
    player.stop();
    for (let i = 0; i < 200; i++) player.step();
    assert.equal(player.particles.length, 0);
  }
});

test("local parents ride a turning mount, retain birth tint and release children with world velocity", () => {
  const table = structuredClone(sample);
  const dot = table.kinds.dot!;
  delete dot.leaves;
  Object.assign(dot, { colors: ["tint", "tint"], life: [1, 1], wind: 1000 });
  table.effects.pulse!.emit[0] = {
    kind: "dot",
    space: "local",
    offset: [100, 0, 0],
    inherit: 1000,
    speed: [60, 60],
  };
  const player = playEffect(table, "pulse");
  const first = player.step({ tint: "8899AA", velocity: new Vector3(60, 0, 0) })[0]!;
  assert.equal(first.color, 0x8899aa);
  player.stop();
  const child = player.step({
    position: new Vector3(20, 0, 0),
    rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2),
    wind: new Vector3(0, 6000, 0),
    velocity: new Vector3(0, 120, 0),
  })[0]!;
  assert(child.center.distanceTo(new Vector3(19, 100, 0)) < 1e-7);
  assert(child.velocity.distanceTo(new Vector3(-60, 120, 0)) < 1e-7);
  assert.equal(child.name, "dust");
});
test("scene effects follow a named mount, reject unknown spots and leave with the object", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-fx-"));
  const old = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const packId = createPack("Mounts").id;
  const modelId = addModel(packId, "Chimney").id;
  addRevision(
    packId,
    modelId,
    Buffer.from(writeGlb({ nodes: [{ name: "socket_top", translation: [0, 1, 0] }] })),
    "sample",
    "First",
  );
  saveEffects(packId, { set: "demo", kinds: sample.kinds, effects: sample.effects });
  const edit = async (change: object) =>
    arrange.execute!(arrangementSchema.parse({ packId, ...change }), {} as never);
  const scene = () => getPack(packId).scenes[0]!;
  await edit({ additions: [{ modelId, position: [0, 0, 0] }] });
  const to = scene().objects[0]!.id;
  const attach = (spot: string) =>
    edit({ effects: [{ set: "demo", effect: "pulse", attach: { to, spot } }] });
  await assert.rejects(attach("socket_missing"), /Missing effect mount/);
  await attach("socket_top");
  await edit({ updates: [{ objectId: to, position: [1, 2, 3] }] });
  assert.equal(scene().effects?.[0]?.attach?.to, to);
  await edit({ removals: [to] });
  assert.deepEqual(scene().effects, []);
});

test("effect tables saved under the format's earlier name read and write with the new one", () => {
  const old = JSON.parse(effectText(sample));
  old.format = "catkit-effects";
  const table = effectSetSchema.parse(old);
  assert.equal(table.format, "particle-effects");
  assert.ok(effectText(table).startsWith('{"format":"particle-effects","version":1,'));
  assert.equal(effectSetSchema.safeParse({ ...old, format: "other-effects" }).success, false);
});
