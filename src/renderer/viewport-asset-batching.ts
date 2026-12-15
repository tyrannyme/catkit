import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

type Candidate = { mesh: THREE.Mesh; geometry: THREE.BufferGeometry };

function layout(geometry: THREE.BufferGeometry): string | null {
  if (
    geometry.groups.length ||
    Object.values(geometry.morphAttributes).some((items) => items?.length)
  )
    return null;
  if (geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return null;
  if (!geometry.getAttribute("position")) return null;
  const attributes: string[] = [];
  for (const name of Object.keys(geometry.attributes).sort()) {
    const attribute = geometry.getAttribute(name);
    if (!(attribute instanceof THREE.BufferAttribute)) return null;
    attributes.push(
      `${name}:${attribute.itemSize}:${attribute.normalized}:${attribute.array.constructor.name}`,
    );
  }
  return `${geometry.index ? "indexed" : "plain"}|${attributes.join("|")}`;
}

/** Bake compatible opaque meshes into a single draw primitive per material and vertex layout. */
export function batchStaticAsset(root: THREE.Group): { before: number; after: number } {
  root.updateWorldMatrix(true, true);
  const rootInverse = root.matrixWorld.clone().invert();
  const materials = new Map<THREE.Material, Map<string, Candidate[]>>();
  let before = 0;
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    if (object.visible)
      before += Array.isArray(object.material) ? Math.max(1, object.geometry.groups.length) : 1;
    if (
      object instanceof THREE.SkinnedMesh ||
      object instanceof THREE.InstancedMesh ||
      object.morphTargetInfluences?.length ||
      Array.isArray(object.material) ||
      object.material.transparent ||
      (object.material instanceof THREE.MeshPhysicalMaterial && object.material.transmission > 0) ||
      object.material.blending !== THREE.NormalBlending ||
      !object.material.depthWrite ||
      object.renderOrder !== 0 ||
      !object.visible ||
      !object.parent ||
      object.children.length > 0 ||
      object.layers.mask !== root.layers.mask ||
      (object.geometry.index && object.geometry.index.count % 3 !== 0) ||
      (!object.geometry.index && object.geometry.getAttribute("position")?.count % 3 !== 0)
    )
      return;
    for (
      let parent: THREE.Object3D | null = object.parent;
      parent && parent !== root;
      parent = parent.parent
    )
      if (!parent.visible || parent instanceof THREE.Mesh) return;
    const transform = rootInverse.clone().multiply(object.matrixWorld);
    if (transform.determinant() <= 0) return;
    const signature = layout(object.geometry);
    if (!signature) return;
    const key = `${signature}|cast:${object.castShadow}|receive:${object.receiveShadow}`;
    let byLayout = materials.get(object.material);
    if (!byLayout) materials.set(object.material, (byLayout = new Map()));
    let bucket = byLayout.get(key);
    if (!bucket) byLayout.set(key, (bucket = []));
    const geometry = object.geometry.clone();
    geometry.applyMatrix4(transform);
    bucket.push({ mesh: object, geometry });
  });

  const proxyByGeometry = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  for (const [material, byLayout] of materials) {
    for (const bucket of byLayout.values()) {
      if (bucket.length < 2) {
        bucket[0]?.geometry.dispose();
        continue;
      }
      let merged: THREE.BufferGeometry | null = null;
      try {
        merged = mergeGeometries(bucket.map(({ geometry }) => geometry));
      } catch {
        // An unusual attribute combination should leave the original meshes untouched.
      } finally {
        for (const { geometry } of bucket) geometry.dispose();
      }
      if (!merged) continue;
      const combined = new THREE.Mesh(merged, material);
      combined.name = "Batched static meshes";
      combined.castShadow = bucket[0]!.mesh.castShadow;
      combined.receiveShadow = bucket[0]!.mesh.receiveShadow;
      root.add(combined);
      for (const { mesh } of bucket) {
        // Keep only the authored local bounds in the hierarchy for framing and grounding.
        const original = mesh.geometry;
        let proxy = proxyByGeometry.get(original);
        if (!proxy) {
          if (!original.boundingBox) original.computeBoundingBox();
          proxy = new THREE.BufferGeometry();
          proxy.boundingBox = original.boundingBox!.clone();
          proxyByGeometry.set(original, proxy);
        }
        mesh.geometry = proxy;
        mesh.visible = false;
        mesh.layers.set(31); // Raycaster ignores visibility; the combined mesh handles picking.
      }
    }
  }
  const retained = new Set<THREE.BufferGeometry>();
  root.traverse((object) => {
    if (object instanceof THREE.Mesh) retained.add(object.geometry);
  });
  for (const original of proxyByGeometry.keys()) if (!retained.has(original)) original.dispose();
  let after = 0;
  root.traverse((object) => {
    if (object instanceof THREE.Mesh && object.visible)
      after += Array.isArray(object.material) ? Math.max(1, object.geometry.groups.length) : 1;
  });
  return { before, after };
}
