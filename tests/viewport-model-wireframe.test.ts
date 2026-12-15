import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { batchStaticAsset } from "../src/renderer/viewport-asset-batching.ts";
import { createModelWireframeOverlay } from "../src/renderer/viewport-model-wireframe.ts";

test("wireframe uses visible batched triangles while preserving the shaded model", () => {
  const root = new THREE.Group();
  const geometry = new THREE.BoxGeometry();
  geometry.clearGroups();
  const material = new THREE.MeshStandardMaterial({ color: "#70a36a" });
  const meshes = [0, 2].map((x) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.x = x;
    root.add(mesh);
    return mesh;
  });
  assert.deepEqual(batchStaticAsset(root), { before: 2, after: 1 });
  const combined = root.children.find(
    (item): item is THREE.Mesh => item instanceof THREE.Mesh && item.visible,
  )!;
  assert.ok(
    meshes.every((mesh) => !mesh.visible),
    "bounds proxies are hidden by batching",
  );

  const originalMaterial = combined.material;
  const overlay = createModelWireframeOverlay(root);
  assert.equal(overlay.overlays.length, 1);
  const wire = overlay.overlays[0]!;
  assert.equal(wire.geometry, combined.geometry, "wireframe follows merged triangle topology");
  assert.equal(wire.material instanceof THREE.MeshBasicMaterial, true);
  assert.equal((wire.material as THREE.MeshBasicMaterial).wireframe, true);
  assert.equal(wire.castShadow, false);
  assert.equal(wire.receiveShadow, false);
  assert.equal(combined.material, originalMaterial);
  assert.equal(combined.visible, true);

  let wireMaterialDisposals = 0;
  let modelMaterialDisposals = 0;
  let geometryDisposals = 0;
  (wire.material as THREE.Material).addEventListener("dispose", () => wireMaterialDisposals++);
  (combined.material as THREE.Material).addEventListener("dispose", () => modelMaterialDisposals++);
  combined.geometry.addEventListener("dispose", () => geometryDisposals++);
  overlay.dispose();
  assert.equal(wire.parent, null);
  assert.equal(wireMaterialDisposals, 1);
  assert.equal(modelMaterialDisposals, 0);
  assert.equal(geometryDisposals, 0);
  combined.geometry.dispose();
  material.dispose();
  geometry.dispose();
});
