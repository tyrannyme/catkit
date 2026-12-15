import * as THREE from "three";
import { viewportActivity, type RenderActivity } from "./viewport-render-scheduler.ts";

type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

export type FrameParts = {
  renderer: { getDrawingBufferSize(target: THREE.Vector2): THREE.Vector2 };
  world: THREE.Scene;
  camera(): ViewCamera;
  postprocessing: {
    draw(camera: ViewCamera, sceneChanged?: boolean): void;
    drawStill(camera: ViewCamera): void;
    invalidate(): void;
    accumulating(): boolean;
  };
  levels: { update(camera: THREE.Camera, viewportHeight: number, full?: boolean): boolean };
  instancing: { sync(roots: Iterable<THREE.Object3D>, matricesCurrent?: boolean): unknown };
  assetRoots(): Iterable<THREE.Object3D>;
  particles: { moving(): boolean; tick(timeSeconds: number, viewportHeight?: number): void };
  environment: { followCamera(camera: THREE.Camera): void };
  /** The transform gizmo while it is attached to something; its size and facing follow the camera. */
  gizmo(): THREE.Object3D | null;
  reduceMotion(): boolean;
  /** Seconds, for particle motion. */
  time(): number;
};

/**
 * One viewport frame. While only the camera moves, world matrices, batches and
 * shadow maps can't have changed, so orbiting skips them; anything that changes the
 * scene calls `invalidateScene` first.
 */
export function createViewportFrame(parts: FrameParts) {
  let sceneChanged = true;
  const size = new THREE.Vector2();

  /** Shadow maps redraw only after a scene change, not every frame. */
  const redrawShadows = () => {
    parts.world.traverseVisible((object) => {
      const { shadow } = object as THREE.DirectionalLight;
      if (!(object instanceof THREE.Light) || !object.castShadow || !shadow) return;
      shadow.autoUpdate = false;
      shadow.needsUpdate = true;
    });
  };

  /** Bring the frame's inputs up to date; returns whether the scene changed. */
  const prepare = (fullDetail = false) => {
    const camera = parts.camera();
    const changed = sceneChanged;
    sceneChanged = false;
    const height = parts.renderer.getDrawingBufferSize(size).y;
    if (changed) parts.world.updateMatrixWorld();
    // The world doesn't update its own matrices, and the gizmo's scale and facing
    // depend on the camera, so it updates on every frame it shows.
    parts.gizmo()?.updateMatrixWorld(true);
    // Shadow maps keep the level they were drawn with; only the image starts over.
    const detailChanged = parts.levels.update(camera, height, fullDetail);
    if (changed || detailChanged) parts.instancing.sync(parts.assetRoots(), true);
    const reduce = parts.reduceMotion();
    const moving = parts.particles.moving() && !reduce;
    parts.particles.tick(reduce ? 0 : parts.time(), height);
    parts.environment.followCamera(camera);
    if (changed) redrawShadows();
    if (changed || moving || detailChanged) parts.postprocessing.invalidate();
    return changed || detailChanged;
  };

  return {
    invalidateScene() {
      sceneChanged = true;
    },
    sceneChanged: () => sceneChanged,
    prepare,
    draw() {
      const changed = prepare();
      parts.postprocessing.draw(parts.camera(), changed);
    },
    /** Every anti-aliasing sample at once, for captures and clip frames. */
    drawStill() {
      prepare(true);
      // three.js poses a skinned mesh from its bones once per display frame, so a
      // still drawn between frames, as each clip frame is, would show the last pose.
      parts.world.traverseVisible((object) => {
        if (object instanceof THREE.SkinnedMesh) object.skeleton.update();
      });
      parts.postprocessing.drawStill(parts.camera());
    },
    activity(state: { motions: number; clipPlaying: boolean; tracing: boolean }): RenderActivity {
      return viewportActivity({
        ...state,
        accumulating: parts.postprocessing.accumulating(),
        particles: parts.particles.moving() && !parts.reduceMotion(),
      });
    },
  };
}
