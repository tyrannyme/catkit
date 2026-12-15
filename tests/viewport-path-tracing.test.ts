import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three/webgpu";
import { posedGeometry, separateSharedIndices } from "../src/renderer/viewport-path-tracing.ts";

test("parts that share a glTF index each get their own before the tracer sorts it", () => {
  const shared = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3]), 1);
  const first = new THREE.BufferGeometry().setIndex(shared);
  const second = new THREE.BufferGeometry().setIndex(shared);
  const owners = new WeakMap<THREE.BufferAttribute, THREE.BufferGeometry>();

  // The same geometry drawn twice keeps its index; only another geometry needs a copy.
  separateSharedIndices([first, first, second], owners);
  assert.equal(first.index, shared);
  assert.notEqual(second.index, shared);
  assert.deepEqual([...second.index!.array], [...shared.array]);

  // Later builds leave the separated indices alone.
  const separated = second.index;
  separateSharedIndices([first, second], owners);
  assert.equal(first.index, shared);
  assert.equal(second.index, separated);
});

test("the tracer sees a posed expression baked into a copy of the geometry", () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0]), 3),
  );
  geometry.setAttribute(
    "normal",
    new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 3),
  );
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [
    new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0]), 3),
    new THREE.BufferAttribute(new Float32Array([1, 0, 0, 1, 0, 0]), 3),
  ];
  const mesh = new THREE.Mesh(geometry);
  const cache = new WeakMap<
    THREE.BufferGeometry,
    { weights: string; geometry: THREE.BufferGeometry }
  >();

  mesh.morphTargetInfluences = [0, 0];
  assert.equal(posedGeometry(mesh, cache), geometry, "at rest it is traced as it is");

  mesh.morphTargetInfluences = [0.5, 1];
  const baked = posedGeometry(mesh, cache);
  assert.notEqual(baked, geometry);
  assert.deepEqual([...baked.getAttribute("position").array], [1, 0.5, 0, 2, 0.5, 0]);
  assert.deepEqual(Object.keys(baked.morphAttributes), []);
  assert.deepEqual(
    [...geometry.getAttribute("position").array],
    [0, 0, 0, 1, 0, 0],
    "the source keeps its rest shape",
  );
  assert.equal(posedGeometry(mesh, cache), baked, "unchanged weights reuse the copy");

  mesh.morphTargetInfluences = [1, 0];
  const next = posedGeometry(mesh, cache);
  assert.notEqual(next, baked);
  assert.deepEqual([...next.getAttribute("position").array], [0, 1, 0, 1, 1, 0]);

  // Absolute targets, as some exporters write: the target position, not an offset.
  geometry.morphTargetsRelative = false;
  geometry.morphAttributes.position = [
    new THREE.BufferAttribute(new Float32Array([0, 2, 0, 1, 2, 0]), 3),
  ];
  mesh.morphTargetInfluences = [0.5];
  assert.deepEqual(
    [...posedGeometry(mesh, cache).getAttribute("position").array],
    [0, 1, 0, 1, 1, 0],
  );
});
