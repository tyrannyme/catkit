import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createViewportPlacement } from "../src/renderer/viewport-placement.ts";

function model() {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), new THREE.MeshStandardMaterial()));
  return root;
}

test("ghost rests on the surface and drop retains that position after dragend cleanup", async () => {
  const world = new THREE.Scene();
  const root = model();
  let disposed = 0;
  const preview = createViewportPlacement(
    world,
    async () => root,
    () => {
      disposed++;
    },
    (error) => {
      throw error;
    },
  );
  await preview.start("model");
  preview.move([3, 5, 7]);
  assert.deepEqual(root.position.toArray(), [3, 7, 7]);
  assert.equal(
    (root.children[0] as THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>).material
      .opacity,
    0.45,
  );
  const drop = preview.position();
  preview.clear();
  assert.deepEqual(await drop, [3, 7, 7]);
  assert.equal(world.children.length, 0);
  assert.equal(disposed, 1);
});

test("a drop while loading waits for the model bounds even after the drag ends", async () => {
  const world = new THREE.Scene();
  const deferred = Promise.withResolvers<THREE.Group>();
  let disposed = 0;
  const preview = createViewportPlacement(
    world,
    () => deferred.promise,
    () => {
      disposed++;
    },
    (error) => {
      throw error;
    },
  );
  const loading = preview.start("model");
  preview.move([1, 0, 2]);
  const drop = preview.position();
  preview.clear();
  deferred.resolve(model());
  await loading;
  assert.deepEqual(await drop, [1, 2, 2]);
  assert.equal(world.children.length, 0);
  assert.equal(disposed, 1);
});

test("leaving the viewport hides the ghost and makes the drop invalid", async () => {
  const root = model();
  const preview = createViewportPlacement(
    new THREE.Scene(),
    async () => root,
    () => {},
    (error) => {
      throw error;
    },
  );
  await preview.start("model");
  preview.move([0, 0, 0]);
  preview.move(null);
  assert.equal(root.visible, false);
  assert.equal(await preview.position(), null);
});
