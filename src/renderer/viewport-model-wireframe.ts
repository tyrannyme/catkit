import * as THREE from "three";
import type { createViewportAssetInstancing } from "./viewport-asset-instancing.ts";

/** Draw every rendered triangle edge over the shaded model, including merged static meshes. */
export function createModelWireframeOverlay(
  root: THREE.Object3D,
  instancing?: Pick<ReturnType<typeof createViewportAssetInstancing>, "withSources">,
) {
  return instancing ? instancing.withSources(() => buildOverlay(root)) : buildOverlay(root);
}

function buildOverlay(root: THREE.Object3D) {
  const material = new THREE.MeshBasicMaterial({
    color: 0x194b70,
    wireframe: true,
    transparent: true,
    opacity: 0.8,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  let maskedMaterial: THREE.MeshBasicMaterial | null = null;
  const sources: THREE.Mesh[] = [];
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || !object.visible || !object.parent) return;
    if (!object.geometry.getAttribute("position")) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    if (materials.every((item) => !item.visible || item.opacity === 0)) return;
    // Ghost copies of the pose around the current frame are not the model.
    for (let parent: THREE.Object3D | null = object.parent; parent; parent = parent.parent)
      if (!parent.visible || parent.userData.ghost) return;
    sources.push(object);
  });
  const overlays = sources.map((mesh) => {
    const overlay = mesh.clone(false);
    overlay.name = "Model wireframe";
    overlay.material = Array.isArray(mesh.material)
      ? mesh.material.map((source) => {
          if (source.visible && source.opacity > 0) return material;
          maskedMaterial ??= new THREE.MeshBasicMaterial({ visible: false });
          return maskedMaterial;
        })
      : material;
    overlay.castShadow = false;
    overlay.receiveShadow = false;
    overlay.renderOrder = Math.max(1, mesh.renderOrder + 1);
    overlay.userData = {};
    mesh.parent!.add(overlay);
    return overlay;
  });
  return {
    overlays,
    dispose() {
      for (const overlay of overlays) overlay.removeFromParent();
      material.dispose();
      maskedMaterial?.dispose();
    },
  };
}
