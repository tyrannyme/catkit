import { nearestSpot, type Snap } from "../shared/scene-fit.ts";
import { createViewportLights } from "./viewport-lights.ts";
import {
  type ReactNode,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Repeat } from "@/icons.tsx";
import * as THREE from "three/webgpu";
import {
  assertDevice,
  canvasFrame,
  canvasSnapshot,
  frameReader,
  createRenderer,
  gpuIdle,
  startRenderer,
  watchDeviceLoss,
} from "./viewport-renderer.ts";
import { createViewportAssetLoader } from "./viewport-asset-loader.ts";
import { viewportHost } from "./viewport-host.ts";
import { createViewportAssetInstancing } from "./viewport-asset-instancing.ts";
import { applyInstanceColors } from "./instance-colors.ts";
import { palettesFor } from "@shared/instance-colors.ts";
import { createModelWireframeOverlay } from "./viewport-model-wireframe.ts";
import { createModelRigOverlay, hasRig } from "./viewport-model-rig.ts";
import { createViewportNavigation, type StandardView } from "./viewport-navigation.ts";
import { interpolateCamera } from "./viewport-camera.ts";
import { assetWorldBounds, createViewportAgent, shotScene } from "./viewport-agent.ts";
import { createAmbientEnvironment, createViewportEnvironment } from "./viewport-environment.ts";
import { createHdriCache } from "./viewport-hdri.ts";
import { createViewportPostprocessing } from "./viewport-postprocessing.ts";
import { createViewportPathTracing } from "./viewport-path-tracing.ts";
import { createViewportLiveTracing, liveTraceEnabled } from "./viewport-live-tracing.ts";
import { installRenderBench } from "./viewport-render-bench.ts";
import { viewportEffects } from "./viewport-effects.ts";
import { createViewportParticles } from "./viewport-particles.ts";
import { createLevelSelector } from "./viewport-mesh-optimizer.ts";
import { createViewportRenderScheduler } from "./viewport-render-scheduler.ts";
import { createViewportFrame } from "./viewport-frame.ts";
import {
  createClipPlayer,
  isGhost,
  playClipsThrough,
  clearExpressions,
  setExpression,
  viewportExpressions,
  viewportClips,
  type ClipChange,
  type ClipTimeline,
  type ViewportClip,
} from "./viewport-clips.ts";
import { ClipTimelineBar, createTimelineStore, isTyping } from "./viewport-timeline.tsx";
import {
  checkSize,
  createCaptureGate,
  withViewportSize,
  withViewportSizeAsync,
} from "./viewport-capture.ts";
import { clipVideoTimes, recordVideo } from "./clip-video.ts";
import {
  createFilm,
  createFilmPreview,
  filmCamera,
  filmFrames,
  previewEffects,
  shootFilm,
  type Film,
  type FilmPreview,
} from "./viewport-film.ts";
import type { CaptureOptions } from "./viewport-path-tracing.ts";
import type {
  ModelClipsResult,
  PlaygroundCamera,
  PlaygroundCommand,
  PlaygroundResult,
  PlaygroundShot,
  PlaygroundShotCommand,
} from "../shared/playground-agent.ts";
import { sceneCamera, type FilmRequest, type FilmResult } from "../shared/scene-shots.ts";
import {
  createViewportTransform,
  applyTransform,
  type TransformChange,
  type TransformMode,
} from "./viewport-transform.ts";
import { createViewportPlacement } from "./viewport-placement.ts";
import {
  createAppearanceRoot,
  setAppearanceGroundContact,
  setAppearanceScaleAtGround,
} from "./viewport-appearance.ts";
import { ViewportToolbar } from "./viewport-toolbar.tsx";
import type { Pack, PackModel, PlaygroundScene, SceneObject } from "@shared/pack.ts";
import type { AnnotationHit, AnnotationPoint } from "@shared/annotations.ts";
import { groundSurfaceHeightAt } from "@shared/scene-environment.ts";
import { selectionCenter } from "@shared/scene-groups.ts";
import { selectedRevision } from "@shared/pack.ts";
import { cameraFocusDistance } from "@shared/camera-focus.ts";
import type { Footprint } from "./spread-placement.ts";
import type { Box } from "@shared/scene-arrange.ts";
import "./viewport.css";

export interface ViewportHandle {
  camera(): PlaygroundCamera | null;
  /** Moves the view to this camera. */
  look(camera: PlaygroundCamera): void;
  /** Frames the selection, or everything with `all`. */
  frame(all?: boolean): void;
  focusDistance(id: string): number | null;
  capture(width?: number, height?: number): Promise<string | null>;
  /** What the current view shows at each point, as fractions of the viewport. */
  probe(points: AnnotationPoint[]): AnnotationHit[];
  groundedPosition(id: string): [number, number, number] | null;
  /** Ground footprints and lift-to-ground offsets of models' selected versions, by model id. */
  footprints(modelIds: string[]): Promise<Map<string, ModelFootprint>>;
  playground(
    pack: Pack,
    scene: PlaygroundScene,
    command: PlaygroundCommand,
    signal?: AbortSignal,
    /** When the caller gives up (performance.now()); captures stop gathering samples before it. */
    deadline?: number,
  ): Promise<PlaygroundResult>;
  /** Draws the scene through a camera of its own and at its size, without saving or moving anything. */
  shot(
    pack: Pack,
    scene: PlaygroundScene,
    command: PlaygroundShotCommand,
    signal?: AbortSignal,
    deadline?: number,
  ): Promise<PlaygroundShot>;
  /** Draws a shot's film at its size and encodes it, from its own camera. Nothing is saved or moved. */
  film(
    pack: Pack,
    scene: PlaygroundScene,
    request: Pick<FilmRequest, "shot" | "format">,
    signal?: AbortSignal,
    onFrame?: (done: number, total: number) => void,
  ): Promise<FilmResult & { file?: Blob }>;
  /** Plays a shot's film in the Scene view, on a timeline, until something else is shown there. */
  playFilm(shot: FilmRequest["shot"]): void;
  /** Plays every clip of the model's selected version in the Model view. */
  playClips(
    pack: Pack,
    model: PackModel,
    revisionId: string,
    signal?: AbortSignal,
  ): Promise<ModelClipsResult>;
  /**
   * Shows the scene from its saved camera, without moving there, and renders it as a
   * PNG (base64) once it has loaded. `trace` waits for the path tracer.
   */
  render(
    pack: Pack,
    scene: PlaygroundScene,
    width: number,
    height: number,
    options?: { trace?: boolean; signal?: AbortSignal },
  ): Promise<string>;
}

interface Props {
  children?: ReactNode;
  pack: Pack;
  mode: "model" | "playground";
  model: PackModel | undefined;
  scene: PlaygroundScene;
  selectedObjectIds: readonly string[];
  draggingModelId: string | null;
  /** Entries for the end of the camera menu. */
  cameraMenu?: ReactNode;
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
  onDelete(): void;
  /** A click on an object or on empty space; `additive` when Ctrl or Shift was held. */
  onPick(objectId: string | null, additive: boolean): void;
  onTransform(changes: TransformChange[]): Promise<void>;
  onDropModel(modelId: string, position: [number, number, number], snap?: Snap): void;
  onDropFile(file: File): void;
  /**
   * An offscreen viewport for agents: one renderer serves every pack, frames are
   * drawn only for captures, and only final captures wait for the path tracer.
   */
  background?: boolean;
}

/** `bottom` lifts the model's origin so its lowest point rests on the ground. */
/** `box` is the model's bounds in its own space, for align and distribute. */
export type ModelFootprint = Footprint & { bottom: number; box?: Box };

interface SceneLoading {
  open: boolean;
  loaded: number;
  total: number;
}

interface ViewState {
  pack: Pack;
  mode: Props["mode"];
  model: PackModel | undefined;
  scene: PlaygroundScene;
}

interface Asset {
  root: THREE.Group;
  appearance: THREE.Group;
  offset: THREE.Group;
  /** The loaded model, inside offset; ghost copies of its pose sit beside it. */
  content: THREE.Group;
  groundY: number;
  key: string;
}

interface Runtime {
  renderer: THREE.WebGPURenderer;
  camera(): PlaygroundCamera;
  focusDistance(id: string): number | null;
  capture(
    width?: number,
    height?: number,
    options?: Omit<CaptureOptions, "size">,
  ): Promise<string | null>;
  /** What the current view shows at each point, as fractions of the viewport. */
  probe(points: AnnotationPoint[]): AnnotationHit[];
  groundedPosition(id: string): [number, number, number] | null;
  /** Ground footprints and lift-to-ground offsets of models' selected versions, by model id. */
  footprints(modelIds: string[]): Promise<Map<string, ModelFootprint>>;
  playground(
    pack: Pack,
    scene: PlaygroundScene,
    command: PlaygroundCommand,
    signal?: AbortSignal,
    /** When the caller gives up (performance.now()); captures stop gathering samples before it. */
    deadline?: number,
  ): Promise<PlaygroundResult>;
  look: ViewportHandle["look"];
  shot: ViewportHandle["shot"];
  film: ViewportHandle["film"];
  playFilm: ViewportHandle["playFilm"];
  /** Changes the playing film's timeline, or ends it with null. */
  changeFilm(change: ClipChange | null): void;
  /** Records the playing film as a WebM video, at its shot's size. */
  recordFilm(): Promise<Blob>;
  playClips: ViewportHandle["playClips"];
  render: ViewportHandle["render"];
  /** Changes the displayed model's clip timeline. */
  clip(change: ClipChange): void;
  /** Records the selected clip from the current view as a WebM video. */
  recordClip(): Promise<Blob>;
  /** Turns one of the shown model's expressions on or off, taking over from a clip. */
  expression(name: string, on: boolean): void;
  draw(): void;
  pointOnGround(x: number, y: number): [number, number, number];
  setSelection(ids: readonly string[]): void;
  update(state: ViewState): void;
  setTool(mode: TransformMode): void;
  setSnap(enabled: boolean): void;
  setLocal(enabled: boolean): void;
  setWireframe(enabled: boolean): void;
  setRig(enabled: boolean): void;
  frame(all?: boolean): void;
  view(name: StandardView, opposite?: boolean): void;
  toggleProjection(): void;
  preview(modelId: string | null): void;
  movePreview(x: number, y: number, snap: boolean): boolean;
  hidePreview(): void;
  placePreview(): Promise<{ position: [number, number, number] | null; snap: Snap | undefined }>;
}

function enableShadows(root: THREE.Object3D): void {
  root.traverse((item) => {
    if (!(item instanceof THREE.Mesh)) return;
    item.castShadow = true;
    item.receiveShadow = true;
  });
}

// The x coordinates matter: easing only y at linear time gives a different curve.
function bezier(progress: number, x1: number, y1: number, x2: number, y2: number): number {
  let low = 0;
  let high = 1;
  for (let index = 0; index < 12; index += 1) {
    const mid = (low + high) / 2;
    const inverse = 1 - mid;
    const x = 3 * inverse * inverse * mid * x1 + 3 * inverse * mid * mid * x2 + mid ** 3;
    if (x < progress) low = mid;
    else high = mid;
  }
  const t = (low + high) / 2;
  const inverse = 1 - t;
  return 3 * inverse * inverse * t * y1 + 3 * inverse * t * t * y2 + t ** 3;
}

const easeInOut = (progress: number) => bezier(progress, 0.77, 0, 0.175, 1);

export const StudioViewport = forwardRef<ViewportHandle, Props>(function StudioViewport(
  {
    children,
    pack,
    mode,
    model,
    scene: savedScene,
    selectedObjectIds,
    draggingModelId,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    onDelete,
    onPick,
    onTransform,
    onDropModel,
    onDropFile,
    cameraMenu,
    background = false,
  },
  ref,
) {
  const mount = useRef<HTMLDivElement>(null);
  const runtime = useRef<Runtime | null>(null);
  // Settles once the renderer has a GPU device and the runtime exists.
  const ready = useRef<Promise<void>>(Promise.resolve());
  const actions = useRef({ onUndo, onRedo, onDelete, canUndo, canRedo });
  actions.current = { onUndo, onRedo, onDelete, canUndo, canRedo };
  const onPickRef = useRef(onPick);
  const onTransformRef = useRef(onTransform);
  onTransformRef.current = onTransform;
  const [tool, setTool] = useState<TransformMode>("translate");
  const [snap, setSnap] = useState(false);
  const [local, setLocal] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [rig, setRig] = useState(false);
  // Whether the displayed model has bones, for the Rig button.
  const [rigged, setRigged] = useState(false);
  const [orthographic, setOrthographic] = useState(false);
  const settings = useRef({ tool, snap, local, wireframe, rig });
  settings.current = { tool, snap, local, wireframe, rig };
  useEffect(() => runtime.current?.setTool(tool), [tool]);
  useEffect(() => runtime.current?.setSnap(snap), [snap]);
  useEffect(() => runtime.current?.setLocal(local), [local]);
  useEffect(() => runtime.current?.setWireframe(wireframe), [wireframe]);
  useEffect(() => runtime.current?.setRig(rig), [rig]);
  const selectedObjectIdsRef = useRef(selectedObjectIds);
  const initialState = useRef<ViewState>({ pack, mode, model, scene: savedScene });
  const dragDepth = useRef(0);
  const [dropKind, setDropKind] = useState<"model" | "file" | null>(null);
  const [validPlacement, setValidPlacement] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped after a GPU reset, to start the renderer again.
  const [rendererGeneration, setRendererGeneration] = useState(0);
  const [clips, setClips] = useState<ViewportClip[]>([]);
  const [activeClip, setActiveClip] = useState<string | null>(null);
  const [expressions, setExpressions] = useState<string[]>([]);
  const [activeExpressions, setActiveExpressions] = useState<string[]>([]);
  const [timelineStore] = useState(createTimelineStore);
  // The clip video being recorded, or where the last one was saved.
  /** Whether the Scene view is playing a shot's film. */
  const [filming, setFilming] = useState(false);
  const [clipVideo, setClipVideo] = useState<{ recording: boolean; saved?: string } | null>(null);
  // Open from the first paint, so the empty environment never shows before the veil.
  const [loading, setLoading] = useState<SceneLoading>(() => ({
    open: mode === "playground" && savedScene.objects.length > 0,
    loaded: 0,
    total: savedScene.objects.length,
  }));
  onPickRef.current = onPick;
  selectedObjectIdsRef.current = selectedObjectIds;
  initialState.current = { pack, mode, model, scene: savedScene };

  const modelAssetPath = model && selectedRevision(model)?.path;
  const modelAssetsKey = useMemo(
    () => pack.models.map((item) => `${item.id}:${selectedRevision(item)?.path ?? ""}`).join("|"),
    [pack.models],
  );
  const sceneKey = useMemo(() => JSON.stringify(savedScene), [savedScene]);

  const selectionKey = selectedObjectIds.join(",");
  useEffect(() => runtime.current?.setSelection(selectedObjectIdsRef.current), [selectionKey]);
  useEffect(() => {
    runtime.current?.preview(draggingModelId);
    if (!draggingModelId) {
      setDropKind(null);
      dragDepth.current = 0;
    }
  }, [draggingModelId]);

  const cameraPose = useCallback(() => runtime.current?.camera() ?? null, []);
  // The axis gizmo redraws when the camera moves, never on a timer.
  const cameraListeners = useRef(new Set<() => void>());
  const onCameraChange = useCallback((listener: () => void) => {
    cameraListeners.current.add(listener);
    return () => void cameraListeners.current.delete(listener);
  }, []);
  useImperativeHandle(
    ref,
    () => ({
      camera() {
        return runtime.current?.camera() ?? null;
      },
      look(camera) {
        runtime.current?.look(camera);
      },
      frame(all) {
        runtime.current?.frame(all);
      },
      focusDistance(id) {
        return runtime.current?.focusDistance(id) ?? null;
      },
      async capture(width, height) {
        const current = runtime.current;
        if (!current) return null;
        return current.capture(width, height);
      },
      probe(points) {
        return runtime.current?.probe(points) ?? points.map(() => null);
      },
      groundedPosition(id) {
        return runtime.current?.groundedPosition(id) ?? null;
      },
      async footprints(modelIds) {
        await ready.current;
        if (!runtime.current) throw new Error("The viewport is not ready.");
        return runtime.current.footprints(modelIds);
      },
      async playground(pack, scene, command, signal, deadline) {
        await ready.current;
        if (!runtime.current) throw new Error("The playground is not ready.");
        return runtime.current.playground(pack, scene, command, signal, deadline);
      },
      async shot(pack, scene, command, signal, deadline) {
        await ready.current;
        if (!runtime.current) throw new Error("The playground is not ready.");
        return runtime.current.shot(pack, scene, command, signal, deadline);
      },
      async film(pack, scene, request, signal, onFrame) {
        await ready.current;
        if (!runtime.current) throw new Error("The playground is not ready.");
        return runtime.current.film(pack, scene, request, signal, onFrame);
      },
      playFilm(shot) {
        runtime.current?.playFilm(shot);
      },
      async playClips(pack, model, revisionId, signal) {
        await ready.current;
        if (!runtime.current) throw new Error("The viewport is not ready.");
        return runtime.current.playClips(pack, model, revisionId, signal);
      },
      async render(pack, scene, width, height, options) {
        await ready.current;
        if (!runtime.current) throw new Error("The viewport is not ready.");
        return runtime.current.render(pack, scene, width, height, options);
      },
    }),
    [],
  );

  // The renderer belongs to the pack, not the scene. All scene edits reconcile below.
  useEffect(() => {
    const host = mount.current;
    if (!host) return;
    let disposed = false;
    setError(null);
    const renderer = createRenderer();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute("aria-label", "3D viewport");
    host.appendChild(renderer.domElement);
    // A driver reset loses the device: say so and start the view again on a new one.
    watchDeviceLoss(renderer, () => {
      if (disposed) return;
      setError("The GPU was reset. Restarting the 3D view…");
      setRendererGeneration((generation) => generation + 1);
    });
    const start = () => {
      const first = initialState.current;
      const world = new THREE.Scene();
      const instancing = createViewportAssetInstancing(world);
      let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = new THREE.PerspectiveCamera(
        36,
        1,
        0.01,
        500,
      );
      const initialCamera: [number, number, number] =
        first.mode === "playground" ? first.scene.camera : [4, 3, 5];
      camera.position.set(...initialCamera);
      let cancelAgentCamera: (() => void) | undefined;
      const interruptCamera = () => {
        motions.delete("camera");
        cancelAgentCamera?.();
      };
      const navigation = createViewportNavigation(
        renderer.domElement,
        camera,
        (next) => {
          camera = next;
          editor.controls.camera = next;
        },
        setOrthographic,
        interruptCamera,
      );
      const controls = navigation.controls;
      setOrthographic(false);

      const environment = createViewportEnvironment(
        world,
        renderer,
        createAmbientEnvironment(renderer),
      );
      const hdris = createHdriCache(renderer, (packId, path) =>
        viewportHost().readAssetBytes(packId, path),
      );
      let hdriLoading = false;
      let appliedHdri = "";
      /** The render bench's synthetic scenes (viewport-render-bench-analytic.ts), traced like models. */
      const benchRoots = new Set<THREE.Object3D>();
      const tracing = (liveTraceEnabled() ? createViewportLiveTracing : createViewportPathTracing)(
        renderer,
        world,
        {
          *roots() {
            for (const asset of allAssets) yield asset.root;
            yield* environment.surfaces();
            yield* benchRoots;
          },
          standIns: () => instancing.batches(),
          backdrop: () => environment.backdrop(),
          lighting: () => environment.traceLighting(),
        },
        // OIDN is 1 MB of code and its weights; neither loads until a trace finishes.
        () => import("./viewport-denoise-oidn.ts").then((module) => module.oidn),
      );
      const postprocessing = createViewportPostprocessing(renderer, world, tracing);
      // Shaders compile in parallel with the other downloads, so objects appear without a stall.
      const assetLoader = createViewportAssetLoader(
        (packId, path) => viewportHost().readAssetBytes(packId, path),
        undefined,
        (template) => postprocessing.compile(template, camera),
      );
      const particles = createViewportParticles(world);
      // Heavy meshes far from the camera draw a simplified level (meshoptimizer).
      const levels = createLevelSelector();
      const localLights = createViewportLights(world);

      const placed = new Map<string, Asset>();
      const effects = viewportEffects(
        world,
        (id) => placed.get(id)?.root,
        () => invalidate(),
      );
      const pending = new Map<string, string>();
      // A scene that opens from empty holds its objects here, then reveals them together.
      const staged = new Map<string, Asset>();
      let staging = false;
      const loadErrors = new Map<string, string>();
      const allAssets = new Set<Asset>();
      // The scene's objects while the Model view shows.
      const parked = new Map<string, Asset>();
      let displayedModel: Asset | null = null;
      // The displayed model's clips play on its glTF scene, inside the appearance wrappers.
      let clipModel: { root: THREE.Object3D; player: ReturnType<typeof createClipPlayer> } | null =
        null;
      let clipPlaying = false;
      /** Whether the person started the playing clip, rather than an agent's playback queue. */
      let clipChosen = false;
      let resumeClip: { modelId: string; timeline: ClipTimeline } | null = null;
      let clipClock = 0;
      // The user's playback speed carries over to other clips, versions and models.
      let clipSpeed = 1;
      // Clips the agent's playback shows afterwards, one after another, before returning to rest.
      let clipQueue: string[] = [];
      let modelError: string | null = null;
      let modelWireframe: ReturnType<typeof createModelWireframeOverlay> | null = null;
      let showWireframe = settings.current.wireframe;
      let modelRig: ReturnType<typeof createModelRigOverlay> | null = null;
      let showRig = settings.current.rig;
      let modelPendingKey: string | null = null;
      let selectionHelpers: THREE.BoxHelper[] = [];
      let selectedIds: readonly string[] = [];
      let previousMode: Props["mode"] | null = null;
      let previousEnvironment = "";
      let previousCamera = "";
      // The Model view frames a model once; new versions of it keep the user's camera.
      let framedModelId: string | null = null;
      let requestedState = first;
      let previewing = false;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
      // An offscreen viewport is never on screen; it draws only when it captures.
      const viewportVisible = () =>
        !background && !document.hidden && host.clientWidth >= 2 && host.clientHeight >= 2;
      let renderScheduler: ReturnType<typeof createViewportRenderScheduler> | null = null;
      // Shadow maps and the still image's average only start over when something other
      // than the camera changed. Everything but the camera controls invalidates the scene.
      let frame: ReturnType<typeof createViewportFrame> | undefined;
      const invalidate = () => {
        frame?.invalidateScene();
        renderScheduler?.invalidate();
      };
      const invalidateView = () => renderScheduler?.invalidate();
      // Captures run one at a time, and the viewport's own frames wait for them.
      let capturePaused = false;
      const captures = createCaptureGate({
        pause: () => (capturePaused = true),
        resume: () => (capturePaused = false),
      });

      type Motion = {
        start: number;
        duration: number;
        update: (progress: number) => void;
        end?: () => void;
      };
      const motions = new Map<string, Motion>();
      const finishMotions = () => {
        for (const [key, motion] of motions) {
          motions.delete(key);
          motion.update(1);
          motion.end?.();
        }
      };
      const animate = (
        key: string,
        duration: number,
        easing: (progress: number) => number,
        update: (progress: number) => void,
        end?: () => void,
      ) => {
        if (duration === 0 || !viewportVisible()) {
          motions.delete(key);
          update(1);
          end?.();
          invalidate();
          return;
        }
        motions.set(key, {
          start: performance.now(),
          duration,
          update: (progress) => update(easing(progress)),
          ...(end ? { end } : {}),
        });
        invalidate();
      };
      const motionDuration = (spatial = true) => (reduceMotion.matches ? (spatial ? 0 : 120) : 220);

      const mounts = (o: SceneObject) => {
        const asset = placed.get(o.id);
        return asset ? assetLoader.spots(asset.content) : [];
      };
      const editor = createViewportTransform({
        findSnap(id, moving) {
          const asset = placed.get(id);
          if (asset)
            return nearestSpot(
              requestedState.scene.objects,
              mounts,
              moving,
              assetLoader.spots(asset.content),
              id,
            );
        },
        camera,
        canvas: renderer.domElement,
        world,
        onStart(ids) {
          interruptCamera();
          for (const id of ids) {
            motions.delete(`transform:${id}`);
            const asset = placed.get(id);
            if (asset) finishAppearance(asset);
          }
          invalidate();
        },
        onBusy(busy) {
          controls.enabled = !busy;
          invalidate();
        },
        onCommit: (changes) => onTransformRef.current(changes),
        onError: (cause) =>
          setError(cause instanceof Error ? cause.message : "Could not save the transform."),
      });
      const placement = createViewportPlacement(
        world,
        async (id) => {
          const model = requestedState.pack.models.find((model) => model.id === id);
          const revision = model && selectedRevision(model);
          if (!revision) throw new Error("This model has no 3D file.");
          return assetLoader.load(requestedState.pack.id, revision.path);
        },
        assetLoader.dispose,
        (cause) => setError(cause instanceof Error ? cause.message : "Could not load preview."),
      );
      editor.setMode(settings.current.tool);
      editor.setSnap(settings.current.snap);
      editor.controls.setSpace(settings.current.local ? "local" : "world");

      const finishAppearance = (asset: Asset) => {
        motions.delete(`asset:${asset.root.uuid}`);
        asset.appearance.visible = true;
        asset.appearance.scale.setScalar(1);
        asset.appearance.position.copy(asset.offset.position).negate();
        invalidate();
      };
      const updateModelWireframe = () => {
        if (modelWireframe) {
          modelWireframe.dispose();
          modelWireframe = null;
        }
        if (showWireframe && displayedModel && requestedState.mode === "model")
          modelWireframe = createModelWireframeOverlay(displayedModel.root, instancing);
        invalidate();
      };
      const updateModelRig = () => {
        modelRig?.dispose();
        modelRig = null;
        if (showRig && displayedModel && requestedState.mode === "model")
          modelRig = createModelRigOverlay(displayedModel.content, world);
        invalidate();
      };
      /** The film that plays in the Scene view. */
      let filmPreview: FilmPreview | null = null;
      /** Takes the scene's effects to where the film is; made once they have loaded. */
      let filmEffects: (() => void) | null = null;
      /** The seconds that particles are at while a film is drawn; the wall clock's otherwise. */
      let filmClock: number | null = null;
      /** Ends the recording of the film that plays. */
      let stopRecording: AbortController | null = null;
      const endFilm = () => {
        if (!filmPreview) return;
        filmPreview.film.restore();
        filmPreview = null;
        filmEffects = null;
        effects.film(null);
        timelineStore.set(null);
        setFilming(false);
        invalidate();
      };
      const filmOf = (shot: FilmRequest["shot"]): Film => {
        const { pack, scene } = requestedState;
        for (const asset of allAssets) finishAppearance(asset);
        return createFilm({
          shot,
          objects: scene.objects,
          placed: (id) => placed.get(id),
          nameOf: (id) => pack.models.find((item) => item.id === id)?.name ?? "model",
          aim(to) {
            navigation.setCamera(to, false);
            return camera;
          },
        });
      };
      /** Makes the scene's effects ready for a film of a shot. */
      const effectsFor = ({ film }: FilmRequest["shot"], format: FilmRequest["format"]) => {
        const { fps, count } = filmFrames(film, format, false);
        const filmed = effects.film({ seconds: count / fps, loop: film.loop === true });
        return filmed && { ...filmed, play: effects.play };
      };
      const publishClip = () => timelineStore.set(clipModel?.player.timeline() ?? null);
      const playClip = (name: string | null, repetitions?: number) => {
        if (!clipModel) return;
        clipModel.player.play(name, repetitions);
        // A clip keys expressions itself, and Rest means everything at rest.
        clearExpressions(clipModel.root);
        setActiveExpressions([]);
        clipPlaying = !!name;
        clipChosen = repetitions === undefined;
        clipClock = 0;
        setActiveClip(name);
        publishClip();
        invalidate();
      };
      const changeClip = (change: ClipChange) => {
        if (!clipModel) return;
        const { player } = clipModel;
        if (change.clip !== undefined) playClip(change.clip);
        if (change.next !== undefined || change.fade !== undefined)
          player.blend(
            change.next !== undefined ? change.next : player.timeline().next,
            change.fade,
          );
        if (change.blendStart !== undefined) player.setBlendStart(change.blendStart);
        if (change.loop !== undefined) player.setLoop(change.loop);
        if (change.speed !== undefined) player.setSpeed((clipSpeed = change.speed));
        if (change.ghosts !== undefined) player.setGhosts(change.ghosts);
        if (change.time !== undefined) player.seek(change.time);
        if (change.step !== undefined) player.step(change.step);
        if (change.playing !== undefined) player.setPlaying(change.playing);
        // Anything the user changes takes over from an agent's playback.
        clipQueue = [];
        clipChosen = true;
        clipPlaying = player.timeline().playing;
        clipClock = 0;
        publishClip();
        invalidate();
      };
      const changeExpression = (name: string, on: boolean) => {
        if (!displayedModel) return;
        if (clipModel?.player.timeline().clip) playClip(null);
        setExpression(displayedModel.root, name, on ? 1 : 0);
        setActiveExpressions((current) =>
          on ? [...current, name] : current.filter((item) => item !== name),
        );
        invalidate();
      };
      const removeAsset = (asset: Asset) => {
        if (asset === displayedModel) {
          setExpressions([]);
          setActiveExpressions([]);
        }
        if (asset === displayedModel && modelWireframe) {
          modelWireframe.dispose();
          modelWireframe = null;
        }
        if (asset === displayedModel) {
          modelRig?.dispose();
          modelRig = null;
          setRigged(false);
        }
        if (asset === displayedModel && clipModel) {
          // A new version of the model replaces this one; it picks up the clip the person
          // was playing or looking at, where it was. An agent's playback queue stops.
          const timeline = clipModel.player.timeline();
          resumeClip =
            clipChosen && timeline.clip && framedModelId
              ? { modelId: framedModelId, timeline }
              : null;
          clipModel.player.dispose();
          clipModel = null;
          clipPlaying = false;
          clipQueue = [];
          publishClip();
          setClips([]);
          setActiveClip(null);
        }
        hideAsset(asset);
        assetLoader.dispose(asset.root);
        invalidate();
      };
      const hideAsset = (asset: Asset) => {
        finishAppearance(asset);
        world.remove(asset.root);
        allAssets.delete(asset);
        levels.remove(asset.root);
        instancing.remove(asset.root);
      };
      /** Grow in after `delay` ms; the object stays out of sight until then. */
      const popIn = (asset: Asset, delay = 0, duration = 260) => {
        if (reduceMotion.matches) return;
        const total = delay + duration;
        const updateScale = (progress: number) => {
          const local = (progress * total - delay) / duration;
          asset.appearance.visible = local >= 0;
          setAppearanceScaleAtGround(
            asset.root,
            asset.appearance,
            asset.offset,
            asset.groundY,
            Math.max(0, local),
          );
        };
        updateScale(0);
        animate(
          `asset:${asset.root.uuid}`,
          total,
          (progress) => progress,
          updateScale,
          () => finishAppearance(asset),
        );
      };
      const makeAsset = (content: THREE.Group, key: string): Asset => {
        enableShadows(content);
        const { root, appearance, offset, groundY } = createAppearanceRoot(content);
        return { root, appearance, offset, content, groundY, key };
      };
      const showAsset = (asset: Asset) => {
        allAssets.add(asset);
        world.add(asset.root);
        levels.add(asset.root);
        invalidate();
      };

      const markers = new THREE.Group();
      const updateMarkers: Array<() => void> = [];
      const dot = new THREE.SphereGeometry(1, 12, 8);
      const blue = new THREE.MeshBasicMaterial({
        color: 0x32d6ff,
        depthTest: false,
        depthWrite: false,
        transparent: true,
      });
      world.add(markers);
      const disposeSelectionHelpers = () => {
        markers.clear();
        updateMarkers.length = 0;
        for (const helper of selectionHelpers) {
          world.remove(helper);
          helper.geometry.dispose();
          (helper.material as THREE.Material).dispose();
        }
        selectionHelpers = [];
      };
      const setSelection = (ids: readonly string[]) => {
        if (ids.length) endFilm();
        selectedIds = [...ids];
        disposeSelectionHelpers();
        // The gizmo moves every selected object, hidden ones too, as the inspector's
        // Centre and the agent's group edits do; it shows while any of them is visible.
        const loaded = ids.flatMap((id) => {
          const asset = placed.get(id);
          return asset ? [{ id, asset }] : [];
        });
        const shown = loaded.filter(({ asset }) => asset.root.visible);
        const editing = requestedState.mode === "playground" && !previewing && shown.length > 0;
        // Where the scene puts them, so the gizmo lands where an undo is taking them.
        const loadedIds = new Set(loaded.map(({ id }) => id));
        const center = selectionCenter(
          requestedState.scene.objects.filter((item) => loadedIds.has(item.id)),
        );
        editor.attach(editing ? loaded.map(({ asset }) => asset.root) : [], center);
        if (!previewing)
          for (const { asset } of shown) {
            const helper = new THREE.BoxHelper(asset.root, 0xdf7a4e);
            world.add(helper);
            selectionHelpers.push(helper);
            for (const spot of assetLoader.spots(asset.content)) {
              const marker = new THREE.Mesh(dot, blue);
              marker.renderOrder = 1000;
              updateMarkers.push(() => {
                marker.position.fromArray(spot.position).applyMatrix4(asset.root.matrixWorld);
                const height =
                  camera instanceof THREE.OrthographicCamera
                    ? (camera.top - camera.bottom) / camera.zoom
                    : 2 *
                      marker.position.distanceTo(camera.position) *
                      Math.tan((camera.fov * Math.PI) / 360);
                marker.scale.setScalar(
                  (height * 5) / Math.max(1, renderer.domElement.clientHeight),
                );
              });
              markers.add(marker);
            }
          }
        invalidate();
      };

      const animateTransform = (asset: Asset, item: SceneObject) => {
        const root = asset.root;
        // A scene saved elsewhere mid-drag leaves what the user is dragging where their pointer is.
        if (editor.holds(root)) return;
        const fromPosition = root.position.clone();
        const toPosition = new THREE.Vector3(...item.position);
        const fromRotation = root.quaternion.clone();
        const toRotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(...item.rotation));
        const fromScale = root.scale.x;
        const toScale = item.scale;
        if (
          fromPosition.distanceToSquared(toPosition) < 0.000001 &&
          fromRotation.angleTo(toRotation) < 0.0001 &&
          Math.abs(fromScale - toScale) < 0.0001
        )
          return;
        animate(`transform:${item.id}`, motionDuration(), easeInOut, (progress) => {
          root.position.lerpVectors(fromPosition, toPosition, progress);
          root.quaternion.slerpQuaternions(fromRotation, toRotation, progress);
          root.scale.setScalar(THREE.MathUtils.lerp(fromScale, toScale, progress));
        });
      };

      const animateCamera = (position: THREE.Vector3, target: THREE.Vector3) => {
        interruptCamera();
        const fromPosition = camera.position.clone();
        const fromTarget = controls.target.clone();
        animate("camera", motionDuration(), easeInOut, (progress) => {
          camera.position.lerpVectors(fromPosition, position, progress);
          controls.target.lerpVectors(fromTarget, target, progress);
          // An offscreen viewport draws no frames, so nothing else would turn the camera.
          controls.update();
        });
      };

      const animateAgentCamera = (
        from: PlaygroundCamera,
        to: PlaygroundCamera,
        signal?: AbortSignal,
      ): Promise<void> => {
        interruptCamera();
        signal?.throwIfAborted();
        return new Promise((resolve, reject) => {
          const finish = (error?: unknown) => {
            signal?.removeEventListener("abort", abort);
            cancelAgentCamera = undefined;
            if (error) reject(error);
            else resolve();
          };
          const abort = () => {
            motions.delete("camera");
            finish(signal?.reason ?? new Error("Camera movement cancelled."));
          };
          cancelAgentCamera = () =>
            finish(new Error("Camera movement interrupted by the user or a scene change."));
          signal?.addEventListener("abort", abort, { once: true });
          navigation.setCamera(interpolateCamera(from, to, 0), false);
          animate(
            "camera",
            motionDuration(),
            easeInOut,
            (progress) => {
              navigation.setCamera(interpolateCamera(from, to, progress), false);
            },
            () => finish(),
          );
        });
      };

      const updateEnvironment = (state: ViewState) => {
        const key = JSON.stringify([
          state.scene.background,
          state.scene.lighting,
          state.scene.ground,
          state.scene.environment,
          state.scene.terrain,
          state.scene.water,
          state.mode,
        ]);
        if (key === previousEnvironment) return;
        const firstEnvironment = !previousEnvironment;
        previousEnvironment = key;
        animate(
          "environment",
          firstEnvironment ? 0 : motionDuration(false),
          easeInOut,
          environment.transition(state.scene, state.mode),
        );
      };

      /**
       * The scene's HDRI, once loaded. The Model view uses it only when the scene asks,
       * and never as a backdrop, so models are judged on the neutral stage by default.
       */
      const updateHdri = (state: ViewState) => {
        const settings = state.scene.environment?.hdri;
        const wanted = settings && (state.mode === "playground" || settings.modelView);
        // Held while the scene uses it, in the Model view too, so going back to the
        // playground doesn't read, decode and filter the map again.
        const { loaded } = hdris.request(state.pack.id, settings?.path ?? null, hdriLoaded);
        const shown = wanted ? loaded : null;
        hdriLoading = !!wanted && !loaded && hdris.loading();
        const backdrop = state.mode === "playground" && settings?.background !== false;
        const key = shown && settings ? JSON.stringify([shown.key, settings, backdrop]) : "";
        if (key === appliedHdri) return;
        appliedHdri = key;
        environment.setHdri(shown, settings, backdrop);
      };
      const hdriLoaded = () => {
        if (disposed) return;
        updateHdri(requestedState);
        invalidate();
      };

      const update = (state: ViewState) => {
        if (state.pack.id !== requestedState.pack.id) {
          loadErrors.clear();
          pending.clear();
          discardStaged();
          previousCamera = "";
        }
        endFilm();
        requestedState = state;
        assetLoader.retainPack(
          state.pack.id,
          state.pack.models.flatMap((model) => selectedRevision(model)?.path ?? []),
        );
        invalidate();
        const wasInMode = previousMode === state.mode;
        const modeChanged = previousMode !== null && previousMode !== state.mode;
        previousMode = state.mode;
        if (modeChanged) renderScheduler?.drawAfterPaint();
        updateEnvironment(state);
        updateHdri(state);
        postprocessing.update(state.mode === "playground" ? state.scene.postprocessing : undefined);
        particles.update(state.scene, state.mode);
        effects.update(state.pack, state.mode === "playground" ? state.scene.effects : []);
        localLights.update(state.scene, state.mode);
        if (state.mode === "model") {
          setSelection([]);
          // Kept aside, shaders and all: building a large scene again each time the user comes
          // back from a model holds the page for half a second.
          for (const [id, asset] of placed) {
            placed.delete(id);
            motions.delete(`transform:${id}`);
            hideAsset(asset);
            parked.set(id, asset);
          }
          pending.clear();
          discardStaged();
          revealWhenReady();
          const revision = state.model && selectedRevision(state.model);
          const key = revision ? `${state.pack.id}:${revision.path}` : null;
          if (!key) modelPendingKey = null;
          if (displayedModel && displayedModel.key !== key) {
            removeAsset(displayedModel);
            displayedModel = null;
          }
          if (key && key !== modelPendingKey && displayedModel?.key !== key) {
            modelPendingKey = key;
            void assetLoader
              .load(state.pack.id, revision!.path)
              .then((root) => {
                if (
                  disposed ||
                  requestedState.mode !== "model" ||
                  modelPendingKey !== key ||
                  !requestedState.model ||
                  selectedRevision(requestedState.model)?.path !== revision!.path
                ) {
                  assetLoader.dispose(root);
                  return;
                }
                modelPendingKey = null;
                modelError = null;
                const box = new THREE.Box3().setFromObject(root);
                const center = box.getCenter(new THREE.Vector3());
                const size = box.getSize(new THREE.Vector3());
                root.position.sub(center);
                root.position.y += size.y / 2;
                const asset = makeAsset(root, key);
                showAsset(asset);
                displayedModel = asset;
                setExpressions(viewportExpressions(root));
                if (root.animations.length) {
                  clipModel = { root, player: createClipPlayer(root) };
                  clipModel.player.setSpeed(clipSpeed);
                  setClips(viewportClips(root));
                  const resume =
                    resumeClip?.modelId === state.model!.id ? resumeClip.timeline : null;
                  const has = (name: string | null) =>
                    root.animations.some((clip) => clip.name === name);
                  if (resume && has(resume.clip))
                    changeClip({
                      clip: resume.clip,
                      next: has(resume.next) ? resume.next : null,
                      fade: resume.fade,
                      blendStart: resume.blendStart,
                      loop: resume.loop,
                      ghosts: resume.ghosts,
                      time: resume.time,
                      playing: resume.playing,
                    });
                }
                resumeClip = null;
                updateModelWireframe();
                setRigged(hasRig(root));
                updateModelRig();
                if (wasInMode) popIn(asset);
                if (framedModelId !== state.model!.id) {
                  framedModelId = state.model!.id;
                  const extent = Math.max(size.x, size.y, size.z, 1);
                  animateCamera(
                    new THREE.Vector3(extent * 1.6, extent * 1.25, extent * 2.1),
                    new THREE.Vector3(0, size.y * 0.5, 0),
                  );
                }
                setError(null);
              })
              .catch((cause: unknown) => {
                if (!disposed && modelPendingKey === key) {
                  modelPendingKey = null;
                  modelError =
                    cause instanceof Error ? cause.message : "Could not load this model.";
                  setError(modelError);
                }
              });
          }
          return;
        }

        if (displayedModel) {
          removeAsset(displayedModel);
          displayedModel = null;
        }
        modelPendingKey = null;
        framedModelId = null;
        resumeClip = null;
        // Below, they meet the scene as it is now, like any object already placed.
        for (const [id, asset] of parked) {
          parked.delete(id);
          placed.set(id, asset);
          showAsset(asset);
        }
        const cameraKey = JSON.stringify([
          state.scene.camera,
          state.scene.cameraTarget,
          state.scene.cameraProjection,
          state.scene.cameraFov,
          state.scene.cameraViewHeight,
        ]);
        if (modeChanged || cameraKey !== previousCamera) {
          navigation.setCamera({
            projection: state.scene.cameraProjection ?? "perspective",
            fov: state.scene.cameraFov ?? 36,
            ...(state.scene.cameraViewHeight === undefined
              ? {}
              : { viewHeight: state.scene.cameraViewHeight }),
          });
          animateCamera(
            new THREE.Vector3(...state.scene.camera),
            new THREE.Vector3(...(state.scene.cameraTarget ?? [0, 0.7, 0])),
          );
        }
        previousCamera = cameraKey;

        const desired = new Map<string, { item: SceneObject; path: string; key: string }>();
        for (const item of state.scene.objects) {
          const entry = state.pack.models.find((candidate) => candidate.id === item.modelId);
          const revision = entry && selectedRevision(entry);
          if (revision)
            desired.set(item.id, {
              item,
              path: revision.path,
              key: `${state.pack.id}:${revision.path}${item.part ? "\0" + item.part : ""}`,
            });
        }
        for (const [id, key] of pending) {
          if (desired.get(id)?.key !== key) {
            pending.delete(id);
            discardStaged(id);
          }
        }
        for (const [id, asset] of placed) {
          const wanted = desired.get(id);
          if (wanted && asset.key === wanted.key) continue;
          placed.delete(id);
          motions.delete(`transform:${id}`);
          removeAsset(asset);
        }
        if (!staging && placed.size === 0 && pending.size === 0 && desired.size > 0) staging = true;
        for (const [id, { item, path, key }] of desired) {
          const existing = placed.get(id);
          if (existing) {
            existing.root.visible = item.hidden !== true;
            animateTransform(existing, item);
            if (recolor(existing, item)) invalidate();
            continue;
          }
          if (pending.get(id) === key) continue;
          loadErrors.delete(id);
          pending.set(id, key);
          void assetLoader
            .load(state.pack.id, path, item.part)
            .then((root) => {
              const current = requestedState;
              const currentItem = current.scene.objects.find((candidate) => candidate.id === id);
              const currentModel = current.pack.models.find(
                (candidate) => candidate.id === currentItem?.modelId,
              );
              if (
                disposed ||
                current.mode !== "playground" ||
                pending.get(id) !== key ||
                !currentItem ||
                !currentModel ||
                selectedRevision(currentModel)?.path !== path
              ) {
                assetLoader.dispose(root);
                return;
              }
              const asset = makeAsset(root, key);
              asset.root.traverse((child) => {
                child.userData.instanceId = id;
              });
              setError(null);
              if (staging) {
                staged.set(id, asset);
                revealWhenReady();
                return;
              }
              pending.delete(id);
              place(id, asset, currentItem);
              if (asset.root.visible && wasInMode) popIn(asset);
            })
            .catch((cause: unknown) => {
              if (!disposed && pending.get(id) === key) {
                pending.delete(id);
                loadErrors.set(
                  id,
                  cause instanceof Error ? cause.message : "Could not load this model.",
                );
                setError(cause instanceof Error ? cause.message : "Could not load this model.");
                revealWhenReady();
              }
            });
        }
        revealWhenReady();
        setSelection(selectedObjectIdsRef.current.filter((id) => desired.has(id)));
      };

      const recolor = (asset: Asset, item: SceneObject) => {
        const model = requestedState.pack.models.find((entry) => entry.id === item.modelId);
        const revision = model && selectedRevision(model);
        return applyInstanceColors(
          asset.root,
          item.colors,
          palettesFor(requestedState.pack.palettes, revision?.paletteId),
        );
      };
      const place = (id: string, asset: Asset, item: SceneObject) => {
        applyTransform(asset.root, item);
        recolor(asset, item);
        asset.groundY = setAppearanceGroundContact(asset.root, asset.appearance, asset.offset);
        asset.root.visible = item.hidden !== true;
        placed.set(id, asset);
        showAsset(asset);
        if (selectedIds.includes(id)) setSelection(selectedIds);
      };
      const discardStaged = (id?: string) => {
        for (const [key, asset] of staged) {
          if (id !== undefined && key !== id) continue;
          staged.delete(key);
          assetLoader.dispose(asset.root);
        }
        if (id === undefined) staging = false;
      };
      /** Once every held object is ready, grow them in as a ripple out from the camera target. */
      const revealWhenReady = () => {
        if (staging && staged.size < pending.size) {
          setLoading({ open: true, loaded: staged.size, total: pending.size });
          return;
        }
        // The count stays complete while the veil fades out.
        setLoading((current) =>
          current.open ? { open: false, loaded: current.total, total: current.total } : current,
        );
        if (!staging) return;
        staging = false;
        const center = controls.target;
        const distance = (item: SceneObject) =>
          new THREE.Vector3(...item.position).distanceToSquared(center);
        const ready = [...staged]
          .map(([id, asset]) => ({
            id,
            asset,
            item: requestedState.scene.objects.find((candidate) => candidate.id === id),
          }))
          .sort((a, b) => (a.item ? distance(a.item) : 0) - (b.item ? distance(b.item) : 0));
        staged.clear();
        const spread = Math.min(480, ready.length * 40);
        ready.forEach(({ id, asset, item }, index) => {
          pending.delete(id);
          if (!item) return assetLoader.dispose(asset.root);
          place(id, asset, item);
          if (asset.root.visible) popIn(asset, (spread * index) / ready.length, 360);
        });
      };

      function* assetRoots(): IterableIterator<THREE.Object3D> {
        for (const asset of allAssets) yield asset.root;
      }
      frame = createViewportFrame({
        renderer,
        world,
        camera: () => camera,
        postprocessing,
        levels,
        instancing,
        assetRoots,
        particles: {
          moving: () =>
            particles.moving() || (effects.moving() && filmPreview?.playing() !== false),
          tick: (time, height) => {
            particles.tick(time, height);
            effects.tick(time, camera);
          },
        },
        environment,
        gizmo: () => (editor.controls.object ? editor.helper : null),
        reduceMotion: () => filmClock === null && reduceMotion.matches,
        time: () => filmClock ?? performance.now() / 1000,
      });
      const { prepare, draw, drawStill } = frame;
      renderScheduler = createViewportRenderScheduler(
        (now) => {
          if (capturePaused) return;
          // Moving objects, clips and environment fades change more than the view.
          if (
            clipPlaying ||
            filmPreview?.playing() ||
            [...motions.keys()].some((key) => key !== "camera")
          )
            frame?.invalidateScene();
          for (const [key, motion] of motions) {
            const progress = Math.min((now - motion.start) / motion.duration, 1);
            motion.update(progress);
            if (progress >= 1) {
              motions.delete(key);
              motion.end?.();
            }
          }
          if (clipPlaying && clipModel) {
            const seconds = clipClock ? Math.min((now - clipClock) / 1000, 0.1) : 0;
            clipClock = now;
            clipPlaying = clipModel.player.update(seconds);
            if (!clipPlaying && clipQueue.length) {
              const [next, ...rest] = clipQueue;
              clipQueue = rest;
              if (next) playClip(next, 2);
              else playClip(null);
            }
            publishClip();
          }
          if (filmPreview) {
            filmPreview.advance(now);
            if (!filmEffects && !effects.pending()) {
              const filmed = effectsFor(filmPreview.film.shot, "webm");
              filmEffects = filmed ? previewEffects(filmPreview, filmed) : () => {};
            }
            filmEffects?.();
          }
          for (const helper of selectionHelpers) helper.update();
          for (const update of updateMarkers) update();
          controls.update();
          draw();
        },
        () =>
          frame!.activity({
            motions: motions.size,
            clipPlaying: clipPlaying || filmPreview?.playing() === true,
            tracing: tracing.active(),
          }),
        undefined,
        viewportVisible(),
      );
      const notifyCamera = () => cameraListeners.current.forEach((listener) => listener());
      // Whoever turns the camera during a film takes it over.
      const holdFilm = () => filmPreview?.pause();
      controls.addEventListener("start", holdFilm);
      controls.addEventListener("change", invalidateView);
      controls.addEventListener("change", notifyCamera);
      editor.controls.addEventListener("change", invalidate);
      reduceMotion.addEventListener("change", invalidate);
      const onVisibility = () => {
        const visible = viewportVisible();
        renderScheduler?.setVisible(visible);
        tracing.setVisible(visible);
        if (!visible) finishMotions();
      };
      document.addEventListener("visibilitychange", onVisibility);
      let canvasWidth = 0;
      let canvasHeight = 0;
      const resize = () => {
        const width = Math.round(host.clientWidth);
        const height = Math.round(host.clientHeight);
        if (width < 2 || height < 2) {
          onVisibility();
          return;
        }
        onVisibility();
        // A capture puts its own size back when it ends; a real resize waits for that.
        captures.whenIdle(() => {
          if (width === canvasWidth && height === canvasHeight) return;
          canvasWidth = width;
          canvasHeight = height;
          navigation.resize(width, height);
          renderer.setSize(width, height, false);
          invalidate();
        });
      };
      const observer = new ResizeObserver(resize);
      observer.observe(host);
      resize();
      const pointOnGround = (x: number, y: number): [number, number, number] => {
        const rect = renderer.domElement.getBoundingClientRect();
        const pointer = new THREE.Vector2(
          ((x - rect.left) / rect.width) * 2 - 1,
          -((y - rect.top) / rect.height) * 2 + 1,
        );
        const ray = new THREE.Raycaster();
        ray.setFromCamera(pointer, camera);
        const hit = ray.intersectObjects(environment.surfaces(), true)[0];
        return hit ? [hit.point.x, hit.point.y, hit.point.z] : [0, 0, 0];
      };
      const frameObjects = (all = false) => {
        if (editor.busy) return;
        const box = new THREE.Box3();
        const selected = selectedIds
          .map((id) => placed.get(id))
          .filter((asset) => asset?.root.visible)
          .map((asset) => asset!.root);
        // The model itself, without the ghosts posed around it.
        const roots = displayedModel
          ? [clipModel?.root ?? displayedModel.root]
          : !all && selected.length
            ? selected
            : [...placed.values()].filter((asset) => asset.root.visible).map((asset) => asset.root);
        for (const root of roots) box.expandByObject(root);
        if (!displayedModel && (all || !selected.length)) box.union(environment.bounds());
        navigation.frame(box);
      };
      const agentCommand = createViewportAgent({
        renderer,
        navigation,
        state: () => requestedState,
        objects: () => placed,
        environmentBounds: environment.bounds,
        animateCamera: animateAgentCamera,
        selected: () => selectedIds,
        pending: () => pending.size > 0 || hdriLoading || effects.pending(),
        // Agent captures wait for the path tracer, so they show the traced image.
        animating: () => motions.size > 0 || (viewportVisible() && tracing.settling()),
        readiness: () => ({
          pending: [...pending.keys(), ...(hdriLoading ? ["HDRI"] : [])],
          motions: [
            ...motions.keys(),
            ...(viewportVisible() && tracing.settling() ? ["path tracing"] : []),
          ],
          visible: viewportVisible(),
        }),
        busy: () => editor.busy,
        disposed: () => disposed,
        // A window the compositor isn't drawing gets no frames; the agent draws its own.
        flush: () => void renderScheduler?.flush(performance.now()),
        errors: () => loadErrors,
        capture: (width, height, options) =>
          runtime.current?.capture(width, height, options) ?? Promise.resolve(null),
        draw,
      });
      const playInThisLight: ViewportHandle["playClips"] = async (
        pack,
        model,
        revisionId,
        signal,
      ) => {
        const revision = selectedRevision(model);
        if (revision?.id !== revisionId)
          throw new Error("The model's selected version changed. Check the model again.");
        if (editor.busy) throw new Error("Finish the current transform first.");
        const key = `${pack.id}:${revision.path}`;
        update({ pack, mode: "model", model, scene: requestedState.scene });
        const deadline = performance.now() + 20_000;
        while (displayedModel?.key !== key || motions.size > 0) {
          signal?.throwIfAborted();
          renderScheduler?.flush(performance.now());
          if (disposed) throw new Error("The viewport was closed.");
          if (requestedState.mode !== "model" || requestedState.model?.id !== model.id)
            throw new Error("The Model view changed during playback. Try again.");
          if (modelError && !modelPendingKey)
            throw new Error(`Could not load the model: ${modelError}`);
          if (performance.now() >= deadline)
            throw new Error("The model did not finish loading in the viewport in time.");
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const shown = displayedModel;
        if (!clipModel || !shown) throw new Error("This version has no animation clips.");
        const { root, player } = clipModel;
        finishAppearance(shown);
        // Ghosts would show in the agent's frames.
        player.setGhosts(false);
        clipQueue = [];
        playClip(null);

        // Fit every pose of every clip in the frame.
        const bounds = new THREE.Box3();
        const includePose = () => {
          // Skinned points follow the bones' world matrices, which only a drawn frame refreshes.
          shown.root.updateMatrixWorld(true);
          bounds.union(new THREE.Box3().setFromObject(shown.root, true));
        };
        includePose();
        for (const clip of root.animations)
          for (let index = 0; index <= 8; index += 1) {
            player.pose(clip.name, (clip.duration * index) / 8);
            includePose();
          }
        player.play(null);
        const sphere = bounds.getBoundingSphere(new THREE.Sphere());
        const fov = 36;
        const distance = (sphere.radius / Math.sin(THREE.MathUtils.degToRad(fov / 2))) * 1.05;
        // Each clip gets a row from the front three-quarter view, then one from the side,
        // where a walk's stride, lean and lift read best. Models face +Z.
        const views = [
          { name: "three-quarter", direction: new THREE.Vector3(0.75, 0.45, 1).normalize() },
          { name: "side", direction: new THREE.Vector3(1, 0.12, 0).normalize() },
        ];
        const saved = navigation.getCamera();
        // Within the 8,000 px the review's model accepts, however many clips there are.
        const frameSize = Math.min(256, Math.floor(7680 / (root.animations.length * views.length)));
        const framesPerClip = 6;
        const sheet = document.createElement("canvas");
        sheet.width = frameSize * framesPerClip;
        sheet.height = frameSize * root.animations.length * views.length;
        const context = sheet.getContext("2d");
        if (!context) throw new Error("Could not draw the clip frames.");
        context.font = "600 15px system-ui, sans-serif";
        // Drawn over the finished frames, last first, so a long first label stays readable.
        const labels: Array<{ text: string; x: number; y: number }> = [];
        const frames: Array<{ image: Promise<ImageBitmap>; x: number; y: number }> = [];
        let played;
        try {
          played = playClipsThrough(root, player, framesPerClip, (clip, index, time) => {
            const x = index * frameSize;
            views.forEach((view, row) => {
              const y = (clip * views.length + row) * frameSize;
              navigation.setCamera(
                {
                  projection: "perspective",
                  fov,
                  target: sphere.center.toArray(),
                  position: sphere.center
                    .clone()
                    .addScaledVector(view.direction, distance)
                    .toArray(),
                },
                false,
              );
              withViewportSize(renderer, navigation, frameSize, frameSize, () => {
                frame?.invalidateScene();
                drawStill();
                frames.push({ image: canvasFrame(renderer), x, y });
              });
              labels.push({
                text: `${index === 0 ? `${root.animations[clip]!.name}, ${view.name}, ` : ""}${time.toFixed(2)} s`,
                x,
                y,
              });
            });
          });
        } finally {
          navigation.setCamera(saved, false);
          draw();
        }
        const images = await Promise.all(frames.map(({ image }) => image));
        for (const [index, { x, y }] of frames.entries()) {
          context.drawImage(images[index]!, x, y);
          images[index]!.close();
        }
        for (const { text, x, y } of labels.reverse()) {
          context.fillStyle = "rgba(0, 0, 0, 0.55)";
          context.fillRect(x + 6, y + 6, context.measureText(text).width + 12, 22);
          context.fillStyle = "#fff";
          context.fillText(text, x + 12, y + 22);
        }
        // Then the person watching sees each clip play: looping ones twice.
        clipQueue = [...root.animations.slice(1).map((clip) => clip.name), ""];
        playClip(root.animations[0]!.name, 2);
        return {
          packId: pack.id,
          modelId: model.id,
          revisionId,
          clips: played,
          framesPerClip,
          views: views.map((view) => view.name),
          frameSize,
          width: sheet.width,
          height: sheet.height,
          base64: sheet.toDataURL("image/png").split(",")[1] ?? "",
        };
      };
      /** Takes what only the editor shows out of a picture; returns what puts it back. */
      const hideHelpers = () => {
        const hidden: THREE.Object3D[] = [markers, editor.helper, ...selectionHelpers];
        if (placement.root) hidden.push(placement.root);
        const before = hidden.map((object) => object.visible);
        for (const object of hidden) object.visible = false;
        return () => hidden.forEach((object, index) => (object.visible = before[index]!));
      };
      const film: ViewportHandle["film"] = async (
        pack,
        scene,
        { shot, format },
        signal,
        onFrame,
      ) => {
        signal?.throwIfAborted();
        if (editor.busy) throw new Error("Finish the current transform first.");
        update({ pack, scene, mode: "playground", model: undefined });
        await agentCommand.ready(pack.id, scene.id, signal, Infinity, 5 * 60_000);
        return captures.run(async () => {
          assertDevice(renderer);
          const film = filmOf(shot);
          const showHelpers = hideHelpers();
          const own = navigation.getCamera();
          const reader = frameReader(renderer);
          const { position, target } = shot.camera;
          const distance = new THREE.Vector3(...position).distanceTo(new THREE.Vector3(...target));
          const shadows = environment.shadeAround(Math.min(distance * 3, 60));
          const filmed = effectsFor(shot, format);
          for (const note of filmed?.notes ?? []) film.notes.add(note);
          try {
            return await withViewportSizeAsync(renderer, navigation, shot.width, shot.height, () =>
              shootFilm({
                film,
                format,
                fades: particles.moving() || filmed?.joins === false,
                effects: filmed ?? undefined,
                signal,
                onFrame,
                async draw(clock, onto) {
                  if (disposed || requestedState.scene !== scene)
                    throw new Error("The scene changed while it was filmed. Film it again.");
                  assertDevice(renderer);
                  filmClock = clock;
                  shadows.move(controls.target.toArray());
                  frame!.invalidateScene();
                  drawStill();
                  await reader.draw(onto, shot.width, shot.height);
                },
              }),
            );
          } finally {
            reader.dispose();
            shadows.restore();
            filmClock = null;
            effects.film(null);
            showHelpers();
            film.restore();
            navigation.setCamera(own, false);
            invalidate();
          }
        });
      };
      const playFilm = (shot: FilmRequest["shot"]) => {
        if (requestedState.mode !== "playground") return;
        onPickRef.current(null, false);
        endFilm();
        finishMotions();
        filmPreview = createFilmPreview(filmOf(shot), (timeline) => timelineStore.set(timeline));
        setFilming(true);
        invalidate();
      };
      const recordFilm = async (): Promise<Blob> => {
        if (!filmPreview) throw new Error("Choose a shot with a film first.");
        const { shot } = filmPreview.film;
        const before = requestedState;
        const timeline = timelineStore.get()!;
        const stop = (stopRecording = new AbortController());
        // As every picture of a shot: without the editing grid.
        const scene = shotScene(before.scene, {});
        try {
          const recording = film(
            before.pack,
            scene,
            { shot, format: "webm" },
            stop.signal,
            (done, total) =>
              timelineStore.set({
                ...timeline,
                playing: false,
                time: (done / total) * timeline.length,
              }),
          );
          // Showing the scene without its grid ended the preview; the timeline stays, to show how far it is.
          timelineStore.set({ ...timeline, playing: false, time: 0 });
          setFilming(true);
          const { file } = await recording;
          if (!file) throw new Error("The film came out empty.");
          return file;
        } finally {
          stopRecording = null;
          timelineStore.set(null);
          setFilming(false);
          if (!disposed && requestedState.scene === scene) {
            update(before);
            if (stop.signal.aborted) navigation.setCamera(filmCamera(shot, 0), false);
            else {
              playFilm(shot);
              const { time, loop, speed, playing } = timeline;
              filmPreview?.change({ time, loop, speed, playing });
            }
          }
        }
      };
      const playClipsForAgent: ViewportHandle["playClips"] = async (...playback) => {
        // Judged in the same plain light in every pack: a scene's warm or dim one colours the frames.
        const own = requestedState.scene;
        const { environment: _light, ...unlit } = own;
        const neutral: PlaygroundScene = { ...unlit, background: "cream", lighting: "studio" };
        update({ ...requestedState, scene: neutral });
        try {
          return await playInThisLight(...playback);
        } finally {
          if (!disposed && requestedState.scene === neutral)
            update({ ...requestedState, scene: own });
        }
      };
      const recordClip = () =>
        captures.run(async () => {
          if (!clipModel) throw new Error("This model has no clips.");
          if (editor.busy) throw new Error("Finish the current transform first.");
          const { player } = clipModel;
          const before = player.timeline();
          if (!before.clip) throw new Error("Choose a clip to export.");
          player.setPlaying(false);
          clipPlaying = false;
          clipQueue = [];
          // Ghosts are for scrubbing, not for the video.
          if (before.ghosts) player.setGhosts(false);
          const size = renderer.getDrawingBufferSize(new THREE.Vector2());
          try {
            return await recordVideo({
              width: size.x,
              height: size.y,
              fps: before.fps,
              times: clipVideoTimes(before),
              draw(time) {
                player.seek(time);
                frame?.invalidateScene();
                drawStill();
                return renderer.domElement;
              },
            });
          } finally {
            if (before.ghosts) player.setGhosts(true);
            player.seek(before.time);
            if (before.playing) player.setPlaying(true);
            clipPlaying = before.playing;
            clipClock = 0;
            publishClip();
            invalidate();
          }
        });
      runtime.current = {
        renderer,
        playClips: playClipsForAgent,
        clip: changeClip,
        recordClip,
        film,
        playFilm(shot) {
          try {
            playFilm(shot);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not play the film.");
          }
        },
        changeFilm(change) {
          if (change) filmPreview?.change(change);
          else {
            stopRecording?.abort();
            // Back to what the film starts on, which its last view may be far from.
            if (filmPreview?.following())
              navigation.setCamera(filmCamera(filmPreview.film.shot, 0), false);
            endFilm();
          }
          invalidate();
        },
        recordFilm,
        expression: changeExpression,
        async playground(pack, scene, command, signal, deadline) {
          signal?.throwIfAborted();
          if (editor.busy)
            throw new Error("Finish the current transform before the agent uses the playground.");
          update({ pack, scene, mode: "playground", model: undefined });
          return agentCommand(pack.id, scene.id, command, signal, deadline);
        },
        async shot(pack, scene, command, signal, deadline) {
          signal?.throwIfAborted();
          if (editor.busy)
            throw new Error("Finish the current transform before the agent uses the playground.");
          update({ pack, scene, mode: "playground", model: undefined });
          return agentCommand.shot(pack.id, scene.id, command, signal, deadline);
        },
        look(to) {
          // A move someone starts during it takes over.
          void animateAgentCamera(navigation.getCamera(), to).catch(() => undefined);
        },
        async render(pack, scene, width, height, options) {
          options?.signal?.throwIfAborted();
          update({ pack, scene, mode: "playground", model: undefined });
          // Straight to the saved camera: nobody watches the move.
          navigation.setCamera(sceneCamera(scene));
          return agentCommand.render(pack.id, scene.id, width, height, options);
        },
        draw,
        pointOnGround,
        setSelection,
        update,
        setTool: (mode) => {
          editor.setMode(mode);
          invalidate();
        },
        setSnap: (enabled) => {
          editor.setSnap(enabled);
          invalidate();
        },
        setLocal: (enabled) => {
          editor.controls.setSpace(enabled ? "local" : "world");
          invalidate();
        },
        setWireframe: (enabled) => {
          if (showWireframe === enabled) return;
          showWireframe = enabled;
          updateModelWireframe();
        },
        setRig: (enabled) => {
          if (showRig === enabled) return;
          showRig = enabled;
          updateModelRig();
        },
        frame: frameObjects,
        groundedPosition(id) {
          const asset = placed.get(id);
          if (!asset) return null;
          finishAppearance(asset);
          const box = assetWorldBounds(asset.root);
          if (box.isEmpty()) return null;
          const p = asset.root.position;
          const height = groundSurfaceHeightAt(requestedState.scene.terrain, p.x, p.z);
          return [p.x, p.y + height - box.min.y, p.z];
        },
        async footprints(modelIds) {
          const result = new Map<string, ModelFootprint>();
          const { pack } = requestedState;
          for (const id of new Set(modelIds)) {
            const model = pack.models.find((item) => item.id === id);
            const revision = model && selectedRevision(model);
            if (!revision) continue;
            const root = await assetLoader.load(pack.id, revision.path);
            try {
              const box = new THREE.Box3().setFromObject(root);
              result.set(
                id,
                box.isEmpty()
                  ? { width: 1, depth: 1, centerX: 0, centerZ: 0, bottom: 0 }
                  : {
                      width: box.max.x - box.min.x,
                      depth: box.max.z - box.min.z,
                      centerX: (box.min.x + box.max.x) / 2,
                      centerZ: (box.min.z + box.max.z) / 2,
                      bottom: -box.min.y,
                      box: { min: box.min.toArray(), max: box.max.toArray() },
                    },
              );
            } finally {
              assetLoader.dispose(root);
            }
          }
          return result;
        },
        focusDistance(id) {
          const asset = placed.get(id);
          if (!asset?.root.visible) return null;
          finishAppearance(asset);
          const box = new THREE.Box3().setFromObject(asset.root);
          if (box.isEmpty()) return null;
          return cameraFocusDistance(navigation.getCamera(), {
            min: box.min.toArray(),
            max: box.max.toArray(),
          });
        },
        preview: (id) => {
          previewing = !!id;
          setSelection(selectedObjectIdsRef.current);
          if (id) void placement.start(id).then(invalidate);
          else placement.clear();
          invalidate();
        },
        movePreview(x, y, snapping) {
          const rect = renderer.domElement.getBoundingClientRect();
          const ray = new THREE.Raycaster();
          ray.setFromCamera(
            new THREE.Vector2(
              ((x - rect.left) / rect.width) * 2 - 1,
              -((y - rect.top) / rect.height) * 2 + 1,
            ),
            camera,
          );
          const surfaces = [
            ...[...placed.values()]
              .filter((asset) => asset.root.visible)
              .map((asset) => asset.root),
            ...environment.surfaces(),
          ];
          let point = ray.intersectObjects(surfaces, true)[0]?.point;
          if (point && snapping) {
            point.x = Math.round(point.x * 4) / 4;
            point.z = Math.round(point.z * 4) / 4;
            const down = new THREE.Raycaster(
              new THREE.Vector3(point.x, point.y + 100, point.z),
              new THREE.Vector3(0, -1, 0),
            );
            point = down.intersectObjects(surfaces, true)[0]?.point;
          }
          const valid = point && point.distanceTo(camera.position) < 200;
          const mount =
            valid && snapping && placement.root
              ? nearestSpot(
                  requestedState.scene.objects,
                  mounts,
                  { position: point.toArray(), rotation: [0, 0, 0], scale: 1 },
                  assetLoader.spots(placement.root),
                )
              : undefined;
          placement.move(valid ? [point.x, point.y, point.z] : null, mount);
          invalidate();
          return !!valid;
        },
        hidePreview: () => {
          placement.move(null);
          invalidate();
        },
        placePreview: async () => ({ snap: placement.snap, position: await placement.position() }),
        view: navigation.view,
        toggleProjection: navigation.toggleProjection,
        camera: navigation.getCamera,
        probe(points) {
          const { pack, scene, model } = requestedState;
          const roots =
            requestedState.mode === "model"
              ? displayedModel
                ? [displayedModel.root]
                : []
              : [...placed.values()]
                  .filter((asset) => asset.root.visible)
                  .map((asset) => asset.root);
          const probeRay = new THREE.Raycaster();
          return points.map(([x, y]) => {
            probeRay.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), camera);
            // Meshes only: the wireframe overlay, ghosts and helpers are not parts of the model.
            const hit = probeRay
              .intersectObjects(roots, true)
              .find(
                (candidate) => candidate.object instanceof THREE.Mesh && !isGhost(candidate.object),
              );
            if (!hit) return null;
            const instanceId = hit.object.userData.instanceId as string | undefined;
            const modelId = scene.objects.find((item) => item.id === instanceId)?.modelId;
            const name =
              (instanceId ? pack.models.find((item) => item.id === modelId) : model)?.name ??
              "Model";
            return { ...(instanceId ? { instanceId } : {}), name, part: hit.object.name };
          });
        },
        capture(width, height, options: Omit<CaptureOptions, "size"> = {}) {
          if (width !== undefined || height !== undefined) checkSize(width, height);
          const size =
            width !== undefined && height !== undefined ? ([width, height] as const) : null;
          return captures.run(async () => {
            if (disposed) return null;
            assertDevice(renderer);
            for (const asset of allAssets) finishAppearance(asset);
            const showHelpers = hideHelpers();
            frame!.invalidateScene();
            let image: string | null;
            try {
              // The tracer gathers its samples at the capture's size off the canvas, so
              // the viewport keeps showing its last frame for however long that takes.
              const canvas = renderer.getSize(new THREE.Vector2());
              if (size) navigation.resize(...size);
              try {
                // Full detail everywhere, for the tracer as well as raster.
                prepare(true);
                // Offscreen, an agent's previews are raster; its final captures trace.
                if (!background || options.final)
                  await tracing.converge(camera, {
                    ...options,
                    ...(size ? { size: [...size] } : {}),
                  });
              } finally {
                if (size) navigation.resize(canvas.x, canvas.y);
              }
              options.signal?.throwIfAborted();
              // The canvas only takes the capture's size within this one task, which draws
              // the viewport again below before the page can show it.
              image = withViewportSize(renderer, navigation, width, height, () => {
                drawStill();
                return canvasSnapshot(renderer).split(",")[1] ?? null;
              });
            } finally {
              tracing.endCapture();
              showHelpers();
              frame!.invalidateScene();
              // Offscreen, nobody sees the canvas between captures.
              if (!disposed && !background) draw();
              // The capture reset the trace and the average; keep frames coming until they settle.
              renderScheduler?.invalidate();
            }
            // A device lost during the capture leaves a blank image; never pass it off as one.
            await gpuIdle(renderer);
            assertDevice(renderer);
            return image;
          });
        },
      };
      update(first);
      setSelection(selectedObjectIdsRef.current);
      const removeRenderBench = background
        ? () => {}
        : installRenderBench({
            renderer,
            navigation,
            camera: () => camera,
            tracing,
            world,
            roots: benchRoots,
            stage: () => environment.surfaces(),
            state: () => requestedState,
            show: update,
            loaded: () =>
              pending.size === 0 &&
              !staging &&
              !hdriLoading &&
              motions.size === 0 &&
              (requestedState.mode !== "model" || (!!displayedModel && !modelPendingKey)),
            flush: () => void renderScheduler?.flush(performance.now()),
            capture: (width, height, options) =>
              runtime.current?.capture(width, height, options) ?? Promise.resolve(null),
            exclusive: (task) => captures.run(task),
            draw,
            invalidate,
            idle: () => !postprocessing.accumulating() && motions.size === 0,
            selected: () => selectedIds,
            setSelection,
          });

      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let pointerStart: { x: number; y: number; id: number } | null = null;
      let dragged = false;
      const pointerDown = (event: PointerEvent) => {
        editor.setSnap(settings.current.snap || event.ctrlKey || event.metaKey);
        if (event.button === 2 && editor.cancel()) {
          event.stopImmediatePropagation();
          return;
        }
        // Finish a prior inspector/undo transition before TransformControls captures its start.
        if (event.button === 0 && !editor.busy) {
          let finished = false;
          for (const id of selectedIds) {
            const asset = placed.get(id);
            const item = requestedState.scene.objects.find((item) => item.id === id);
            if (asset && item && motions.has(`transform:${id}`)) {
              motions.delete(`transform:${id}`);
              applyTransform(asset.root, item);
              asset.root.updateMatrixWorld(true);
              finished = true;
            }
          }
          if (finished) {
            setSelection(selectedIds);
            invalidate();
          }
        }
        pointerStart =
          event.button === 0 ? { x: event.clientX, y: event.clientY, id: event.pointerId } : null;
        dragged = false;
      };
      const pointerMove = (event: PointerEvent) => {
        if (
          pointerStart &&
          Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 4
        )
          dragged = true;
      };
      const click = (event: PointerEvent) => {
        const start = pointerStart;
        pointerStart = null;
        if (
          event.button !== 0 ||
          !start ||
          start.id !== event.pointerId ||
          dragged ||
          editor.consumed ||
          editor.busy ||
          requestedState.mode !== "playground"
        )
          return;
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.set(
          ((event.clientX - rect.left) / rect.width) * 2 - 1,
          -((event.clientY - rect.top) / rect.height) * 2 + 1,
        );
        raycaster.setFromCamera(pointer, camera);
        const hit = raycaster.intersectObjects(
          [...placed.values()].filter((asset) => asset.root.visible).map((asset) => asset.root),
          true,
        )[0];
        onPickRef.current(
          (hit?.object.userData.instanceId as string | undefined) ?? null,
          event.ctrlKey || event.metaKey || event.shiftKey,
        );
      };
      const keyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape" && editor.cancel()) {
          event.preventDefault();
          return;
        }
        if (event.key === "Escape" && requestedState.mode === "playground" && selectedIds.length) {
          event.preventDefault();
          onPickRef.current(null, false);
          return;
        }
        // On the scrubber, Home and End move to the clip's start and end, not the camera.
        if (
          (event.key === "Home" || event.key === "End") &&
          event.target instanceof HTMLInputElement &&
          event.target.type === "range"
        )
          return;
        // The arrows step the clip a frame at a time, held down too.
        if (
          (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
          (filmPreview || (requestedState.mode === "model" && clipModel?.player.timeline().clip)) &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !isTyping(event.target)
        ) {
          event.preventDefault();
          const step = event.key === "ArrowLeft" ? -1 : 1;
          if (filmPreview) filmPreview.change({ step });
          else changeClip({ step });
          invalidate();
          return;
        }
        editor.setSnap(settings.current.snap || event.ctrlKey || event.metaKey);
        if (editor.busy || previewing || event.altKey || event.repeat) return;
        const opposite = event.ctrlKey || event.metaKey;
        if (requestedState.mode === "playground" && opposite && event.key.toLowerCase() === "z") {
          event.preventDefault();
          if (event.shiftKey) {
            if (actions.current.canRedo) actions.current.onRedo();
          } else if (actions.current.canUndo) actions.current.onUndo();
          return;
        }
        if (requestedState.mode === "playground" && selectedIds.length && event.key === "Delete") {
          event.preventDefault();
          actions.current.onDelete();
          return;
        }
        const views: Record<string, StandardView> = {
          Numpad1: "front",
          Numpad3: "right",
          Numpad7: "top",
        };
        if (views[event.code]) navigation.view(views[event.code]!, opposite);
        else if (opposite) return;
        else if (event.code === "Numpad5") navigation.toggleProjection();
        else if (event.code === "NumpadDecimal" || event.key.toLowerCase() === "f") frameObjects();
        else if (event.key === "Home") frameObjects(true);
        else if (
          requestedState.mode === "playground" &&
          selectedIds.length &&
          ["g", "r", "s"].includes(event.key.toLowerCase())
        ) {
          const modes = { g: "translate", r: "rotate", s: "scale" } as const;
          const next = modes[event.key.toLowerCase() as keyof typeof modes];
          editor.setMode(next);
          setTool(next);
        } else return;
        event.preventDefault();
      };
      const doubleClick = () => frameObjects();
      const keyUp = (event: KeyboardEvent) =>
        editor.setSnap(settings.current.snap || event.ctrlKey || event.metaKey);
      const blur = () => editor.setSnap(settings.current.snap);
      renderer.domElement.addEventListener("pointerdown", pointerDown, true);
      renderer.domElement.addEventListener("pointermove", pointerMove);
      renderer.domElement.addEventListener("pointerup", click);
      renderer.domElement.addEventListener("dblclick", doubleClick);
      host.parentElement?.addEventListener("keydown", keyDown);
      window.addEventListener("keyup", keyUp);
      window.addEventListener("blur", blur);
      return () => {
        removeRenderBench();
        interruptCamera();
        renderScheduler?.dispose();
        observer.disconnect();
        placement.clear();
        editor.dispose();
        navigation.dispose();
        controls.removeEventListener("start", holdFilm);
        controls.removeEventListener("change", invalidateView);
        controls.removeEventListener("change", notifyCamera);
        editor.controls.removeEventListener("change", invalidate);
        reduceMotion.removeEventListener("change", invalidate);
        document.removeEventListener("visibilitychange", onVisibility);
        renderer.domElement.removeEventListener("pointerdown", pointerDown, true);
        renderer.domElement.removeEventListener("pointermove", pointerMove);
        renderer.domElement.removeEventListener("pointerup", click);
        renderer.domElement.removeEventListener("dblclick", doubleClick);
        host.parentElement?.removeEventListener("keydown", keyDown);
        window.removeEventListener("keyup", keyUp);
        window.removeEventListener("blur", blur);
        disposeSelectionHelpers();
        instancing.dispose();
        modelWireframe?.dispose();
        modelRig?.dispose();
        dot.dispose();
        blue.dispose();
        for (const asset of allAssets) assetLoader.dispose(asset.root);
        for (const asset of parked.values()) assetLoader.dispose(asset.root);
        for (const asset of staged.values()) assetLoader.dispose(asset.root);
        assetLoader.destroy();
        environment.dispose();
        hdris.dispose();
        particles.dispose();
        effects.dispose();
        localLights.dispose();
        postprocessing.dispose();
        tracing.dispose();
        runtime.current = null;
        // A restarted viewport loads the model and its clips again.
        timelineStore.set(null);
        setFilming(false);
        setClips([]);
        setActiveClip(null);
        setExpressions([]);
        setActiveExpressions([]);
        setRigged(false);
      };
    };
    const started = startRenderer(renderer, start, setError);
    ready.current = started.ready;
    return () => {
      disposed = true;
      started.dispose();
      runtime.current = null;
      // A renderer still starting is released by startRenderer once it has a device.
      void renderer.dispose();
      renderer.domElement.remove();
    };
    // The studio's renderer belongs to its pack; the offscreen one serves them all.
  }, [background ? "background" : pack.id, rendererGeneration]);

  useEffect(() => {
    runtime.current?.update({ pack, mode, model, scene: savedScene });
  }, [pack.id, modelAssetPath, modelAssetsKey, mode, sceneKey]);

  const supportedDrag = (types: readonly string[]): "model" | "file" | null => {
    if (types.includes("application/x-catkit-model")) return "model";
    return types.includes("Files") ? "file" : null;
  };

  const exportVideo = async (label: string, record: (current: Runtime) => Promise<Blob>) => {
    if (!runtime.current || clipVideo?.recording) return;
    setClipVideo({ recording: true });
    try {
      const video = await record(runtime.current);
      const saved = await window.catkit.saveVideo(new Uint8Array(await video.arrayBuffer()), label);
      setClipVideo(saved ? { recording: false, saved } : null);
      if (saved) setTimeout(() => setClipVideo((now) => (now?.saved === saved ? null : now)), 6000);
    } catch (cause) {
      setClipVideo(null);
      if (cause instanceof Error && cause.name === "AbortError") return;
      setError(cause instanceof Error ? cause.message : "Could not export the video.");
    }
  };

  return (
    <div
      className="viewport"
      onDragEnter={(event) => {
        const kind = supportedDrag(event.dataTransfer.types);
        if (!kind) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDropKind(kind);
      }}
      onDragOver={(event) => {
        const kind = supportedDrag(event.dataTransfer.types);
        if (!kind) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        if (dropKind !== kind) setDropKind(kind);
        if (kind === "model" && draggingModelId) {
          const valid =
            runtime.current?.movePreview(
              event.clientX,
              event.clientY,
              snap || event.ctrlKey || event.metaKey,
            ) ?? false;
          setValidPlacement(valid);
          event.dataTransfer.dropEffect = valid ? "copy" : "none";
        }
      }}
      onDragLeave={(event) => {
        if (!supportedDrag(event.dataTransfer.types)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) {
          setDropKind(null);
          runtime.current?.hidePreview();
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        dragDepth.current = 0;
        setDropKind(null);
        const modelId = event.dataTransfer.getData("application/x-catkit-model");
        if (modelId && draggingModelId) {
          const pending = runtime.current?.placePreview();
          runtime.current?.hidePreview();
          void pending
            ?.then(({ position, snap }) => {
              if (position) onDropModel(modelId, position, snap);
            })
            .catch((cause: unknown) =>
              setError(cause instanceof Error ? cause.message : "Could not place model."),
            );
        } else if (modelId)
          onDropModel(
            modelId,
            runtime.current?.pointOnGround(event.clientX, event.clientY) ?? [0, 0, 0],
          );
        else if (event.dataTransfer.files[0]) onDropFile(event.dataTransfer.files[0]);
      }}
    >
      <div className="viewport-canvas" ref={mount} />
      <div
        className={`viewport-loading${loading.open ? " is-open" : ""}`}
        role="status"
        aria-hidden={!loading.open}
      >
        <strong>{savedScene.name}</strong>
        <div className="viewport-loading-bar">
          <span
            style={{ transform: `scaleX(${loading.total ? loading.loaded / loading.total : 0})` }}
          />
        </div>
        <small>
          {loading.loaded} of {loading.total} {loading.total === 1 ? "object" : "objects"}
        </small>
      </div>
      {children}
      <ViewportToolbar
        editing={mode === "playground"}
        hasModel={!!model?.selectedRevisionId}
        wireframe={wireframe}
        rig={rig}
        rigged={rigged}
        selected={savedScene.objects.some((item) => selectedObjectIds.includes(item.id))}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={onUndo}
        onRedo={onRedo}
        mode={tool}
        snap={snap}
        local={local}
        orthographic={orthographic}
        camera={cameraPose}
        onCameraChange={onCameraChange}
        onMode={(next) => {
          setTool(next);
          runtime.current?.renderer.domElement.focus();
        }}
        onSnap={() => setSnap(!snap)}
        onLocal={() => setLocal(!local)}
        onFrame={(all) => runtime.current?.frame(all)}
        onView={(view, opposite) => runtime.current?.view(view, opposite)}
        onProjection={() => runtime.current?.toggleProjection()}
        onWireframe={() => setWireframe((current) => !current)}
        onRig={() => setRig((current) => !current)}
        cameraMenu={cameraMenu}
      />
      {mode === "model" && (clips.length > 0 || expressions.length > 0) && (
        <div className="viewport-clip-dock">
          {expressions.length > 0 && (
            <div className="viewport-clips" role="group" aria-label="Expressions">
              <span className="viewport-expressions-label">Expressions</span>
              {expressions.map((name) => {
                const on = activeExpressions.includes(name);
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={on}
                    title={`${on ? "Hide" : "Show"} ${name} at full weight`}
                    onClick={() => runtime.current?.expression(name, !on)}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          )}
          {clips.length > 0 && (
            <div className="viewport-clips" role="group" aria-label="Animation clips">
              <button
                type="button"
                aria-pressed={activeClip === null && activeExpressions.length === 0}
                onClick={() => runtime.current?.clip({ clip: null })}
              >
                Rest
              </button>
              {clips.map((clip) => (
                <button
                  key={clip.name}
                  type="button"
                  aria-pressed={activeClip === clip.name}
                  title={`${clip.loop ? "Loops" : "Plays once"} · ${clip.seconds.toFixed(2)} s${clip.rootTravel ? ` · root motion ${clip.rootTravel.toFixed(2)} m` : ""}`}
                  onClick={() => runtime.current?.clip({ clip: clip.name })}
                >
                  {clip.loop && <Repeat size={12} aria-label="Loops" />}
                  {clip.name}
                </button>
              ))}
            </div>
          )}
          {clips.length > 0 && (
            <ClipTimelineBar
              store={timelineStore}
              clips={clips}
              onChange={(change) => runtime.current?.clip(change)}
              video={clipVideo}
              onExportVideo={(clip) =>
                void exportVideo(`${model?.name ?? "Model"} - ${clip}`, (current) =>
                  current.recordClip(),
                )
              }
            />
          )}
        </div>
      )}
      {filming && (
        <div className="viewport-clip-dock">
          <ClipTimelineBar
            store={timelineStore}
            clips={[]}
            onChange={(change) => runtime.current?.changeFilm(change)}
            video={clipVideo}
            onExportVideo={(shot) =>
              void exportVideo(`${savedScene.name} - ${shot}`, (current) => current.recordFilm())
            }
            onClose={() => runtime.current?.changeFilm(null)}
          />
        </div>
      )}
      {error && <div className="viewport-error">{error}</div>}
      {mode === "model" && !model?.selectedRevisionId && (
        <div className="viewport-empty">
          <strong>{model ? "No 3D file" : "No model selected"}</strong>
        </div>
      )}
      {dropKind && (
        <div
          className={`viewport-drop-target ${dropKind === "model" ? "viewport-drop-model" : ""}`}
          aria-hidden="true"
        >
          <span>
            {dropKind === "model"
              ? mode === "playground"
                ? validPlacement
                  ? "Release to place · Ctrl to snap"
                  : "Move over the ground or an object"
                : "Drop into playground"
              : "Drop to import"}
          </span>
        </div>
      )}
    </div>
  );
});
