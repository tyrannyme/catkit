import assert from "node:assert/strict";
import { test } from "node:test";
import { glbEdges, compareEdges } from "../src/shared/glb-edges.ts";
import { mapCells } from "../src/shared/ground.ts";
import { checkFit } from "../src/shared/scene-fit.ts";
import { addGlbCollision } from "../src/main/glb-collision.ts";
import { evaluateChecks } from "../agent/lib/model-checks.ts";
import { parseGlb } from "../src/shared/glb.ts";
import { bank, ramp } from "./ground-fixture.ts";

test("read height fields in Blender row order and validate all border vertices", () => {
  const tile = glbEdges(ramp(), bank);
  assert.deepEqual(tile.errors, []);
  assert.deepEqual(tile.grid, {
    size: 1,
    quads: 1,
    heights: [
      [0, 0],
      [16, 16],
    ],
    kinds: [["Stone"]],
    edges: bank.edges,
  });
  assert.match(glbEdges(ramp(0.14), bank).errors.join(), /1\/16/);
  assert.match(glbEdges(ramp(1, 0, "Stone", -0.45), bank).errors.join(), /border/);
  assert.throws(() => glbEdges(ramp(), { ...bank, grid: { x: 2, y: 1 } }), /equal/);
});
test("builds accept mirrors, note materials, and name mismatched neighbours", () => {
  const edge = glbEdges(ramp(), bank).edges.xMin;
  const mirror = glbEdges(ramp(0, 1, "Earth"), bank).edges.xMax;
  assert.match(compareEdges(edge, mirror, 1, "Other").notes!.join(), /materials/);
  assert.match(
    compareEdges(edge, { ...edge, points: edge.points.slice(1) }, 1, "Other").error!,
    /same border vertices/,
  );
  const report = evaluateChecks(
    { objects: [], parts: 0, materials: [] },
    undefined,
    bank,
    undefined,
    "Bank",
    ramp(1.0625),
    undefined,
    [{ name: "Corner", tile: glbEdges(ramp(), bank) }],
  );
  assert.match(report.errors.join(), /6.25 cm higher than on Corner/);
});
test("scene checks compare turned edges as placed, including a reversed rise", () => {
  const tiles = new Map([["a", glbEdges(ramp(), bank)]]);
  const names = new Map([["a", "Bank"]]);
  const a = {
    id: "left",
    modelId: "a",
    position: [0, 0, 0] as [number, number, number],
    rotation: [0, 0, 0] as [number, number, number],
    scale: 1,
  };
  const b = {
    ...a,
    id: "right",
    position: [1, 0, 0] as [number, number, number],
    rotation: [0, Math.PI, 0] as [number, number, number],
  };
  const fit = () => checkFit([a, b], () => [], names, tiles);
  assert.match(fit().issues.join(), /row 1, column 2/);
  b.rotation[1] = 0;
  assert.equal(fit().count, 0);
  a.rotation[1] = b.rotation[1] = Math.PI / 2;
  b.position = [0, 0, 1];
  assert.equal(fit().count, 0);
  b.position[1] = 0.01;
  assert.equal(fit().count, 1);
});
test("ground below the scene's floor is reported with how far to raise it", () => {
  const tiles = new Map([["a", glbEdges(ramp(0, -0.75), bank)]]);
  const tile = (y: number) => ({
    id: "pond",
    modelId: "a",
    position: [0, y, 0] as [number, number, number],
    rotation: [0, 0, 0] as [number, number, number],
    scale: 1,
  });
  const issues = (y: number) =>
    checkFit(
      [tile(y)],
      () => [],
      new Map(),
      tiles,
      () => -0.02,
    ).issues;
  assert.match(issues(0).join(), /Raise all the ground.* by 0.75 m/);
  assert.deepEqual(issues(0.75), []);
});
test("map cells retain holes and turn suffixes, reject malformed maps", () => {
  assert.deepEqual(mapCells([". g2", "g ."], { g: "a" }), [
    { row: 0, column: 1, id: "a", turn: 2 },
    { row: 1, column: 0, id: "a", turn: 0 },
  ]);
  assert.throws(() => mapCells(["g .", "g"], { g: "a" }), /row 2/);
  assert.throws(() => mapCells([". g4"], { g: "a" }), /row 1, column 2/);
});
test("ground collision keeps steep banks and flat surfaces, never their hulls", () => {
  assert.deepEqual(addGlbCollision(ramp(), "convex", true).collision, {
    shape: "trimesh",
    triangles: 2,
    size: [1, 1, 1],
    node: "Collision",
  });
  for (const [height, shape] of [
    [0, "box"],
    [0.01, "trimesh"],
  ] as const) {
    const shipped = addGlbCollision(ramp(height), undefined, true);
    assert.equal(shipped.collision?.shape, shape);
    const { nodes } = parseGlb(shipped.bytes).document as {
      nodes: { mesh?: number; extensions?: { OMI_physics_body?: unknown } }[];
    };
    const colliders = nodes.filter((n) => n.extensions?.OMI_physics_body);
    assert.equal(colliders.length, 1);
    assert.equal(colliders[0]!.mesh, undefined);
  }
  assert.equal(addGlbCollision(ramp(), "none", true).collision, undefined);
});
