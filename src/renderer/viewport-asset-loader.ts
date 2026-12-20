import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { kitTemplate } from "./kit-template.ts";
import { documentSpots, type Spot } from "../shared/glb-spots.ts";
import { registerInstanceMaterial } from "./viewport-asset-instancing.ts";
import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { createGLTFLoader } from "./gltf-loader.ts";
import { batchStaticAsset } from "./viewport-asset-batching.ts";
import { clearInstanceColors } from "./instance-colors.ts";
import {
  buildLevels,
  disposeLevels,
  meshoptReady,
  optimizeVertexOrder,
} from "./viewport-mesh-optimizer.ts";

/** FNV-1a over every byte: a cheap fingerprint of an encoded image. */
function hashBytes(bytes: Uint8Array): number {
  let value = 2166136261;
  for (let index = 0; index < bytes.length; index++)
    value = Math.imul(value ^ bytes[index]!, 16777619) >>> 0;
  return value;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

function materialTextures(material: THREE.Material): Array<[string, THREE.Texture]> {
  return Object.entries(material).filter(
    (entry): entry is [string, THREE.Texture] => entry[1] instanceof THREE.Texture,
  );
}

/**
 * Identical images share one texture across models. A pack's models usually carry
 * the same palette atlas, each in its own GLB; shared, it is uploaded and kept once,
 * and the path tracer packs one atlas page instead of one per model.
 */
export function createTextureShare() {
  type Entry = { texture: THREE.Texture; users: number; bytes: Uint8Array };
  // A hash can collide, so each key holds every image seen under it, told apart by bytes.
  const shared = new Map<string, Entry[]>();
  const entries = new WeakMap<THREE.Texture, Entry>();
  const keys = new WeakMap<THREE.Texture, string>();
  return {
    /** Swap each texture of a freshly parsed asset for the shared copy of its image. */
    async adopt(gltf: GLTF): Promise<void> {
      const { parser } = gltf;
      if (!parser) return;
      const json = parser.json as {
        textures?: Array<{ source?: number }>;
        images?: Array<{ bufferView?: number }>;
      };
      // GLTFLoader clones a texture read through another UV set and only associates the
      // original, but the clone keeps the original's source. With KHR_texture_transform it
      // also associates the clone, with undefined.
      const sourceIndex = new Map<THREE.Texture["source"], number>();
      for (const [object, association] of parser.associations)
        if (object instanceof THREE.Texture) {
          const index = (association as { textures?: number } | undefined)?.textures;
          if (index !== undefined) sourceIndex.set(object.source, index);
        }
      const replacements = new Map<THREE.Texture, THREE.Texture>();
      const adopted = new Set<Entry>();
      const materials = new Set<THREE.Material>();
      gltf.scene.traverse((object) => {
        if (object instanceof THREE.Mesh)
          for (const material of [object.material].flat()) materials.add(material);
      });
      for (const material of materials)
        for (const [, texture] of materialTextures(material)) {
          if (replacements.has(texture) || keys.has(texture)) continue;
          const index = sourceIndex.get(texture.source);
          const bufferView = json.images?.[json.textures?.[index ?? -1]?.source ?? -1]?.bufferView;
          if (bufferView === undefined) continue;
          const bytes = new Uint8Array(
            (await parser.getDependency("bufferView", bufferView)) as ArrayBuffer,
          );
          const key = [
            hashBytes(bytes),
            bytes.length,
            texture.channel,
            texture.colorSpace,
            texture.flipY,
            texture.wrapS,
            texture.wrapT,
            texture.magFilter,
            texture.minFilter,
            texture.anisotropy,
            ...texture.offset.toArray(),
            ...texture.repeat.toArray(),
            texture.rotation,
          ].join();
          const candidates = shared.get(key) ?? [];
          let entry = candidates.find((candidate) => sameBytes(candidate.bytes, bytes));
          if (!entry) {
            entry = { texture, users: 0, bytes };
            candidates.push(entry);
            shared.set(key, candidates);
            keys.set(texture, key);
            entries.set(texture, entry);
          }
          // Disposal releases each distinct texture once per asset, even when
          // several GLB images or material slots mapped to the same entry.
          if (!adopted.has(entry)) {
            adopted.add(entry);
            entry.users++;
          }
          replacements.set(texture, entry.texture);
        }
      for (const material of materials)
        for (const [name, texture] of materialTextures(material)) {
          const replacement = replacements.get(texture);
          if (replacement && replacement !== texture) {
            (material as unknown as Record<string, THREE.Texture>)[name] = replacement;
            texture.dispose();
          }
        }
    },
    /** Let go of one asset's use of a texture; true while other assets still use it. */
    release(texture: THREE.Texture): boolean {
      const key = keys.get(texture);
      const entry = entries.get(texture);
      if (key === undefined || !entry) return false;
      if (--entry.users > 0) return true;
      const rest = (shared.get(key) ?? []).filter((candidate) => candidate !== entry);
      if (rest.length) shared.set(key, rest);
      else shared.delete(key);
      entries.delete(texture);
      return false;
    },
    size: () => [...shared.values()].reduce((count, list) => count + list.length, 0),
  };
}

export function disposeAssetRoot(
  root: THREE.Object3D,
  release: (texture: THREE.Texture) => boolean = () => false,
): void {
  const textures = new Set<THREE.Texture>();
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material])
      materials.add(material);
  });
  for (const geometry of geometries) {
    disposeLevels(geometry);
    geometry.dispose();
  }
  for (const material of materials) {
    for (const value of Object.values(material))
      if (value instanceof THREE.Texture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) if (!release(texture)) texture.dispose();
}

function canCloneStatic(root: THREE.Object3D, animations: THREE.AnimationClip[]): boolean {
  if (animations.length) return false;
  let safe = true;
  root.traverse((object) => {
    if (
      object instanceof THREE.SkinnedMesh ||
      object instanceof THREE.InstancedMesh ||
      (object instanceof THREE.Mesh && object.morphTargetInfluences?.length)
    )
      safe = false;
  });
  return safe;
}

function cloneStatic(root: THREE.Group): THREE.Group {
  const clone = cloneSkinned(root) as THREE.Group;
  const materials = new Map<THREE.Material, THREE.Material>();
  clone.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const own = (material: THREE.Material) => {
      let copy = materials.get(material);
      if (!copy) {
        copy = material.clone();
        registerInstanceMaterial(copy, material);
        materials.set(material, copy);
      }
      return copy;
    };
    object.material = Array.isArray(object.material)
      ? object.material.map(own)
      : own(object.material);
  });
  return clone;
}

let warned = false;
const warnOnce = (message: string, cause: unknown) => {
  if (!warned) console.warn(message, cause);
  warned = true;
};

/** Cache-friendly vertex order for every drawn mesh, and coarser levels for heavy ones. */
function prepareGeometry(root: THREE.Object3D) {
  const done = new Set<THREE.BufferGeometry>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || !object.visible || done.has(object.geometry)) return;
    done.add(object.geometry);
    optimizeVertexOrder(object.geometry);
    const material = Array.isArray(object.material) ? undefined : object.material;
    const channel = (material as THREE.MeshStandardMaterial | undefined)?.map?.channel ?? 0;
    buildLevels(object.geometry, channel ? `uv${channel}` : "uv");
  });
}

/**
 * Without it, a texture with more pixels one way than the other on its surface, such as a long
 * strip of lettering on a board, or any surface seen at a slant, is drawn from a copy small
 * enough for both directions, and blurs.
 */
const textureAnisotropy = 8;

/** Unshown, unselected templates kept for a quick return, e.g. to a model's previous version. */
const idleKept = 16;

/** A viewport-scoped cache. Templates own geometry and textures; copies own their materials.
 * `prepare` runs once per template, e.g. to compile its shaders before the first copy is shown. */
export function createViewportAssetLoader(
  read: (packId: string, path: string) => Promise<Uint8Array>,
  parse: (bytes: ArrayBuffer) => Promise<GLTF> = (bytes) =>
    createGLTFLoader().parseAsync(bytes, ""),
  prepare: (template: THREE.Group) => Promise<unknown> = async () => {},
) {
  const templates = new Map<string, Promise<THREE.Group | null>>();
  const copies = new WeakMap<THREE.Object3D, string>();
  // Live copies per template, so a viewport that moves to another pack frees the
  // previous pack's templates once nothing shows them.
  const users = new Map<string, number>();
  let currentPack: string | null = null;
  const retired = (key: string) => currentPack !== null && !key.startsWith(`${currentPack}:`);
  // Templates of the current pack that nothing shows and no model selects, such as a
  // model's earlier versions, oldest first. The last few stay, so flicking between
  // versions is quick; the rest are freed.
  const idle = new Map<string, true>();
  let selected = new Set<string>();
  const rest = (key: string) => {
    idle.delete(key);
    if (users.get(key) || selected.has(key) || !templates.has(key)) return;
    idle.set(key, true);
    for (const oldest of idle.keys()) {
      if (idle.size <= idleKept) break;
      forget(oldest);
    }
  };
  const forget = (key: string) => {
    const pending = templates.get(key);
    idle.delete(key);
    if (!pending) return;
    templates.delete(key);
    users.delete(key);
    void pending.then(
      (root) => {
        if (root) disposeTemplate(root);
      },
      () => {},
    );
  };
  const textures = createTextureShare();
  const disposeTemplate = (root: THREE.Object3D) => disposeAssetRoot(root, textures.release);
  let destroyed = false;

  // Keep an unbatched template for kit copies. Batching across siblings loses their pivots.
  const kits = new WeakMap<THREE.Group, ReturnType<typeof kitTemplate>>();
  const mounts = new WeakMap<THREE.Group, Spot[]>();
  async function parseAsset(packId: string, path: string): Promise<GLTF> {
    const bytes = await read(packId, path);
    const gltf = await parse(bytes.slice().buffer);
    if (gltf.parser?.json) mounts.set(gltf.scene, documentSpots(gltf.parser.json).spots);
    gltf.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      for (const material of [object.material].flat())
        for (const [, texture] of materialTextures(material))
          texture.anisotropy = textureAnisotropy;
    });
    return gltf;
  }

  const loader = {
    spots: (root: THREE.Group) => mounts.get(root) ?? [],
    async load(packId: string, path: string, part?: string): Promise<THREE.Group> {
      if (destroyed) throw new Error("The viewport has been disposed.");
      const key = `${packId}:${path}${part ? "\0kit" : ""}`;
      let pending = templates.get(key);
      if (!pending) {
        pending = parseAsset(packId, path).then(async (gltf) => {
          if (!canCloneStatic(gltf.scene, gltf.animations)) {
            disposeAssetRoot(gltf.scene);
            return null;
          }
          await textures.adopt(gltf);
          if (!part) batchStaticAsset(gltf.scene);
          // Mesh optimization is an optimization too; the asset draws without it.
          await meshoptReady.then(
            () => prepareGeometry(gltf.scene),
            (cause: unknown) => warnOnce("[catkit] meshoptimizer is unavailable:", cause),
          );
          // Parts never move within a static asset; only the placed root does. Freezing their
          // local matrices saves recomposing thousands of nodes in every render pass.
          for (const child of gltf.scene.children)
            child.traverse((object) => {
              object.updateMatrix();
              object.matrixAutoUpdate = false;
            });
          if (part) kits.set(gltf.scene, kitTemplate(gltf));
          // Preparation is an optimization; rendering still works without it.
          if (!destroyed) await prepare(gltf.scene).catch(() => {});
          if (destroyed) {
            disposeTemplate(gltf.scene);
            return null;
          }
          return gltf.scene;
        });
        templates.set(key, pending);
        void pending.catch(() => {
          if (templates.get(key) === pending) templates.delete(key);
        });
      }
      const template = await pending;
      if (destroyed) throw new Error("The viewport has been disposed.");
      // Freed while it loaded, after the viewport moved to another pack: load it again.
      if (template && templates.get(key) !== pending) return loader.load(packId, path, part);
      if (!template) {
        if (part) throw new Error("Place animated or instanced models whole.");
        const gltf = await parseAsset(packId, path);
        if (destroyed) {
          disposeAssetRoot(gltf.scene);
          throw new Error("The viewport has been disposed.");
        }
        gltf.scene.animations = gltf.animations;
        return gltf.scene;
      }
      const piece = part ? kits.get(template)!(part) : undefined;
      const clone = cloneStatic(piece?.group ?? template);
      mounts.set(clone, piece?.spots ?? mounts.get(template) ?? []);
      copies.set(clone, key);
      users.set(key, (users.get(key) ?? 0) + 1);
      idle.delete(key);
      return clone;
    },
    dispose(root: THREE.Object3D): void {
      // Restores loaded textures and releases the copy's recoloured ones.
      clearInstanceColors(root);
      let ownedCopy: THREE.Object3D | null = null;
      root.traverse((object) => {
        if (copies.has(object)) ownedCopy = object;
      });
      if (!ownedCopy) {
        disposeAssetRoot(root);
        return;
      }
      const key = copies.get(ownedCopy)!;
      copies.delete(ownedCopy);
      const left = (users.get(key) ?? 1) - 1;
      if (left > 0) users.set(key, left);
      else users.delete(key);
      const materials = new Set<THREE.Material>();
      root.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        for (const material of Array.isArray(object.material) ? object.material : [object.material])
          materials.add(material);
      });
      for (const material of materials) material.dispose();
      if (left <= 0) {
        if (retired(key)) forget(key);
        else rest(key);
      }
    },
    /**
     * The viewport now shows this pack, whose models select these paths. Other packs'
     * templates are freed once nothing shows them; a viewport that lives across packs
     * would keep them all. Of this pack's, only the selected ones and a few recent
     * others stay cached while nothing shows them.
     */
    retainPack(packId: string, selectedPaths: Iterable<string>): void {
      currentPack = packId;
      selected = new Set([...selectedPaths].map((path) => `${packId}:${path}`));
      for (const key of templates.keys()) {
        if (users.get(key)) continue;
        if (retired(key)) forget(key);
        else if (selected.has(key)) idle.delete(key);
        else if (!idle.has(key)) rest(key);
      }
    },
    destroy(): void {
      destroyed = true;
      for (const pending of templates.values())
        void pending.then(
          (root) => {
            if (root) disposeTemplate(root);
          },
          () => {},
        );
      templates.clear();
    },
  };
  return loader;
}
