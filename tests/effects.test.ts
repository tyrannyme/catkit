import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { effectSetSchema, effectRows, effectText } from "../src/shared/effects.ts";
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
import { Vector3, Quaternion } from "three";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import starter from "../guide/examples/starter.fx.json" with { type: "json" };
import { writeGlb } from "../src/shared/glb.ts";

const sample = effectSetSchema.parse(
  JSON.parse(fs.readFileSync("docs/effects.md", "utf8").split("```json")[1]!.split("```")[0]!),
);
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

test("size is bounded and only full-loop ribbons stay joined", () => {
  for (const size of [-1, 10001, 1.5]) assert.throws(() => playEffect(sample, "pulse", { size }));
  for (const size of [0, 10000])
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
