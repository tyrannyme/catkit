import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createAppearanceRoot } from "../src/renderer/viewport-appearance.ts";
import { createModelRigOverlay, hasRig } from "../src/renderer/viewport-model-rig.ts";

function rigged() {
  const content = new THREE.Group();
  const hips = new THREE.Bone();
  const spine = new THREE.Bone();
  spine.position.set(0, 1, 0);
  const head = new THREE.Bone();
  head.position.set(0, 0.5, 0);
  hips.add(spine);
  spine.add(head);
  content.add(hips);
  return { content, spine, head };
}

test("only models with a bone chain have a rig to show", () => {
  assert.equal(hasRig(rigged().content), true);
  const props = new THREE.Group();
  props.add(new THREE.Mesh(new THREE.BoxGeometry()));
  assert.equal(hasRig(props), false);
  const lone = new THREE.Group();
  lone.add(new THREE.Bone());
  assert.equal(hasRig(lone), false);
});

test("each bone runs from its parent's joint to its own, and ghosts' bones are left out", () => {
  const world = new THREE.Scene();
  const { content, spine, head } = rigged();
  const { root, offset } = createAppearanceRoot(content);
  root.position.set(3, 0, -2);
  root.scale.setScalar(2);
  world.add(root);
  // A ghost copy of the pose sits beside the model, as the clip player adds them.
  const ghost = rigged().content;
  ghost.userData.ghost = true;
  offset.add(ghost);
  spine.rotation.z = Math.PI / 2;

  const overlay = createModelRigOverlay(content, world);
  world.updateMatrixWorld(true);
  const rig = world.getObjectByName("Model rig")!;
  const fill = rig.children[0] as THREE.InstancedMesh;
  // Hips to spine and spine to head.
  assert.equal(fill.count, 2);
  const bone = new THREE.Matrix4();
  fill.getMatrixAt(1, bone);
  const from = new THREE.Vector3(0, 0, 0).applyMatrix4(bone);
  const to = new THREE.Vector3(0, 1, 0).applyMatrix4(bone);
  const close = (a: THREE.Vector3, b: THREE.Vector3) =>
    assert.ok(a.distanceTo(b) < 1e-9, `${a.toArray()} vs ${b.toArray()}`);
  close(from, spine.getWorldPosition(new THREE.Vector3()));
  close(to, head.getWorldPosition(new THREE.Vector3()));

  overlay.dispose();
  assert.equal(world.getObjectByName("Model rig"), undefined);
});
