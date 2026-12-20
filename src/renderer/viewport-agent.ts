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
  PlaygroundShot,
  PlaygroundShotCommand,
  ShotSubject,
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

/** Every vertex of an asset as it stands in the world. Includes instancing's hidden
 * source meshes but skips the bounds-only proxies left by static batching. */
function eachWorldVertex(root: THREE.Object3D, visit: (point: THREE.Vector3) => void) {
  const point = new THREE.Vector3();
  const transform = new THREE.Matrix4();
  root.updateWorldMatrix(true, true);
  root.traverse((mesh) => {
    if (!(mesh instanceof THREE.Mesh)) return;
    const positions = mesh.geometry.getAttribute("position");
    if (!positions) return;
    const expand = (matrix: THREE.Matrix4) => {
      for (let i = 0; i < positions.count; i++)
        visit(mesh.getVertexPosition(i, point).applyMatrix4(matrix));
    };
    if (mesh instanceof THREE.InstancedMesh) {
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, transform);
        expand(transform.premultiply(mesh.matrixWorld));
      }
    } else expand(mesh.matrixWorld);
  });
}

/** A rotated local box can reach below every vertex, so this measures each one. */
export function assetWorldBounds(root: THREE.Object3D) {
  const box = new THREE.Box3();
  eachWorldVertex(root, (point) => box.expandByPoint(point));
  return box;
}

/** A rectangle in a picture, in pixels from its top left; empty until a point widens it. */
type Rectangle = { left: number; top: number; right: number; bottom: number };

/** The copies whose size in the picture is measured exactly before giving up on the rest. */
const measuredCopies = 8;

/**
 * Where a model's copies stand in a picture taken with this camera. The copies are ranked by
 * their boxes, and only the largest in view is measured vertex by vertex.
 */
export function copiesOnScreen(
  roots: THREE.Object3D[],
  camera: THREE.Camera,
  width: number,
  height: number,
): ShotSubject["onScreen"] {
  camera.updateMatrixWorld();
  const view = new THREE.Matrix4().copy(camera.matrixWorld).invert();
  const seen = new THREE.Vector3();
  const around = (each: (visit: (point: THREE.Vector3) => void) => void): Rectangle => {
    const found: Rectangle = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    each((point) => {
      seen.copy(point).applyMatrix4(view);
      // Behind the camera, where a projection would put it in the picture all the same.
      if (seen.z > -1e-6) return;
      seen.applyMatrix4(camera.projectionMatrix);
      const x = ((seen.x + 1) / 2) * width;
      const y = ((1 - seen.y) / 2) * height;
      found.left = Math.min(found.left, x);
      found.right = Math.max(found.right, x);
      found.top = Math.min(found.top, y);
      found.bottom = Math.max(found.bottom, y);
    });
    return found;
  };
  const inside = (whole: Rectangle): Rectangle => ({
    left: Math.max(whole.left, 0),
    top: Math.max(whole.top, 0),
    right: Math.min(whole.right, width),
    bottom: Math.min(whole.bottom, height),
  });
  const shows = ({ left, top, right, bottom }: Rectangle) => right > left && bottom > top;
  const area = ({ left, top, right, bottom }: Rectangle) => (right - left) * (bottom - top);
  const ranked = roots
    .map((root) => {
      root.updateWorldMatrix(true, true);
      const { min, max } = new THREE.Box3().setFromObject(root);
      const corner = new THREE.Vector3();
      const box = inside(
        around((visit) => {
          for (const x of [min.x, max.x])
            for (const y of [min.y, max.y])
              for (const z of [min.z, max.z]) visit(corner.set(x, y, z));
        }),
      );
      return { root, box };
    })
    .filter(({ box }) => shows(box))
    .sort((a, b) => area(b.box) - area(a.box));
  for (const { root } of ranked.slice(0, measuredCopies)) {
    const whole = around((visit) => eachWorldVertex(root, visit));
    const part = inside(whole);
    if (!shows(part)) continue;
    return {
      width: Math.max(1, Math.round(part.right - part.left)),
      height: Math.max(1, Math.round(part.bottom - part.top)),
      center: [Math.round((part.left + part.right) / 2), Math.round((part.top + part.bottom) / 2)],
      cut:
        whole.left < -1 || whole.top < -1 || whole.right > width + 1 || whole.bottom > height + 1,
    };
  }
  return undefined;
}

/** The scene's copy that stands in for a model the scene doesn't show, while a shot is drawn. */
const standIn = "shot-subject";

/**
 * The scene as a shot draws it: without the editing grid, and without depth of field, whose
 * distance is set for the scene's own camera. The shot's model joins it if it shows none.
 */
export function shotScene(
  scene: PlaygroundScene,
  { subject }: Pick<PlaygroundShotCommand, "subject">,
): PlaygroundScene {
  const shown = scene.objects.some(
    ({ modelId, hidden }) => modelId === subject?.modelId && hidden !== true,
  );
  return {
    ...scene,
    ground: "plain",
    ...(scene.postprocessing?.depthOfField
      ? { postprocessing: { ...scene.postprocessing, depthOfField: false } }
      : {}),
    ...(subject && !shown
      ? {
          objects: [
            ...scene.objects,
            {
              id: standIn,
              modelId: subject.modelId,
              position: subject.position,
              rotation: [0, 0, 0],
              scale: 1,
            },
          ],
        }
      : {}),
  };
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
        if (
          viewport.objects().get(object.id)?.key !==
          `${pack.id}:${revision.path}${object.part ? "\0" + object.part : ""}`
        )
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

  type Framing = Pick<PlaygroundShotCommand, "frameAll" | "frameObjectIds" | "view">;
  const hiddenObjects = () =>
    new Set(
      viewport
        .state()
        .scene.objects.filter((item) => item.hidden === true)
        .map(({ id }) => id),
    );
  const checkFraming = ({ frameObjectIds }: Framing) => {
    const hidden = hiddenObjects();
    for (const id of frameObjectIds ?? []) {
      if (!viewport.objects().has(id)) throw new Error(`Unknown scene object to frame: ${id}`);
      if (hidden.has(id)) throw new Error(`Scene object ${id} is hidden and cannot be framed.`);
    }
  };
  /** Turns the camera to a standard view, then moves it back until what it frames fits. */
  const aim = ({ frameAll, frameObjectIds, view }: Framing) => {
    if (view) {
      const standard =
        view === "front" || view === "back"
          ? "front"
          : view === "left" || view === "right"
            ? "right"
            : "top";
      viewport.navigation.view(standard, ["back", "left", "bottom"].includes(view));
    }
    if (!frameAll && !frameObjectIds) return;
    const hidden = hiddenObjects();
    const box = frameAll ? (viewport.environmentBounds?.() ?? new THREE.Box3()) : new THREE.Box3();
    for (const [id, asset] of viewport.objects())
      if ((frameAll || frameObjectIds?.includes(id)) && !hidden.has(id))
        box.expandByObject(asset.root);
    if (box.isEmpty()) throw new Error("There are no loaded objects to frame.");
    viewport.navigation.frame(box);
  };

  /** Draws the scene through the shot's camera, then puts the viewport's own back. */
  const shot = async (
    packId: string,
    sceneId: string,
    command: PlaygroundShotCommand,
    signal?: AbortSignal,
    deadline = performance.now() + playgroundTimeoutMs - 2000,
  ): Promise<PlaygroundShot> => {
    await ready(packId, sceneId, signal, deadline);
    signal?.throwIfAborted();
    checkFraming(command);
    const { navigation, renderer } = viewport;
    const { width, height, subject } = command;
    const own = navigation.getCamera();
    const canvas = renderer.getSize(new THREE.Vector2());
    try {
      // Framing and measuring need the picture's shape, not the viewport's.
      navigation.resize(width, height);
      navigation.setCamera(command.camera);
      aim(command);
      const camera = navigation.getCamera();
      const copies = viewport
        .state()
        .scene.objects.filter((item) => item.modelId === subject?.modelId && !item.hidden);
      const roots = copies.flatMap(({ id }) => viewport.objects().get(id)?.root ?? []);
      const onScreen = copiesOnScreen(roots, navigation.controls.object, width, height);
      const base64 = await viewport.capture(width, height, {
        deadline: deadline - CAPTURE_FINISH_MS,
        final: command.trace === true,
        ...(signal ? { signal } : {}),
      });
      signal?.throwIfAborted();
      if (!base64) throw new Error("The playground did not produce an image.");
      return {
        packId,
        sceneId,
        camera,
        width,
        height,
        ...(subject && {
          subject: {
            copies: copies.filter(({ id }) => id !== standIn).length,
            ...(onScreen && { onScreen }),
          },
        }),
        base64,
      };
    } finally {
      if (!viewport.disposed()) {
        navigation.resize(canvas.x, canvas.y);
        navigation.setCamera(own);
      }
    }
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
      const framing = { frameAll, frameObjectIds, view };
      checkFraming(framing);
      const fromCamera = viewport.navigation.getCamera();
      const expectedScene = JSON.stringify(viewport.state().scene);
      viewport.navigation.setCamera(
        Object.fromEntries(Object.entries(camera).filter(([, value]) => value !== undefined)),
      );
      aim(framing);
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
  return Object.assign(run, { ready, render, shot });
}
