import type { Snap } from "../shared/scene-fit.ts";
import * as THREE from "three";

type Point = [number, number, number];

/** Owns a disposable preview; it never enters the saved scene or picking set. */
export function createViewportPlacement(
  world: THREE.Scene,
  load: (modelId: string) => Promise<THREE.Group>,
  disposeRoot: (root: THREE.Object3D) => void,
  onError: (error: unknown) => void,
) {
  let generation = 0;
  let ghost: THREE.Group | null = null;
  let point: Point | null = null;
  let snap: Snap | undefined;
  let offset = 0;
  let loading: Promise<number> | null = null;
  const update = () => {
    if (!ghost) return;
    ghost.visible = point !== null;
    ghost.rotation.set(...(snap?.rotation ?? ([0, 0, 0] as Point)));
    if (snap) ghost.position.fromArray(snap.position);
    else if (point) ghost.position.set(point[0], point[1] + offset, point[2]);
  };
  const clear = () => {
    generation += 1;
    if (ghost) {
      world.remove(ghost);
      disposeRoot(ghost);
    }
    snap = undefined;
    ghost = null;
    loading = null;
    point = null;
  };
  return {
    async start(modelId: string) {
      clear();
      const token = generation;
      loading = load(modelId).then((root) => {
        const box = new THREE.Box3().setFromObject(root);
        const bottom = box.isEmpty() ? 0 : -box.min.y;
        if (token !== generation) {
          disposeRoot(root);
          return bottom;
        }
        ghost = root;
        offset = bottom;
        root.traverse((child) => {
          if (!(child instanceof THREE.Mesh)) return;
          const materials = Array.isArray(child.material) ? child.material : [child.material];
          for (const material of materials) {
            material.transparent = true;
            material.opacity = 0.45;
            material.depthWrite = false;
          }
          child.castShadow = false;
          child.receiveShadow = false;
        });
        world.add(root);
        update();
        return bottom;
      });
      try {
        await loading;
      } catch (error) {
        if (token === generation) onError(error);
      }
    },
    move(next: Point | null, mount?: Snap) {
      snap = mount;
      point = next;
      update();
    },
    get snap() {
      return snap;
    },
    async position(): Promise<Point | null> {
      if (snap) return snap.position;
      const at = point;
      const pending = loading;
      if (!at || !pending) return null;
      const bottom = await pending;
      return [at[0], at[1] + bottom, at[2]];
    },
    get root() {
      return ghost;
    },
    clear,
  };
}
