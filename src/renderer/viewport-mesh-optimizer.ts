import * as THREE from "three";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";

/** The meshoptimizer wasm modules, compiled once. */
export const meshoptReady = Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);

/** Meshes with fewer triangles than this draw no faster simplified. */
const LOD_MIN_TRIANGLES = 4000;
/** Fractions of the triangles each coarser level keeps. */
const LOD_RATIOS = [0.5, 0.2];
/** A level is drawn once its error covers less than this many pixels. */
const LOD_PIXEL_ERROR = 1;

export type MeshLevel = { geometry: THREE.BufferGeometry; error: number };
const levels = new WeakMap<THREE.BufferGeometry, MeshLevel[]>();

function attributeArray(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) {
  const values = new Float32Array(attribute.count * attribute.itemSize);
  for (let index = 0; index < attribute.count; index++)
    for (let item = 0; item < attribute.itemSize; item++)
      values[index * attribute.itemSize + item] = attribute.getComponent(index, item);
  return values;
}

function staticGeometry(geometry: THREE.BufferGeometry): boolean {
  return (
    !!geometry.index &&
    geometry.index.count % 3 === 0 &&
    !geometry.groups.length &&
    !Object.values(geometry.morphAttributes).some((items) => items?.length) &&
    Object.values(geometry.attributes).every(
      (attribute) => attribute instanceof THREE.BufferAttribute && !attribute.normalized,
    )
  );
}

/**
 * Reorder triangles for the GPU's post-transform vertex cache, then vertices into
 * first-use order so they are fetched in sequence (meshoptimizer's
 * optimizeVertexCache and optimizeVertexFetch). The mesh looks identical.
 */
export function optimizeVertexOrder(geometry: THREE.BufferGeometry): boolean {
  if (!staticGeometry(geometry) || !MeshoptEncoder.supported) return false;
  const indices = Uint32Array.from(geometry.index!.array);
  const [remap, unique] = MeshoptEncoder.reorderMesh(indices, true, false);
  for (const [name, source] of Object.entries(geometry.attributes)) {
    const attribute = source as THREE.BufferAttribute;
    const ArrayType = attribute.array.constructor as new (length: number) => THREE.TypedArray;
    const size = attribute.itemSize;
    const values = new ArrayType(unique * size);
    for (let vertex = 0; vertex < attribute.count; vertex++) {
      const target = remap[vertex]!;
      if (target === 0xffffffff) continue;
      for (let item = 0; item < size; item++)
        values[target * size + item] = attribute.array[vertex * size + item]!;
    }
    const reordered = new THREE.BufferAttribute(values, size, attribute.normalized);
    reordered.gpuType = attribute.gpuType;
    geometry.setAttribute(name, reordered);
  }
  geometry.setIndex(
    new THREE.BufferAttribute(unique <= 0xffff ? Uint16Array.from(indices) : indices, 1),
  );
  return true;
}

/**
 * Coarser versions of a heavy mesh for when it is small on screen. They share its
 * vertices and differ only in their triangles. Faceted low-poly meshes split every
 * vertex along its faces, so the simplifier may collapse across those seams, kept
 * honest by the normals and the UVs the colour texture reads.
 */
export function buildLevels(geometry: THREE.BufferGeometry, uvName = "uv"): MeshLevel[] {
  const known = levels.get(geometry);
  if (known) return known;
  const result: MeshLevel[] = [];
  levels.set(geometry, result);
  if (!staticGeometry(geometry) || !MeshoptSimplifier.supported) return result;
  const index = geometry.index!;
  if (index.count / 3 < LOD_MIN_TRIANGLES) return result;
  const positions = attributeArray(geometry.getAttribute("position"));
  const normal = geometry.getAttribute("normal");
  const uv = geometry.getAttribute(uvName) ?? geometry.getAttribute("uv");
  const stride = (normal ? 3 : 0) + (uv ? 2 : 0);
  const attributes = new Float32Array(Math.max(1, positions.length / 3) * Math.max(stride, 1));
  const normals = normal ? attributeArray(normal) : null;
  const uvs = uv ? attributeArray(uv) : null;
  for (let vertex = 0; vertex < positions.length / 3; vertex++) {
    let offset = vertex * stride;
    if (normals)
      for (let item = 0; item < 3; item++) attributes[offset++] = normals[vertex * 3 + item]!;
    if (uvs) for (let item = 0; item < 2; item++) attributes[offset++] = uvs[vertex * 2 + item]!;
  }
  const weights = [...(normals ? [0.5, 0.5, 0.5] : []), ...(uvs ? [4, 4] : [])];
  const scale = MeshoptSimplifier.getScale(positions, 3);
  const source = Uint32Array.from(index.array);
  let previous = source.length;
  for (const ratio of LOD_RATIOS) {
    const target = Math.floor((source.length * ratio) / 3) * 3;
    const [simplified, error] = stride
      ? MeshoptSimplifier.simplifyWithAttributes(
          source,
          positions,
          3,
          attributes,
          stride,
          weights,
          null,
          target,
          0.05,
          ["Permissive", "Prune"],
        )
      : MeshoptSimplifier.simplify(source, positions, 3, target, 0.05, ["Prune"]);
    // A level that barely saves anything isn't worth a switch.
    if (simplified.length > previous * 0.8) break;
    previous = simplified.length;
    const level = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes))
      level.setAttribute(name, attribute);
    level.setIndex(
      new THREE.BufferAttribute(
        positions.length / 3 <= 0xffff ? Uint16Array.from(simplified) : simplified,
        1,
      ),
    );
    level.boundingBox = geometry.boundingBox;
    level.boundingSphere = geometry.boundingSphere;
    result.push({ geometry: level, error: error * scale });
  }
  return result;
}

/** The levels a mesh's full geometry has, if any. */
export const levelsOf = (geometry: THREE.BufferGeometry) => levels.get(geometry) ?? [];

export function disposeLevels(geometry: THREE.BufferGeometry) {
  for (const level of levels.get(geometry) ?? []) level.geometry.dispose();
  levels.delete(geometry);
}

/**
 * Pick each mesh's level from the size of its simplification error on screen. Meshes
 * keep the full geometry in `full`, the one they were loaded with.
 */
export function createLevelSelector() {
  const meshes = new Map<THREE.Mesh, THREE.BufferGeometry>();
  const center = new THREE.Vector3();
  const eye = new THREE.Vector3();
  return {
    add(root: THREE.Object3D) {
      root.traverse((object) => {
        if (object instanceof THREE.Mesh && !(object instanceof THREE.InstancedMesh))
          if (levelsOf(object.geometry).length) meshes.set(object, object.geometry);
      });
    },
    remove(root: THREE.Object3D) {
      root.traverse((object) => {
        const full = meshes.get(object as THREE.Mesh);
        if (!full) return;
        (object as THREE.Mesh).geometry = full;
        meshes.delete(object as THREE.Mesh);
      });
    },
    /** Returns whether any mesh changed level. `full` draws every mesh at full detail. */
    update(camera: THREE.Camera, viewportHeight: number, full = false): boolean {
      let changed = false;
      const perspective = camera instanceof THREE.PerspectiveCamera;
      const pixelsPerUnit = perspective
        ? viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2))
        : camera instanceof THREE.OrthographicCamera
          ? (viewportHeight * camera.zoom) / (camera.top - camera.bottom)
          : 0;
      for (const [mesh, base] of meshes) {
        let geometry = base;
        if (!full && pixelsPerUnit) {
          const scale = mesh.matrixWorld.getMaxScaleOnAxis();
          if (!base.boundingSphere) base.computeBoundingSphere();
          center.copy(base.boundingSphere!.center).applyMatrix4(mesh.matrixWorld);
          eye.setFromMatrixPosition(camera.matrixWorld);
          const nearest = center.distanceTo(eye) - base.boundingSphere!.radius * scale;
          const distance = perspective ? Math.max(0.001, nearest) : 1;
          for (const level of levelsOf(base))
            if ((level.error * scale * pixelsPerUnit) / distance < LOD_PIXEL_ERROR)
              geometry = level.geometry;
            else break;
        }
        if (mesh.geometry !== geometry) {
          mesh.geometry = geometry;
          changed = true;
        }
      }
      return changed;
    },
    count: () => meshes.size,
  };
}
