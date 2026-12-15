import assert from "node:assert/strict";
import { test } from "node:test";
import { Euler, Vector3 } from "three";
import type { PlaygroundScene, SceneObject } from "../src/shared/pack.ts";
import {
  alignObjects,
  arrayLayoutSchema,
  arrayObjects,
  arrayTransforms,
  distributeObjects,
  objectBox,
  type Box,
} from "../src/shared/scene-arrange.ts";

const base = {
  position: [1, 0, 2] as [number, number, number],
  rotation: [0, 0, 0] as [number, number, number],
  scale: 1,
};
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
const positions = (items: { position: number[] }[]) =>
  items.map((item) => item.position.map((value) => Math.round(value * 1000) / 1000 + 0));

test("a row is centred on the position for new objects", () => {
  const row = arrayTransforms(base, { shape: "row", count: 3, spacing: 2 });
  assert.deepEqual(positions(row), [
    [-1, 0, 2],
    [1, 0, 2],
    [3, 0, 2],
  ]);
  const alongZ = arrayTransforms(base, { shape: "row", count: 2, spacing: 1, axis: "z" });
  assert.deepEqual(positions(alongZ), [
    [1, 0, 1.5],
    [1, 0, 2.5],
  ]);
});

test("copies keep the source as the first slot and extend from it", () => {
  const source = {
    position: [5, 1, 0] as [number, number, number],
    rotation: [0.2, 0, 0] as [number, number, number],
    scale: 2,
  };
  const row = arrayTransforms(
    source,
    { shape: "row", count: 3, spacing: 1.5 },
    { keepFirst: true, jitter: { position: 1, seed: 4 } },
  );
  assert.deepEqual(row[0], source);
  assert.deepEqual(positions(row.slice(0, 1)), [[5, 1, 0]]);
  // Jitter moves the copies off their slots, but never the source.
  assert.notDeepEqual(positions(row.slice(1)), [
    [6.5, 1, 0],
    [8, 1, 0],
  ]);
  const plain = arrayTransforms(
    source,
    { shape: "row", count: 3, spacing: 1.5 },
    { keepFirst: true },
  );
  assert.deepEqual(positions(plain), [
    [5, 1, 0],
    [6.5, 1, 0],
    [8, 1, 0],
  ]);
  assert.deepEqual(plain[2]!.rotation, [0.2, 0, 0]);
  assert.equal(plain[2]!.scale, 2);
});

test("a grid fills rows along X, then Z, centred, with its own spacing per axis", () => {
  const grid = arrayTransforms(
    { ...base, position: [0, 0, 0] },
    { shape: "grid", count: 5, spacing: [2, 1], columns: 3 },
  );
  assert.deepEqual(positions(grid), [
    [-2, 0, -0.5],
    [0, 0, -0.5],
    [2, 0, -0.5],
    [-2, 0, 0.5],
    [0, 0, 0.5],
  ]);
  // About square by default.
  assert.equal(
    new Set(
      positions(arrayTransforms(base, { shape: "grid", count: 9, spacing: 1 })).map(
        (item) => item[2],
      ),
    ).size,
    3,
  );
});

test("a circle spaces objects evenly and can face its centre", () => {
  const ring = arrayTransforms(
    { ...base, position: [0, 0, 0] },
    { shape: "circle", count: 4, radius: 2, facing: "center" },
  );
  assert.deepEqual(positions(ring), [
    [0, 0, 2],
    [2, 0, 0],
    [0, 0, -2],
    [-2, 0, 0],
  ]);
  // Each one's front (+Z, turned by its yaw) points back at the centre.
  for (const item of ring) {
    assert.equal(item.rotation[0], 0);
    const yaw = item.rotation[1];
    assert.ok(Math.abs(yaw) <= Math.PI);
    const front = [Math.sin(yaw), Math.cos(yaw)];
    const toCentre = [-item.position[0] / 2, -item.position[2] / 2];
    near(front[0]! * toCentre[0]! + front[1]! * toCentre[1]!, 1);
  }
  // Copies of an object start the ring at the object, which stays as it is.
  const copies = arrayTransforms(
    { ...base, position: [0, 0, 0], rotation: [0, 0, 0] },
    { shape: "circle", count: 4, radius: 1, facing: "center" },
    { keepFirst: true },
  );
  assert.deepEqual(positions(copies), [
    [0, 0, 0],
    [-1, 0, 1],
    [0, 0, 2],
    [1, 0, 1],
  ]);
  // A tilted object turns about world Y, keeping its tilt.
  const tilted = arrayTransforms(
    { ...base, rotation: [0.3, 0, 0] },
    { shape: "circle", count: 2, radius: 1, facing: "outward" },
  );
  const up = new Vector3(0, 1, 0).applyEuler(new Euler(...tilted[1]!.rotation));
  near(up.y, Math.cos(0.3));
});

test("copies in a circle face its centre or away from it, as asked", () => {
  // One object at yaw 0 into a circle of 4, radius 2.
  const facing = (yaw: number, way: "center" | "outward") => {
    const ring = arrayTransforms(
      { position: [3, 0, -1], rotation: [0, yaw, 0], scale: 1 },
      { shape: "circle", count: 4, radius: 2, facing: way },
      { keepFirst: true },
    );
    const centre = [0, 2].map(
      (axis) => ring.reduce((sum, item) => sum + item.position[axis]!, 0) / ring.length,
    );
    return ring.map((item) => {
      const front = new Vector3(0, 0, 1).applyEuler(new Euler(...item.rotation));
      const to = [centre[0]! - item.position[0], centre[1]! - item.position[2]];
      return (front.x * to[0]! + front.z * to[1]!) / Math.hypot(to[0]!, to[1]!);
    });
  };
  for (const yaw of [0, 0.5, -2]) {
    for (const dot of facing(yaw, "center")) near(dot, 1);
    for (const dot of facing(yaw, "outward")) near(dot, -1);
  }
});

test("jitter is seeded and stays within its limits", () => {
  const layout = { shape: "row", count: 20, spacing: 1 } as const;
  const jitter = { position: 0.2, rotation: 0.3, scale: 0.1, seed: 7 };
  const once = arrayTransforms(base, layout, { jitter });
  assert.deepEqual(arrayTransforms(base, layout, { jitter }), once);
  assert.notDeepEqual(arrayTransforms(base, layout, { jitter: { ...jitter, seed: 8 } }), once);
  const plain = arrayTransforms(base, layout);
  once.forEach((item, index) => {
    assert.ok(Math.abs(item.position[0] - plain[index]!.position[0]) <= 0.2);
    assert.ok(Math.abs(item.position[2] - plain[index]!.position[2]) <= 0.2);
    assert.equal(item.position[1], plain[index]!.position[1]);
    assert.ok(Math.abs(item.rotation[1]) <= 0.3);
    assert.ok(item.scale >= 0.9 && item.scale <= 1.1);
  });
});

test("layouts reject sizes that would make no array", () => {
  assert.equal(arrayLayoutSchema.safeParse({ shape: "row", count: 0, spacing: 1 }).success, false);
  assert.equal(arrayLayoutSchema.safeParse({ shape: "row", count: 3, spacing: 0 }).success, false);
  assert.equal(arrayLayoutSchema.safeParse({ shape: "circle", count: 3 }).success, false);
  assert.equal(
    arrayLayoutSchema.safeParse({ shape: "grid", count: 201, spacing: 1 }).success,
    false,
  );
});

test("an object's box follows its scale and turn", () => {
  const local: Box = { min: [-1, 0, -0.5], max: [1, 2, 0.5] };
  const box = objectBox({ position: [10, 0, 0], rotation: [0, Math.PI / 2, 0], scale: 2 }, local);
  assert.deepEqual(
    [...box.min, ...box.max].map((value) => Math.round(value * 1000) / 1000),
    [9, 0, -2, 11, 4, 2],
  );
  assert.deepEqual(objectBox(base, undefined), { min: [1, 0, 2], max: [1, 0, 2] });
});

function scene(
  objects: Partial<SceneObject>[],
  groups?: PlaygroundScene["groups"],
): PlaygroundScene {
  return {
    id: "scene",
    name: "Scene",
    background: "cream",
    ground: "grid",
    lighting: "studio",
    camera: [4, 3, 5],
    objects: objects.map((object, index) => ({
      id: `o${index}`,
      modelId: "m",
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: 1,
      ...object,
    })),
    ...(groups ? { groups } : {}),
  };
}

// Unit cubes on the ground, from -0.5 to 0.5 on X and Z, whatever their scale.
const cubes = (object: SceneObject) =>
  objectBox(object, { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] });

test("align moves boxes to the selection's low side, centre or high side", () => {
  const start = scene([
    { position: [0, 0, 0] },
    { position: [3, 0, 1], scale: 2 },
    { position: [7, 0, 0] },
  ]);
  const ids = ["o0", "o1", "o2"];
  const left = alignObjects(start, ids, "x", "min", cubes);
  assert.deepEqual(
    left.objects.map((object) => object.position[0]),
    [0, 0.5, 0],
  );
  const right = alignObjects(start, ids, "x", "max", cubes);
  assert.deepEqual(
    right.objects.map((object) => object.position[0]),
    [7, 6.5, 7],
  );
  const middle = alignObjects(start, ids, "x", "center", cubes);
  assert.deepEqual(
    middle.objects.map((object) => object.position[0]),
    [3.5, 3.5, 3.5],
  );
  // Only the chosen axis moves.
  assert.deepEqual(
    middle.objects.map((object) => object.position[2]),
    [0, 1, 0],
  );
  const bottoms = alignObjects(
    scene([{ position: [0, 2, 0] }, { position: [3, 0.5, 0] }]),
    ["o0", "o1"],
    "y",
    "min",
    cubes,
  );
  assert.deepEqual(
    bottoms.objects.map((object) => object.position[1]),
    [0.5, 0.5],
  );
});

test("align moves a whole selected group as one piece and leaves others alone", () => {
  const start = scene(
    [
      { position: [0, 0, 0], groupId: "g" },
      { position: [2, 0, 0], groupId: "g" },
      { position: [10, 0, 0] },
      { position: [20, 0, 0] },
    ],
    [{ id: "g", name: "Stall" }],
  );
  const aligned = alignObjects(start, ["o0", "o1", "o2"], "x", "max", cubes);
  // The group keeps its spacing; its right edge meets the single object's.
  assert.deepEqual(
    aligned.objects.map((object) => object.position[0]),
    [8, 10, 10, 20],
  );
  // Part of a group aligns object by object.
  const partial = alignObjects(start, ["o1", "o2"], "x", "min", cubes);
  assert.deepEqual(
    partial.objects.map((object) => object.position[0]),
    [0, 2, 2, 20],
  );
});

test("distribute evens the gaps between boxes, keeping the ends", () => {
  const start = scene([
    { position: [0, 0, 0] },
    { position: [9, 0, 0] },
    { position: [1, 0, 0], scale: 2 },
    { position: [3, 0, 0] },
  ]);
  const even = distributeObjects(start, ["o0", "o1", "o2", "o3"], "x", cubes);
  // Boxes span -0.5 to 9.5; sizes 1+2+1+1 = 5, so each of the 3 gaps is 5/3.
  const gap = 5 / 3;
  const xs = even.objects.map((object) => object.position[0]);
  near(xs[0]!, 0);
  near(xs[2]!, 0.5 + gap + 1);
  near(xs[3]!, 0.5 + gap + 2 + gap + 0.5);
  near(xs[1]!, 9);
  // Two objects have nothing to even out.
  assert.equal(distributeObjects(start, ["o0", "o1"], "x", cubes), start);
  // An exact gap starts from the first and spaces the rest after it.
  const spaced = distributeObjects(start, ["o0", "o1", "o3"], "x", cubes, 0.5);
  assert.deepEqual(
    spaced.objects.map((object) => object.position[0]),
    [0, 3, 1, 1.5],
  );
});

test("an array of a set copies it whole, keeping its spacing and its groups' rule", () => {
  const start = scene(
    [
      { position: [0, 0, 0], groupId: "g" },
      { position: [1, 0, 0], groupId: "g" },
      { position: [5, 0, 5] },
    ],
    [{ id: "g", name: "Stall" }],
  );
  const row = arrayObjects(start, ["o0", "o1"], { shape: "row", count: 3, spacing: 4 });
  assert.equal(row.ids.length, 4);
  const copies = row.scene.objects.filter((object) => row.ids.includes(object.id));
  assert.deepEqual(positions(copies), [
    [4, 0, 0],
    [5, 0, 0],
    [8, 0, 0],
    [9, 0, 0],
  ]);
  // A whole group copied is a new group per copy, as duplicating does.
  assert.deepEqual(
    row.scene.groups?.map((group) => group.name),
    ["Stall", "Stall copy", "Stall copy 2"],
  );
  // A circle facing outward turns each copy of the set about its centre.
  const ring = arrayObjects(start, ["o0", "o1"], {
    shape: "circle",
    count: 2,
    radius: 1,
    facing: "outward",
  });
  const turned = ring.scene.objects.filter((object) => ring.ids.includes(object.id));
  // The set's centre (0.5, 0, 0) is on the ring in front of its centre; the opposite
  // slot is 2 m behind, turned half round, so its members swap sides.
  assert.deepEqual(positions(turned), [
    [1, 0, -2],
    [0, 0, -2],
  ]);
  near(Math.abs(turned[0]!.rotation[1]), Math.PI);
  // With a group name, the set and its copies become one group.
  const grouped = arrayObjects(
    start,
    ["o0", "o1", "o2"],
    { shape: "row", count: 2, spacing: 6 },
    {
      group: "Market",
    },
  );
  assert.deepEqual(
    grouped.scene.groups?.map((group) => group.name),
    ["Market"],
  );
  assert.equal(
    grouped.scene.objects.filter((object) => object.groupId === grouped.groupId).length,
    6,
  );
});

test("copying one object into a circle faces it as asked, whatever its heading", () => {
  // The review's case: a chair turned 90° into a circle facing the centre, through
  // arrayObjects as the Array dialog and arrange_playground copy.
  for (const yaw of [Math.PI / 2, 0, -2.5]) {
    for (const way of ["center", "outward"] as const) {
      const start = scene([{ position: [2, 0, 1], rotation: [0, yaw, 0] }]);
      const ring = arrayObjects(start, ["o0"], {
        shape: "circle",
        count: 4,
        radius: 1.5,
        facing: way,
      }).scene.objects;
      assert.deepEqual(ring[0]!.rotation, [0, yaw, 0], "the chair stays as it is");
      const centre = [0, 2].map(
        (axis) => ring.reduce((sum, item) => sum + item.position[axis]!, 0) / ring.length,
      );
      for (const item of ring) {
        const front = new Vector3(0, 0, 1).applyEuler(new Euler(...item.rotation));
        const to = [centre[0]! - item.position[0], centre[1]! - item.position[2]];
        near(
          (front.x * to[0]! + front.z * to[1]!) / Math.hypot(to[0]!, to[1]!),
          way === "center" ? 1 : -1,
        );
      }
    }
  }
});
