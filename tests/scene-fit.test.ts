import { bank, ramp } from "./ground-fixture.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import {
  addModel,
  addRevision,
  createPack,
  getPack,
  releaseCheck,
  updateModelReviews,
} from "../src/main/store.ts";
import { writeGlb } from "../src/shared/glb.ts";
import { duplicateObjects } from "../src/shared/scene-groups.ts";
import { nearestSpot, checkFit } from "../src/shared/scene-fit.ts";
import { planStorePack } from "../src/shared/store-pack.ts";
import { shotsSchema, validateAttachments } from "../src/shared/scene-shots.ts";
import type { SceneObject } from "../src/shared/pack.ts";
import type { Spot } from "../src/shared/glb-spots.ts";

const s = Math.SQRT1_2;
const wall = (height = 2) =>
  Buffer.from(
    writeGlb({
      nodes: [
        { name: "socket_end_L", translation: [-1, 0, 0], rotation: [0, -s, 0, s] },
        { name: "socket_end_R", translation: [1, 0, 0], rotation: [0, s, 0, s] },
        { name: "socket_lamp_1", translation: [0, height, 0] },
      ],
    }),
  );
test("chains and mounts survive moves, copies and releases, detect changed spots and reseat", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-fit-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pack = createPack("Kit");
  const modelId = addModel(pack.id, "Wall").id;
  const lamp = addModel(pack.id, "Lamp").id;
  addRevision(pack.id, modelId, wall(), "sample", "First");
  addRevision(pack.id, lamp, Buffer.from(writeGlb({ nodes: [] })), "sample", "First");
  const edit = (input: object) =>
    arrange.execute!(arrangementSchema.parse({ packId: pack.id, ...input }), {} as never);
  const scene = () => getPack(pack.id).scenes[0]!;
  const lamps = { shape: "spots", onto: modelId, spot: "socket_lamp*", modelId: lamp };
  await edit({
    arrays: [
      {
        shape: "chain",
        spot: "socket_end_R",
        with: "socket_end_L",
        run: [{ modelId, count: 2 }],
        count: 2,
        position: [0, 0, 0],
      },
      lamps,
    ],
  });
  assert.equal(scene().objects.length, 8);
  const first = scene().objects[0]!,
    last = scene().objects[7]!;
  assert.ok(Math.abs(last.position[0] - 6) < 1e-6);
  assert.equal(last.position[1], 2);
  await edit({
    arrays: [lamps],
    updates: [{ objectId: first.id, position: [1, 0, 0], rotation: [0, Math.PI / 2, 0], scale: 2 }],
  });
  assert.equal(scene().objects.length, 8);
  assert.ok(Math.abs(scene().objects[7]!.position[2] + 12) < 1e-6);
  const copies = duplicateObjects(scene(), [first.id, scene().objects[4]!.id]);
  assert.equal(copies.scene.objects.at(-1)?.attached?.to, copies.ids[0]);
  const shipped = planStorePack(getPack(pack.id), { wip: true }).scene!.settings.objects!;
  assert.equal(shipped.length, 8);
  assert.equal(shipped[0]?.rotation.length, 4);
  assert.equal(shipped[4]?.attached?.to, shipped[0]?.id);
  addRevision(pack.id, modelId, wall(2.05), "sample", "Move spot");
  assert.ok(
    releaseCheck(pack.id).issues.some(
      (i) => i.warning && i.message.includes("10 cm from socket_lamp_1"),
    ),
  );
  await edit({ reseat: true });
  assert.equal(scene().objects[4]!.position[1], 4.1);
  await edit({ updates: [{ objectId: last.id, position: [0, 0, 0] }] });
  assert.equal(scene().objects.at(-1)?.attached, undefined);
  await edit({ updates: [{ objectId: last.id, attach: last.attached }] });
  assert.deepEqual(scene().objects.at(-1)?.attached, last.attached);
  await edit({ removals: [first.id] });
  assert.equal(scene().objects[0]?.attached, undefined);
});
test("the magnet skips occupied mounts, and checks bound long lists of gaps", () => {
  const spot: Spot = { name: "socket_lamp", position: [0, 2, 0], rotation: [0, 0, 0, 1] };
  const parent: SceneObject = {
    id: "post",
    modelId: "post",
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: 1,
  };
  const lamp: SceneObject = { ...parent, id: "lamp", modelId: "lamp", position: [0, 2.1, 0] };
  const link = { to: "post", spot: spot.name };
  const snapped = nearestSpot([parent], () => [spot], lamp, []);
  assert.deepEqual(snapped?.attached, link);
  const children = Array.from({ length: 500 }, (_, i) => ({
    ...lamp,
    id: String(i),
    attached: link,
  }));
  assert.equal(
    nearestSpot([parent, ...children], (o) => (o === parent ? [spot] : []), lamp, []),
    undefined,
  );
  const fit = checkFit([parent, ...children], (id) => (id === "post" ? [spot] : []), new Map());
  assert.equal(fit.issues.length, 12);
  assert.ok(fit.count >= 500);
  assert.throws(() => validateAttachments([{ ...parent, attached: link }]), /cycle/);
});
test("shot validation preserves cameras and rejects invalid time tracks", () => {
  const shot = {
    id: "a",
    name: "Wide",
    width: 640,
    height: 360,
    camera: { position: [0, 0, 1], target: [0, 0, 0], projection: "perspective", fov: 40 },
    film: { seconds: 1, fps: 20 },
  };
  assert.deepEqual(shotsSchema.parse([shot]), [shot]);
  assert.equal(shotsSchema.safeParse([shot, shot]).success, false);
  assert.equal(shotsSchema.safeParse([{ ...shot, film: { seconds: 1, fps: 24 } }]).success, false);
});

test("open ends check closure across spatial cells at two millimetres and half a degree", () => {
  const a: SceneObject = {
    id: "a",
    modelId: "a",
    position: [-0.001, 0, 0],
    scale: 1,
    rotation: [0, 0, 0],
  };
  const b: SceneObject = {
    ...a,
    id: "b",
    modelId: "b",
    position: [0.001, 0, 0],
    rotation: [0, Math.PI, 0],
  };
  const fit = () =>
    checkFit(
      [a, b],
      (id) => [
        {
          name: id === "a" ? "socket_end_L" : "socket_end_R",
          position: [0, 0, 0],
          rotation: [0, 0, 0, 1],
        },
      ],
      new Map(),
    );
  assert.equal(fit().count, 0);
  b.position[0] = 0.099;
  assert.match(fit().issues[0]!, /10 cm/);
  b.position[0] = 0;
  b.rotation[1] += Math.PI / 180;
  assert.match(fit().issues[0]!, /1°/);
});

test("fit only flags faces covering a patch of a tile, terrain or the visible floor", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-contact-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pack = createPack("Ground");
  const tile = addModel(pack.id, "Stone");
  updateModelReviews(pack.id, tile.id, { acceptance: bank });
  addRevision(pack.id, tile.id, Buffer.from(ramp(1, 1)), "sample", "Stone");
  const prop = addModel(pack.id, "Mat");
  addRevision(pack.id, prop.id, Buffer.from(ramp(0, 0)), "sample", "Mat");
  const fit = async (changes: object) => {
    const result = await arrange.execute!(
      arrangementSchema.parse({ packId: pack.id, clear: true, ...changes }),
      {} as never,
    );
    assert.ok("fit" in result);
    return result.fit;
  };
  const stone = { modelId: tile.id, position: [0, 1, 0], scale: 2, rotation: [0, Math.PI / 2, 0] };
  const mat = { modelId: prop.id, position: [0, 3, 0] };
  const hit = await fit({ additions: [stone, mat] });
  assert.match(hit.issues.join(), /Mat 1.*Stone 1.*1 cm/);
  const miss = await fit({
    additions: [
      stone,
      { ...mat, hidden: true },
      { ...mat, position: [1.5, 3, 0] },
      { ...mat, position: [0, 3.01, 0] },
      { ...mat, rotation: [0.1, 0, 0] },
      { ...mat, position: [1.45, 3, 1.45], rotation: [0, Math.PI / 4, 0] },
    ],
  });
  assert.equal(miss.count, 0);
  const floor = { ...mat, position: [0, -0.02, 0] };
  assert.equal((await fit({ additions: [floor] })).count, 1);
  assert.equal((await fit({ ground: "none", additions: [floor] })).count, 0);
  const terrain = {
    shape: "disc",
    width: 2,
    depth: 2,
    thickness: 0.1,
    center: [2, 2],
    topColor: "#ffffff",
    sideColor: "#aaaaaa",
  };
  const onBase = await fit({
    terrain,
    additions: [
      { ...mat, position: [2, 0, 2] },
      { ...mat, position: [0, 0, 0] },
    ],
  });
  assert.equal(onBase.count, 1);
  const many = await fit({ terrain: null, additions: [stone, ...Array(500).fill(mat)] });
  assert.equal(many.count, 500);
  assert.equal(many.issues.length, 12);
  t.diagnostic("500 contacts: " + JSON.stringify(many).length + " characters");
});
