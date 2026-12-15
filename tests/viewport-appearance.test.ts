import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  appearanceScale,
  createAppearanceRoot,
  setAppearanceGroundContact,
  setAppearanceScaleAtGround,
} from "../src/renderer/viewport-appearance.ts";

function bounds(root: THREE.Object3D) {
  return new THREE.Box3().setFromObject(root);
}

test("appearance keeps the authored transform and geometry at full size", () => {
  const content = new THREE.Group();
  const material = new THREE.MeshStandardMaterial();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 3, 1), material);
  mesh.position.set(1, 2, -0.5);
  content.add(mesh);
  const original = bounds(content).clone();
  const { root, appearance, offset } = createAppearanceRoot(content);
  const authoredPosition = new THREE.Vector3(3, 1.5, -2);
  root.position.copy(authoredPosition);
  root.rotation.set(0.2, 0.6, 0.1);
  root.scale.setScalar(1.8);
  setAppearanceGroundContact(root, appearance, offset);
  const full = bounds(root).clone();
  const expected = original.applyMatrix4(root.matrixWorld);
  assert.ok(full.min.distanceTo(expected.min) < 1e-9);
  assert.ok(full.max.distanceTo(expected.max) < 1e-9);
  appearance.scale.set(...appearanceScale(0.4));
  assert.ok(root.position.equals(authoredPosition));
  assert.deepEqual(root.scale.toArray(), [1.8, 1.8, 1.8]);
  appearance.scale.set(...appearanceScale(1));
  assert.ok(bounds(root).min.distanceTo(full.min) < 1e-9);
  assert.ok(bounds(root).max.distanceTo(full.max) < 1e-9);
  assert.equal(material.opacity, 1);
  assert.equal(material.transparent, false);
  assert.equal(material.depthWrite, true);
});

test("growth, stretch, and squash keep the lowest point on the ground", () => {
  const content = new THREE.Group();
  content.add(new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), new THREE.MeshStandardMaterial()));
  const { root, appearance, offset } = createAppearanceRoot(content);
  root.position.set(2, 3, 4);
  root.rotation.set(0.15, 0.3, 0.1);
  root.scale.setScalar(1.4);
  const ground = setAppearanceGroundContact(root, appearance, offset);
  for (const progress of [0, 0.2, 0.62, 0.82, 1]) {
    setAppearanceScaleAtGround(root, appearance, offset, ground, progress);
    assert.ok(Math.abs(bounds(root).min.y - ground) < 1e-9, `ground moved at ${progress}`);
  }
  assert.ok(appearanceScale(0)[1] < appearanceScale(0.62)[1]);
  assert.ok(appearanceScale(0.62)[1] > 1);
  assert.ok(appearanceScale(0.82)[1] < 1);
  assert.deepEqual(appearanceScale(1), [1, 1, 1]);
});
