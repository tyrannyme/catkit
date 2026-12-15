import * as THREE from "three";

const retiredKept = 256;

// Only the loader's verified static template copies opt in. Animated/imported custom
// meshes stay on their original render path, even if they happen to share geometry.
const materialSources = new WeakMap<THREE.Material, THREE.Material>();
export function registerInstanceMaterial(copy: THREE.Material, source: THREE.Material): void {
  materialSources.set(copy, source);
}

type Candidate = {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  root: THREE.Object3D;
  /** The group key and what it was built from, so it is rebuilt only when one changes. */
  key?: string;
  keyParts?: [THREE.BufferGeometry, THREE.Material, boolean, boolean, number];
};
type Batch = {
  mesh: THREE.InstancedMesh;
  material: THREE.Material;
  matrices: Float64Array;
  capacity: number;
};
// Identity and bookkeeping, not drawing. `_listeners` appears once the renderer has
// compiled a material (RenderObject listens for its dispose), so the template has it
// and an unrendered copy doesn't.
const ignoredMaterialProperties = new Set([
  "id",
  "uuid",
  "name",
  "version",
  "userData",
  "_listeners",
]);

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if ("equals" in a && typeof a.equals === "function") return a.equals(b);
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, index) => sameValue(value, b[index]));
  if (a.constructor === Object && b.constructor === Object) {
    // Counted rather than listed: every copy's `defines` is its own object.
    const left = a as Record<string, unknown>,
      right = b as Record<string, unknown>;
    let count = 0;
    for (const key in left) {
      if (!sameValue(left[key], right[key])) return false;
      count++;
    }
    for (const _key in right) count--;
    return count === 0;
  }
  return false;
}

const same = (a: unknown, b: unknown) => a === b || sameValue(a, b);

/**
 * Every field of three's Material and its Basic, Standard and Physical mesh materials that
 * changes a draw, read by name. A loop of `material[key]` reads over the same fields
 * cost about 3 µs a mesh, most of a frame at 4,000 meshes; named reads cost a tenth.
 * Textures compare by identity; colours, vectors and the like by value.
 */
function sameDrawFields(a: MaterialFields, b: MaterialFields): boolean {
  return (
    a.type === b.type &&
    a.blending === b.blending &&
    a.side === b.side &&
    a.vertexColors === b.vertexColors &&
    a.opacity === b.opacity &&
    a.transparent === b.transparent &&
    a.alphaHash === b.alphaHash &&
    a.blendSrc === b.blendSrc &&
    a.blendDst === b.blendDst &&
    a.blendEquation === b.blendEquation &&
    a.blendSrcAlpha === b.blendSrcAlpha &&
    a.blendDstAlpha === b.blendDstAlpha &&
    a.blendEquationAlpha === b.blendEquationAlpha &&
    same(a.blendColor, b.blendColor) &&
    a.blendAlpha === b.blendAlpha &&
    a.depthFunc === b.depthFunc &&
    a.depthTest === b.depthTest &&
    a.depthWrite === b.depthWrite &&
    a.stencilWriteMask === b.stencilWriteMask &&
    a.stencilFunc === b.stencilFunc &&
    a.stencilRef === b.stencilRef &&
    a.stencilFuncMask === b.stencilFuncMask &&
    a.stencilFail === b.stencilFail &&
    a.stencilZFail === b.stencilZFail &&
    a.stencilZPass === b.stencilZPass &&
    a.stencilWrite === b.stencilWrite &&
    same(a.clippingPlanes, b.clippingPlanes) &&
    a.clipIntersection === b.clipIntersection &&
    a.clipShadows === b.clipShadows &&
    a.shadowSide === b.shadowSide &&
    a.colorWrite === b.colorWrite &&
    a.precision === b.precision &&
    a.polygonOffset === b.polygonOffset &&
    a.polygonOffsetFactor === b.polygonOffsetFactor &&
    a.polygonOffsetUnits === b.polygonOffsetUnits &&
    a.dithering === b.dithering &&
    a.alphaToCoverage === b.alphaToCoverage &&
    a.premultipliedAlpha === b.premultipliedAlpha &&
    a.forceSinglePass === b.forceSinglePass &&
    a.allowOverride === b.allowOverride &&
    a.visible === b.visible &&
    a.toneMapped === b.toneMapped &&
    a._alphaTest === b._alphaTest &&
    same(a.defines, b.defines) &&
    same(a.color, b.color) &&
    a.roughness === b.roughness &&
    a.metalness === b.metalness &&
    a.map === b.map &&
    a.lightMap === b.lightMap &&
    a.lightMapIntensity === b.lightMapIntensity &&
    a.aoMap === b.aoMap &&
    a.aoMapIntensity === b.aoMapIntensity &&
    same(a.emissive, b.emissive) &&
    a.emissiveIntensity === b.emissiveIntensity &&
    a.emissiveMap === b.emissiveMap &&
    a.bumpMap === b.bumpMap &&
    a.bumpScale === b.bumpScale &&
    a.normalMap === b.normalMap &&
    a.normalMapType === b.normalMapType &&
    same(a.normalScale, b.normalScale) &&
    a.displacementMap === b.displacementMap &&
    a.displacementScale === b.displacementScale &&
    a.displacementBias === b.displacementBias &&
    a.roughnessMap === b.roughnessMap &&
    a.metalnessMap === b.metalnessMap &&
    a.specularMap === b.specularMap &&
    a.alphaMap === b.alphaMap &&
    a.envMap === b.envMap &&
    same(a.envMapRotation, b.envMapRotation) &&
    a.envMapIntensity === b.envMapIntensity &&
    a.combine === b.combine &&
    a.reflectivity === b.reflectivity &&
    a.refractionRatio === b.refractionRatio &&
    a.wireframe === b.wireframe &&
    a.wireframeLinewidth === b.wireframeLinewidth &&
    a.wireframeLinecap === b.wireframeLinecap &&
    a.wireframeLinejoin === b.wireframeLinejoin &&
    a.flatShading === b.flatShading &&
    a.fog === b.fog &&
    a.anisotropyRotation === b.anisotropyRotation &&
    a.anisotropyMap === b.anisotropyMap &&
    a.clearcoatMap === b.clearcoatMap &&
    a.clearcoatRoughness === b.clearcoatRoughness &&
    a.clearcoatRoughnessMap === b.clearcoatRoughnessMap &&
    same(a.clearcoatNormalScale, b.clearcoatNormalScale) &&
    a.clearcoatNormalMap === b.clearcoatNormalMap &&
    a.ior === b.ior &&
    a.iridescenceMap === b.iridescenceMap &&
    a.iridescenceIOR === b.iridescenceIOR &&
    same(a.iridescenceThicknessRange, b.iridescenceThicknessRange) &&
    a.iridescenceThicknessMap === b.iridescenceThicknessMap &&
    same(a.sheenColor, b.sheenColor) &&
    a.sheenColorMap === b.sheenColorMap &&
    a.sheenRoughness === b.sheenRoughness &&
    a.sheenRoughnessMap === b.sheenRoughnessMap &&
    a.transmissionMap === b.transmissionMap &&
    a.thickness === b.thickness &&
    a.thicknessMap === b.thicknessMap &&
    a.attenuationDistance === b.attenuationDistance &&
    same(a.attenuationColor, b.attenuationColor) &&
    a.specularIntensity === b.specularIntensity &&
    a.specularIntensityMap === b.specularIntensityMap &&
    same(a.specularColor, b.specularColor) &&
    a.specularColorMap === b.specularColorMap &&
    a._anisotropy === b._anisotropy &&
    a._clearcoat === b._clearcoat &&
    a._dispersion === b._dispersion &&
    a._iridescence === b._iridescence &&
    a._retroreflectivity === b._retroreflectivity &&
    a._sheen === b._sheen &&
    a._transmission === b._transmission
  );
}
type MaterialFields = Record<string, unknown>;
// The fields `sameDrawFields` reads, found by handing it a stand-in equal everywhere.
const comparedFields = new Set<string>();
const probe = new Proxy({}, { get: (_, key) => (comparedFields.add(String(key)), 0) });
sameDrawFields(probe, probe);
// Any field the list above lacks, e.g. one a later three adds, still counts: it is
// listed once per template and compared by key.
const otherFields = new WeakMap<THREE.Material, string[]>();

/** Clones may later be edited independently; only unchanged materials share a draw. */
function sameMaterial(material: THREE.Material, source: THREE.Material): boolean {
  const a = material as unknown as MaterialFields;
  const b = source as unknown as MaterialFields;
  if (!sameDrawFields(a, b)) return false;
  let others = otherFields.get(source);
  if (!others) {
    others = Object.keys(b).filter(
      (key) =>
        // The `is*` flags follow `type`.
        !ignoredMaterialProperties.has(key) && !comparedFields.has(key) && !/^is[A-Z]/.test(key),
    );
    otherFields.set(source, others);
  }
  return others.every((key) => same(a[key], b[key]));
}

function supported(mesh: THREE.Mesh): mesh is THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  const material = mesh.material;
  return (
    // Hiding a batched source also hides its descendants, so only batch leaves.
    mesh.children.length === 0 &&
    !(mesh instanceof THREE.SkinnedMesh || mesh instanceof THREE.InstancedMesh) &&
    !mesh.morphTargetInfluences?.length &&
    !Array.isArray(material) &&
    (material instanceof THREE.MeshStandardMaterial ||
      material instanceof THREE.MeshBasicMaterial) &&
    !material.transparent &&
    material.opacity === 1 &&
    material.depthWrite &&
    material.blending === THREE.NormalBlending &&
    !material.clippingPlanes?.length &&
    !(material instanceof THREE.MeshPhysicalMaterial && material.transmission > 0) &&
    material.onBeforeCompile === THREE.Material.prototype.onBeforeCompile &&
    !mesh.customDepthMaterial &&
    !mesh.customDistanceMaterial &&
    mesh.onBeforeRender === THREE.Object3D.prototype.onBeforeRender &&
    mesh.onAfterRender === THREE.Object3D.prototype.onAfterRender &&
    mesh.renderOrder === 0 &&
    !mesh.geometry.groups.length &&
    !!mesh.geometry.getAttribute("position") &&
    materialSources.has(material)
  );
}

/** Share draw submission across repeated opaque asset primitives while keeping the
 * original hierarchy intact for selection, raycasts, bounds, and transform tools. */
export function createViewportAssetInstancing(world: THREE.Scene) {
  const roots = new Map<THREE.Object3D, Candidate[]>();
  const hidden = new Set<THREE.Mesh>();
  const batches = new Map<string, Batch>();
  const retired = new Map<string, Batch>();
  const worldInverse = new THREE.Matrix4();
  const transform = new THREE.Matrix4();
  let lastStats = { batches: 0, instances: 0, drawsSaved: 0, matrixUploads: 0 };

  const restore = (mesh: THREE.Mesh) => {
    if (hidden.delete(mesh)) mesh.visible = true;
  };
  const disposeBatch = (batch: Batch) => {
    batch.mesh.dispose(); // Frees instance buffers, but never the cache-owned geometry.
    batch.material.dispose();
  };
  /**
   * Out of the scene, but kept: the batch usually comes back at once, since any object
   * leaving empties them all, and so does coming back from the Model view. Compiling its
   * shaders again is what costs. A geometry's id is never reused, so one whose model is
   * gone just waits here until it is pushed out.
   */
  const retire = (key: string, batch: Batch) => {
    world.remove(batch.mesh);
    batches.delete(key);
    retired.delete(key);
    retired.set(key, batch);
    if (retired.size > retiredKept) {
      const [oldest, entry] = retired.entries().next().value!;
      retired.delete(oldest);
      disposeBatch(entry);
    }
  };
  const remove = (root: THREE.Object3D) => {
    for (const candidate of roots.get(root) ?? []) restore(candidate.mesh);
    roots.delete(root);
    // A source may be disposed immediately after removal. Empty the draw batches
    // now; the next sync rebuilds from the remaining live roots before rendering.
    for (const [key, batch] of batches) retire(key, batch);
    for (const mesh of hidden) restore(mesh);
  };
  return {
    /** `matricesCurrent` skips updating the roots' world matrices when the caller just did. */
    sync(nextRoots: Iterable<THREE.Object3D>, matricesCurrent = false) {
      const desired = new Set(nextRoots);
      for (const root of roots.keys()) if (!desired.has(root)) remove(root);
      for (const root of desired) {
        if (!roots.has(root)) {
          const candidates: Candidate[] = [];
          root.traverse((object) => {
            if (object instanceof THREE.Mesh && object.visible && supported(object))
              candidates.push({ mesh: object, root });
          });
          roots.set(root, candidates);
        }
        if (!matricesCurrent) root.updateWorldMatrix(true, true);
      }
      world.updateWorldMatrix(true, false);
      worldInverse.copy(world.matrixWorld).invert();
      const groups = new Map<string, Candidate[]>();
      for (const candidates of roots.values()) {
        for (const candidate of candidates) {
          const { mesh } = candidate;
          const source = materialSources.get(mesh.material);
          let visible = mesh.visible || hidden.has(mesh);
          for (let parent = mesh.parent; visible && parent; parent = parent.parent)
            visible = parent.visible && parent.renderOrder === 0;
          if (
            !visible ||
            !supported(mesh) ||
            !source ||
            !sameMaterial(mesh.material, source) ||
            mesh.matrixWorld.determinant() <= 0
          )
            continue;
          const parts = candidate.keyParts;
          if (
            !parts ||
            parts[0] !== mesh.geometry ||
            parts[1] !== source ||
            parts[2] !== mesh.castShadow ||
            parts[3] !== mesh.receiveShadow ||
            parts[4] !== mesh.layers.mask
          ) {
            candidate.keyParts = [
              mesh.geometry,
              source,
              mesh.castShadow,
              mesh.receiveShadow,
              mesh.layers.mask,
            ];
            candidate.key = `${mesh.geometry.uuid}:${source.uuid}:${mesh.castShadow}:${mesh.receiveShadow}:${mesh.layers.mask}`;
          }
          const key = candidate.key!;
          const group = groups.get(key);
          if (group) group.push(candidate);
          else groups.set(key, [candidate]);
        }
      }
      const active = new Set<THREE.Mesh>();
      const stats = { batches: 0, instances: 0, drawsSaved: 0, matrixUploads: 0 };
      for (const [key, members] of groups) {
        if (members.length < 2) continue;
        const first = members[0]!.mesh;
        let batch = batches.get(key);
        if (batch && batch.capacity < members.length) {
          world.remove(batch.mesh);
          batches.delete(key);
          disposeBatch(batch);
          batch = undefined;
        }
        const waiting = retired.get(key);
        if (!batch && waiting) {
          retired.delete(key);
          if (waiting.capacity >= members.length) {
            batch = waiting;
            batches.set(key, batch);
            world.add(batch.mesh);
          } else disposeBatch(waiting);
        }
        if (!batch) {
          const capacity = 2 ** Math.ceil(Math.log2(members.length));
          const material = first.material.clone();
          const mesh = new THREE.InstancedMesh(first.geometry, material, capacity);
          mesh.name = "Repeated static assets";
          mesh.castShadow = first.castShadow;
          mesh.receiveShadow = first.receiveShadow;
          mesh.layers.mask = first.layers.mask;
          mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          mesh.matrixAutoUpdate = false;
          batch = { mesh, material, capacity, matrices: new Float64Array(capacity * 16).fill(NaN) };
          batches.set(key, batch);
          world.add(mesh);
        }
        let changed = batch.mesh.count !== members.length;
        batch.mesh.count = members.length;
        members.forEach(({ mesh }, index) => {
          active.add(mesh);
          hidden.add(mesh);
          mesh.visible = false;
          transform.multiplyMatrices(worldInverse, mesh.matrixWorld);
          const offset = index * 16;
          let moved = false;
          for (let component = 0; component < 16 && !moved; component++)
            moved = batch!.matrices[offset + component] !== transform.elements[component];
          if (moved) {
            batch!.matrices.set(transform.elements, offset);
            batch!.mesh.setMatrixAt(index, transform);
            batch!.mesh.instanceMatrix.addUpdateRange(offset, 16);
            stats.matrixUploads++;
            changed = true;
          }
        });
        if (changed) {
          batch.mesh.instanceMatrix.needsUpdate = true;
          batch.mesh.computeBoundingSphere();
          batch.mesh.computeBoundingBox();
        }
        stats.batches++;
        stats.instances += members.length;
        stats.drawsSaved += members.length - 1;
      }
      for (const mesh of hidden) if (!active.has(mesh)) restore(mesh);
      for (const [key, batch] of batches)
        if ((groups.get(key)?.length ?? 0) < 2) retire(key, batch);
      lastStats = stats;
      return stats;
    },
    remove,
    batches: () => [...batches.values()].map((batch) => batch.mesh),
    /** Run with the batched meshes shown and their batches hidden. */
    withSources<T>(run: () => T): T {
      const batched = [...hidden].filter((mesh) => !mesh.visible);
      const shown = [...batches.values()].filter((batch) => batch.mesh.visible);
      for (const mesh of batched) mesh.visible = true;
      for (const batch of shown) batch.mesh.visible = false;
      try {
        return run();
      } finally {
        for (const mesh of batched) mesh.visible = false;
        for (const batch of shown) batch.mesh.visible = true;
      }
    },
    stats: () => ({ ...lastStats }),
    dispose() {
      for (const [key, batch] of batches) {
        world.remove(batch.mesh);
        batches.delete(key);
        disposeBatch(batch);
      }
      for (const batch of retired.values()) disposeBatch(batch);
      retired.clear();
      for (const mesh of hidden) restore(mesh);
      roots.clear();
    },
  };
}
