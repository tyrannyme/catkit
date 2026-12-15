import { carryPieces } from "../shared/scene-fit.ts";
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { selectedRevision, type Pack, type PlaygroundScene } from "../shared/pack.ts";
import { groundSurfaceHeightAt } from "../shared/scene-environment.ts";
import { playgroundTimeoutMs } from "../shared/playground-agent.ts";
import type {
  PlaygroundCamera,
  PlaygroundCommand,
  PlaygroundInspection,
} from "../shared/playground-agent.ts";
import type { createViewportNavigation } from "./viewport-navigation.ts";
import { CAPTURE_DENOISE_LIMIT_MS } from "./viewport-progress.ts";

interface AgentViewport {
  renderer: Pick<WebGPURenderer, "getDrawingBufferSize" | "getSize">;
  navigation: ReturnType<typeof createViewportNavigation>;
  state(): { pack: Pack; scene: PlaygroundScene; mode: string };
  objects(): Map<string, { root: THREE.Group; key: string }>;
  environmentBounds?(): THREE.Box3;
  selected(): readonly string[];
  pending(): boolean;
  animating(): boolean;
  readiness?(): { pending: string[]; motions: string[]; visible: boolean };
  busy(): boolean;
  disposed(): boolean;
  /** Draws a frame the browser is holding back, so motions finish without frames. */
  flush?(): void;
  errors(): Map<string, string>;
  capture(
    width?: number,
    height?: number,
    options?: { deadline?: number; signal?: AbortSignal; final?: boolean },
  ): Promise<string | null>;
  draw(): void;
  animateCamera(from: PlaygroundCamera, to: PlaygroundCamera, signal?: AbortSignal): Promise<void>;
}

/** Time a capture needs after its last traced sample: the denoising pass, the final frame, the PNG and the reply. */
const CAPTURE_FINISH_MS = 2500 + CAPTURE_DENOISE_LIMIT_MS;

function bounds(box: THREE.Box3) {
  return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
}

/** A rotated local box can reach below every vertex. Include instancing's hidden
 * source meshes but skip the bounds-only proxies left by static batching. */
export function assetWorldBounds(root: THREE.Object3D) {
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  const transform = new THREE.Matrix4();
  root.updateWorldMatrix(true, true);
  root.traverse((mesh) => {
    if (!(mesh instanceof THREE.Mesh)) return;
    const positions = mesh.geometry.getAttribute("position");
    if (!positions) return;
    const expand = (matrix: THREE.Matrix4) => {
      for (let i = 0; i < positions.count; i++)
        box.expandByPoint(mesh.getVertexPosition(i, point).applyMatrix4(matrix));
    };
    if (mesh instanceof THREE.InstancedMesh) {
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, transform);
        expand(transform.premultiply(mesh.matrixWorld));
      }
    } else expand(mesh.matrixWorld);
  });
  return box;
}

/** Ground the selected scene instances using their settled, loaded world bounds. */
export function groundSceneFromInspection(
  inspection: PlaygroundInspection,
  objectIds?: string[],
): PlaygroundScene {
  const ids =
    objectIds ?? inspection.scene.objects.filter((o) => !o.attached).map((object) => object.id);
  if (ids.length === 0) throw new Error("There are no scene objects to ground.");
  if (new Set(ids).size !== ids.length) throw new Error("Ground object IDs must be unique.");
  const objects = new Map(inspection.objects.map((object) => [object.id, object]));
  const scene = structuredClone(inspection.scene);
  for (const id of ids) {
    const item = scene.objects.find((object) => object.id === id);
    if (!item) throw new Error(`Unknown scene object to ground: ${id}`);
    const loaded = objects.get(id);
    if (!loaded?.bounds) throw new Error(`Scene object ${id} has no loaded bounds.`);
    const height = groundSurfaceHeightAt(scene.terrain, item.position[0], item.position[2]);
    const y = item.position[1] + height - loaded.bounds.min[1];
    if (!Number.isFinite(y)) throw new Error(`Could not ground scene object ${id}.`);
    item.position = [item.position[0], y, item.position[2]];
  }
  return carryPieces(inspection.scene, scene);
}

/** Operates on the same loaded objects and renderer the human sees. */
export function createViewportAgent(viewport: AgentViewport) {
  const inspect = (): PlaygroundInspection => {
    const { pack, scene: current } = viewport.state();
    const scene = structuredClone(current);
    const total = viewport.environmentBounds?.() ?? new THREE.Box3();
    const objects = scene.objects.map((item) => {
      const root = viewport.objects().get(item.id)?.root;
      const box = root ? assetWorldBounds(root) : new THREE.Box3();
      if (item.hidden !== true) total.union(box);
      return {
        ...item,
        bounds: bounds(box),
        groundHeight: groundSurfaceHeightAt(scene.terrain, item.position[0], item.position[2]),
      };
    });
    const size = viewport.renderer.getDrawingBufferSize(new THREE.Vector2());
    return {
      packId: pack.id,
      sceneId: scene.id,
      camera: structuredClone(viewport.navigation.getCamera()),
      objects,
      bounds: bounds(total),
      selectedObjectId: viewport.selected().at(-1) ?? null,
      selectedObjectIds: [...viewport.selected()],
      scene,
      models: pack.models.map((model) => ({
        id: model.id,
        name: model.name,
        selectedRevisionId: model.selectedRevisionId,
      })),
      captures: [...pack.captures],
      width: size.x,
      height: size.y,
    };
  };

  const ready = async (
    packId: string,
    sceneId: string,
    signal?: AbortSignal,
    limit = Infinity,
    wait = Infinity,
  ) => {
    const deadline = Math.min(performance.now() + wait, limit);
    // Scenes are replaced, not edited, so only a new scene object needs its contents
    // compared; a large scene is hundreds of kilobytes of JSON on every 25 ms tick.
    let expectedScene = viewport.state().scene;
    const expected = JSON.stringify(expectedScene);
    let revisions = new Map<string, ReturnType<typeof selectedRevision>>();
    let revisionsOf: Pack["models"] | null = null;
    while (true) {
      signal?.throwIfAborted();
      viewport.flush?.();
      const { pack, scene, mode } = viewport.state();
      if (viewport.disposed()) throw new Error("The playground was closed.");
      if (scene !== expectedScene && JSON.stringify(scene) === expected) expectedScene = scene;
      if (
        pack.id !== packId ||
        scene.id !== sceneId ||
        mode !== "playground" ||
        scene !== expectedScene
      )
        throw new Error("The playground changed during this request. Inspect it again.");
      if (viewport.busy())
        throw new Error("Finish the current playground transform before the agent uses it.");
      // Each model's selected file by id, built once per models list rather than
      // searched for every object on every tick.
      if (pack.models !== revisionsOf) {
        revisionsOf = pack.models;
        revisions = new Map();
        for (const model of pack.models)
          if (!revisions.has(model.id)) revisions.set(model.id, selectedRevision(model));
      }
      const missing: string[] = [];
      for (const object of scene.objects) {
        const revision = revisions.get(object.modelId);
        if (!revision) throw new Error(`Scene object ${object.id} has no selected GLB.`);
        const error = viewport.errors().get(object.id);
        if (error) throw new Error(`Could not load scene object ${object.id}: ${error}`);
        if (viewport.objects().get(object.id)?.key !== `${pack.id}:${revision.path}`)
          missing.push(object.id);
      }
      if (!missing.length && !viewport.pending() && !viewport.animating()) break;
      if (performance.now() >= deadline) {
        const state = viewport.readiness?.();
        const detail = state
          ? ` missing=${missing.slice(0, 8).join(",") || "none"}` +
            ` pending=${state.pending.slice(0, 8).join(",") || "none"}` +
            ` motions=${state.motions.slice(0, 8).join(",") || "none"}` +
            ` visible=${state.visible}`
          : ` missing=${missing.length} pending=${viewport.pending()} animating=${viewport.animating()}`;
        throw new Error(`The playground did not finish loading and settling in time.${detail}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    viewport.draw();
  };

  type Budget = { deadline?: number; signal?: AbortSignal; final?: boolean };
  const capture = async (width: number, height: number, budget: Budget = {}) => {
    budget.signal?.throwIfAborted();
    const snapshot = inspect();
    const image = await viewport.capture(width, height, budget);
    budget.signal?.throwIfAborted();
    const { pack, scene, mode } = viewport.state();
    const revisions = new Map(pack.models.map((model) => [model.id, model.selectedRevisionId]));
    if (
      viewport.disposed() ||
      viewport.busy() ||
      mode !== "playground" ||
      pack.id !== snapshot.packId ||
      JSON.stringify(scene) !== JSON.stringify(snapshot.scene) ||
      JSON.stringify(viewport.navigation.getCamera()) !== JSON.stringify(snapshot.camera) ||
      snapshot.models.some((model) => revisions.get(model.id) !== model.selectedRevisionId)
    )
      throw new Error("The playground changed during capture. Inspect it again.");
    if (!image) throw new Error("The playground did not produce an image.");
    return { ...snapshot, width, height, base64: image };
  };

  const preview = (budget: Budget = {}) => {
    const size = viewport.renderer.getSize(new THREE.Vector2());
    const scale = Math.min(1, 1280 / Math.max(size.x, size.y));
    return capture(
      Math.max(1, Math.round(size.x * scale)),
      Math.max(1, Math.round(size.y * scale)),
      budget,
    );
  };

  /**
   * Renders the scene once its objects have loaded and settled, however long a large
   * scene takes. `trace` waits for the path tracer, as a final capture does.
   */
  const render = async (
    packId: string,
    sceneId: string,
    width: number,
    height: number,
    { trace = false, signal }: { trace?: boolean; signal?: AbortSignal } = {},
  ): Promise<string> => {
    await ready(packId, sceneId, signal, Infinity, 5 * 60_000);
    signal?.throwIfAborted();
    const image = await viewport.capture(width, height, {
      final: trace,
      ...(signal ? { signal } : {}),
    });
    if (!image) throw new Error("The playground did not produce an image.");
    return image;
  };

  const run = async (
    packId: string,
    sceneId: string,
    command: PlaygroundCommand,
    signal?: AbortSignal,
    deadline = performance.now() + playgroundTimeoutMs - 2000,
  ) => {
    // Path traced samples stop in time to draw, encode and reply before the bridge gives up.
    const budget: Budget = {
      deadline: deadline - CAPTURE_FINISH_MS,
      ...(signal ? { signal } : {}),
    };
    await ready(packId, sceneId, signal, deadline);
    signal?.throwIfAborted();
    if (command.type === "camera") {
      const { type: _type, frameAll, frameObjectIds, view, ...camera } = command;
      const sceneObjects = new Map(viewport.state().scene.objects.map((item) => [item.id, item]));
      if (frameObjectIds) {
        for (const id of frameObjectIds) {
          if (!viewport.objects().has(id)) throw new Error(`Unknown scene object to frame: ${id}`);
          if (sceneObjects.get(id)?.hidden === true)
            throw new Error(`Scene object ${id} is hidden and cannot be framed.`);
        }
      }
      const fromCamera = viewport.navigation.getCamera();
      const expectedScene = JSON.stringify(viewport.state().scene);
      viewport.navigation.setCamera(
        Object.fromEntries(Object.entries(camera).filter(([, value]) => value !== undefined)),
      );
      if (view) {
        const standard =
          view === "front" || view === "back"
            ? "front"
            : view === "left" || view === "right"
              ? "right"
              : "top";
        viewport.navigation.view(standard, ["back", "left", "bottom"].includes(view));
      }
      if (frameAll || frameObjectIds) {
        const box = frameAll
          ? (viewport.environmentBounds?.() ?? new THREE.Box3())
          : new THREE.Box3();
        for (const [id, asset] of viewport.objects()) {
          if ((frameAll || frameObjectIds?.includes(id)) && sceneObjects.get(id)?.hidden !== true)
            box.expandByObject(asset.root);
        }
        if (box.isEmpty()) throw new Error("There are no loaded objects to frame.");
        viewport.navigation.frame(box);
      }
      const toCamera = viewport.navigation.getCamera();
      // The animation itself needs frames, even while the compositor has stopped
      // delivering them. Stop the motion as well as the wait on timeout or disposal.
      const checkMove = () => {
        signal?.throwIfAborted();
        if (viewport.disposed()) throw new Error("The playground was closed.");
        if (performance.now() >= deadline)
          throw new Error("The camera did not finish moving in time.");
      };
      checkMove();
      const stop = new AbortController();
      const stalled = Promise.withResolvers<never>();
      const timer = setInterval(() => {
        try {
          checkMove();
          viewport.flush?.();
        } catch (cause) {
          stalled.reject(cause);
        }
      }, 25);
      try {
        const moving = viewport.animateCamera(
          fromCamera,
          toCamera,
          signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
        );
        await Promise.race([moving, stalled.promise]);
        checkMove();
      } finally {
        clearInterval(timer);
        stop.abort();
      }
      if (JSON.stringify(viewport.state().scene) !== expectedScene)
        throw new Error("The playground changed during the camera move. Inspect it again.");
      await ready(packId, sceneId, signal, deadline);
      return preview(budget);
    }
    if (command.type === "capture")
      return capture(command.width, command.height, { ...budget, final: true });
    if (command.type === "ground")
      throw new Error("Grounding must save the scene before capturing the updated view.");
    return preview(budget);
  };
  return Object.assign(run, { render });
}
