import type { Snap } from "../shared/scene-fit.ts";
import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import type { SceneObject } from "@shared/pack.ts";
import { selectionCenter, transformObjects } from "../shared/scene-groups.ts";

export type TransformMode = "translate" | "rotate" | "scale";
export type ObjectTransform = Pick<SceneObject, "position" | "rotation" | "scale">;
export type TransformChange = {
  id: string;
  transform: ObjectTransform & Pick<SceneObject, "attached">;
};

/** Snapped moves go in steps of this many metres. */
export const moveSnap = 0.25;

export function readTransform(root: THREE.Object3D): ObjectTransform {
  return {
    position: root.position.toArray(),
    rotation: [root.rotation.x, root.rotation.y, root.rotation.z],
    scale: root.scale.x,
  };
}

export function applyTransform(root: THREE.Object3D, value: ObjectTransform) {
  root.position.fromArray(value.position);
  root.rotation.set(...value.rotation);
  root.scale.setScalar(value.scale);
}

export function createViewportTransform({
  camera,
  canvas,
  world,
  onStart,
  findSnap,
  onBusy,
  onCommit,
  onError,
}: {
  camera: THREE.Camera;
  canvas: HTMLCanvasElement;
  world: THREE.Scene;
  findSnap?(id: string, object: ObjectTransform): Snap | undefined;
  onStart(ids: string[]): void;
  onBusy(busy: boolean): void;
  onCommit(changes: TransformChange[]): Promise<void>;
  onError(error: unknown): void;
}) {
  const controls = new TransformControls(camera, canvas);
  const helper = controls.getHelper();
  controls.setSize(0.85);
  world.add(helper);
  let disposed = false;
  let saving = false;
  let cancelled = false;
  let consumed = false;
  // Several objects move together through a pivot at their centre, which carries the
  // gizmo; each drag applies the pivot's change since the drag began to every member.
  const pivot = new THREE.Object3D();
  world.add(pivot);
  let members: THREE.Object3D[] = [];
  let pivotStart: ObjectTransform | null = null;
  // The objects a drag moves and where they started.
  let active: { root: THREE.Object3D; id: string; start: ObjectTransform }[] = [];
  // The objects whose drag is being saved.
  let committing: THREE.Object3D[] = [];
  const targets = () =>
    controls.object === pivot ? members : controls.object ? [controls.object] : [];
  let mount: Snap | undefined;
  let snapping = false;
  // TransformControls snaps an object's own position to the grid. The pivot sits at the
  // selection's centre, which is rarely on it, so a selection snaps its move instead.
  const applySnap = () =>
    controls.setTranslationSnap(snapping && controls.object !== pivot ? moveSnap : null);
  const placePivot = (center = selectionCenter(members.map((root) => readTransform(root)))) => {
    pivot.position.fromArray(center);
    pivot.rotation.set(0, 0, 0);
    pivot.scale.setScalar(1);
    pivot.updateMatrixWorld(true);
  };

  const cancel = () => {
    if (!controls.dragging) return false;
    cancelled = true;
    controls.reset();
    controls.pointerUp(null);
    return true;
  };
  controls.addEventListener("mouseDown", () => {
    if (!controls.object) return;
    mount = undefined;
    active = targets().map((root) => ({
      root,
      id: root.userData.instanceId as string,
      start: readTransform(root),
    }));
    pivotStart = controls.object === pivot ? readTransform(pivot) : null;
    onStart(active.map((item) => item.id));
    cancelled = false;
    consumed = true;
    onBusy(true);
  });
  controls.addEventListener("objectChange", () => {
    const root = controls.object;
    if (!root) return;
    if (controls.mode === "translate" && active.length === 1) {
      const first = active[0]!;
      if (mount) root.rotation.set(...first.start.rotation);
      mount = snapping && !cancelled ? findSnap?.(first.id, readTransform(root)) : undefined;
      if (mount) {
        root.position.fromArray(mount.position);
        root.rotation.set(...mount.rotation);
      }
    }
    if (controls.mode === "scale") {
      // The pack format has one scale value. Every handle scales proportionally.
      const axis = controls.axis ?? "X";
      const value = axis.includes("X")
        ? root.scale.x
        : axis.includes("Y")
          ? root.scale.y
          : root.scale.z;
      const before = pivotStart?.scale ?? active[0]?.start.scale ?? 1;
      root.scale.setScalar(Number.isFinite(value) ? Math.max(0.05, value) : before);
    }
    if (root !== pivot || !pivotStart) return;
    const from = pivotStart;
    if (snapping && controls.mode === "translate")
      pivot.position.fromArray(
        from.position.map(
          (start, axis) =>
            start + Math.round((pivot.position.getComponent(axis) - start) / moveSnap) * moveSnap,
        ),
      );
    const turn = pivot.quaternion
      .clone()
      .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...from.rotation)).invert());
    const rotate = new THREE.Euler().setFromQuaternion(turn);
    const moved = transformObjects(
      active.map((item) => item.start),
      from.position,
      {
        move: pivot.position
          .clone()
          .sub(new THREE.Vector3(...from.position))
          .toArray(),
        rotate: [rotate.x, rotate.y, rotate.z],
        scale: pivot.scale.x / from.scale,
      },
    );
    active.forEach((item, index) => applyTransform(item.root, moved[index]!));
  });
  controls.addEventListener("mouseUp", () => {
    const moved = active;
    active = [];
    pivotStart = null;
    onBusy(false);
    if (cancelled || !moved.length) return;
    const changes = moved.flatMap(({ root, id, start }) => {
      const transform = { ...readTransform(root), ...mount };
      return JSON.stringify(start) === JSON.stringify(transform) ? [] : [{ id, transform }];
    });
    if (!changes.length) return;
    saving = true;
    committing = moved.map((item) => item.root);
    controls.enabled = false;
    void onCommit(changes)
      .catch((error: unknown) => {
        if (!disposed) {
          for (const { root, start } of moved) applyTransform(root, start);
          if (controls.object === pivot) placePivot();
          onError(error);
        }
      })
      .finally(() => {
        saving = false;
        committing = [];
        if (!disposed) controls.enabled = true;
      });
  });
  const pointerDown = () => {
    consumed = false;
  };
  const pointerCancel = () => {
    cancel();
  };
  canvas.addEventListener("pointerdown", pointerDown, true);
  canvas.addEventListener("pointercancel", pointerCancel);
  window.addEventListener("blur", pointerCancel);
  return {
    controls,
    helper,
    /** The object that carries the gizmo for several objects. */
    pivot,
    get busy() {
      return controls.dragging || saving;
    },
    get consumed() {
      return consumed;
    },
    /** Whether a drag, or its save, holds this object, alone or as one of several. */
    holds(root: THREE.Object3D) {
      if (controls.dragging) return active.some((item) => item.root === root);
      return saving && committing.includes(root);
    },
    cancel,
    /**
     * Puts the gizmo on one object, or on the centre of several: `center` when given,
     * such as where an undo is moving them, otherwise where they stand now.
     */
    attach(roots: readonly THREE.Object3D[], center?: [number, number, number]) {
      if (roots.length > 1) {
        const same =
          controls.object === pivot &&
          roots.length === members.length &&
          roots.every((root, index) => root === members[index]);
        if (!same) cancel();
        // Between drags the pivot follows the members, as edits and undo move them.
        if (!controls.dragging) {
          members = [...roots];
          placePivot(center);
        }
        if (controls.object !== pivot) controls.attach(pivot);
        applySnap();
        return;
      }
      members = [];
      const root = roots[0];
      if (root === controls.object) return;
      cancel();
      if (root) controls.attach(root);
      else controls.detach();
      applySnap();
    },
    setMode(mode: TransformMode) {
      if (!controls.dragging) controls.setMode(mode);
    },
    setSnap(enabled: boolean) {
      snapping = enabled;
      applySnap();
      controls.setRotationSnap(enabled ? Math.PI / 12 : null);
      controls.setScaleSnap(enabled ? 0.1 : null);
    },
    dispose() {
      disposed = true;
      canvas.removeEventListener("pointerdown", pointerDown, true);
      canvas.removeEventListener("pointercancel", pointerCancel);
      window.removeEventListener("blur", pointerCancel);
      world.remove(helper);
      world.remove(pivot);
      controls.dispose();
    },
  };
}
