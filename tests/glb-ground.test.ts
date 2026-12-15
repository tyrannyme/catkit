import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectGlbComplexity } from "../src/shared/glb-complexity.ts";
import { groundGlb } from "../src/shared/glb-ground.ts";
import { glb } from "./glb-builder.ts";

/** One triangle with vertices at `points`, under one mesh node. */
function triangle(points: number[][]): Uint8Array {
  const positions = new Float32Array(points.flat());
  const min = [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis]!)));
  const max = [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis]!)));
  return glb(
    {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, translation: [0, 0, 0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min, max }],
      bufferViews: [{ buffer: 0, byteLength: positions.byteLength }],
      buffers: [{ byteLength: positions.byteLength }],
    },
    new Uint8Array(positions.buffer),
  );
}

test("a model Tripo centred on the origin comes back resting on the ground, centred", () => {
  const { bytes, offset } = groundGlb(
    triangle([
      [1, -0.5, -2],
      [3, 0.5, -2],
      [1, 0.5, 0],
    ]),
  );
  assert.deepEqual(offset, [-2, 0.5, 1]);
  const { bounds } = inspectGlbComplexity(bytes);
  assert.deepEqual(bounds, { min: [-1, 0, -1], max: [1, 1, 1] });
});

test("an already grounded model is returned unchanged", () => {
  const before = triangle([
    [-1, 0, -1],
    [1, 1, -1],
    [-1, 1, 1],
  ]);
  const { bytes, offset } = groundGlb(before);
  assert.equal(bytes, before);
  assert.deepEqual(offset, [0, 0, 0]);
});
