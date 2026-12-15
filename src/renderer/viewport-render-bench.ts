import * as THREE from "three/webgpu";
import type { Pack, PackModel, PlaygroundScene } from "@shared/pack.ts";
import type { PlaygroundCamera } from "@shared/playground-agent.ts";
import { gpuIdle } from "./viewport-renderer.ts";
import { withViewportSizeAsync } from "./viewport-capture.ts";
import { runAnalytic } from "./viewport-render-bench-analytic.ts";
import type {
  CaptureOptions,
  TraceBench,
  TraceStats,
  ViewportPathTracing,
} from "./viewport-path-tracing.ts";

/**
 * `window.__catkitRenderBench`: what scripts/render-bench.ts drives over the DevTools
 * protocol to score the viewport's renderers against a reference. It exists in development
 * builds, or with `localStorage["catkit:render-bench"] = "on"`, and does nothing until
 * called. It shows packs' scenes and models in the studio's viewport the way the agent's
 * offscreen renders do, and never writes to a pack: no captures, scene edits or cameras.
 */

type ViewState = {
  pack: Pack;
  mode: "model" | "playground";
  model: PackModel | undefined;
  scene: PlaygroundScene;
};

export type BenchViewport = {
  renderer: THREE.WebGPURenderer;
  navigation: {
    getCamera(): PlaygroundCamera;
    setCamera(value: Partial<PlaygroundCamera>): void;
    resize(width: number, height: number): void;
  };
  camera(): THREE.PerspectiveCamera | THREE.OrthographicCamera;
  tracing: ViewportPathTracing;
  /** For the analytic scenes: the world, extra traced roots, and the stage's floor and terrain. */
  world: THREE.Scene;
  roots: Set<THREE.Object3D>;
  stage(): THREE.Object3D[];
  state(): ViewState;
  show(state: ViewState): void;
  /** Everything shown has loaded and stopped moving. */
  loaded(): boolean;
  /** Draw a frame the browser is holding back, so motions finish. */
  flush(): void;
  /** The agent's capture, as a PNG in base64. */
  capture(
    width: number,
    height: number,
    options: Omit<CaptureOptions, "size">,
  ): Promise<string | null>;
  /** Run alone, as captures do: the viewport's own frames wait. */
  exclusive<T>(task: () => Promise<T>): Promise<T>;
  /** One viewport frame, as the scheduler draws it. */
  draw(): void;
  /** Something besides the camera changed; draw again. */
  invalidate(): void;
  /** The still view has its anti-aliasing average and nothing moves. */
  idle(): boolean;
  selected(): readonly string[];
  setSelection(ids: readonly string[]): void;
};

export type RenderRequest = {
  pose: PlaygroundCamera;
  width: number;
  height: number;
  /** Mode settings, such as the reference's `samples` and `seed`. */
  options?: Record<string, number>;
};

export type RenderResult = {
  width: number;
  height: number;
  /** The image as shown, after tone mapping: sRGB RGBA bytes, base64. */
  pixels: string;
  /** From the request to the image, including any compile, build and denoise. */
  wallMs: number;
  /** The tracer's account of its last trace, for modes that trace. */
  trace?: TraceStats;
  /** Raster: one frame while the view moves, GPU-synced, median of ten. */
  frameMs?: number;
  /** Other times a mode measured, in ms, such as the live trace's stages. */
  timings?: Record<string, number>;
  /** More images the mode made, by name, as `pixels`. */
  images?: Record<string, string>;
};

type Mode = (
  viewport: BenchViewport,
  request: RenderRequest,
) => Promise<{
  pixels: Uint8ClampedArray;
  trace?: TraceStats;
  frameMs?: number;
  timings?: Record<string, number>;
  images?: Record<string, Uint8ClampedArray>;
}>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(ready: () => boolean, limitMs: number, what: string) {
  const deadline = performance.now() + limitMs;
  while (!ready()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(25);
  }
}

/** The canvas's pixels, read within the task that drew them. */
function canvasPixels(canvas: HTMLCanvasElement | OffscreenCanvas): Uint8ClampedArray {
  const copy = new OffscreenCanvas(canvas.width, canvas.height);
  const context = copy.getContext("2d");
  if (!context) throw new Error("Could not read the rendered image.");
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

async function pngPixels(base64: string): Promise<Uint8ClampedArray> {
  const blob = new Blob([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))]);
  const bitmap = await createImageBitmap(blob, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const copy = new OffscreenCanvas(bitmap.width, bitmap.height);
  copy.getContext("2d")!.drawImage(bitmap, 0, 0);
  return copy.getContext("2d")!.getImageData(0, 0, bitmap.width, bitmap.height).data;
}

function pose(viewport: BenchViewport, camera: PlaygroundCamera) {
  viewport.navigation.setCamera(camera);
  viewport.camera().updateMatrixWorld();
}

/** The pose turned about its target's vertical axis by `degrees`. */
function turned(camera: PlaygroundCamera, degrees: number): PlaygroundCamera {
  const [x, y, z] = camera.position;
  const [tx, , tz] = camera.target;
  const angle = THREE.MathUtils.degToRad(degrees);
  const dx = x - tx;
  const dz = z - tz;
  return {
    ...camera,
    position: [
      tx + dx * Math.cos(angle) - dz * Math.sin(angle),
      y,
      tz + dx * Math.sin(angle) + dz * Math.cos(angle),
    ],
  };
}

/** The live trace's controls, or an error saying how to turn it on. */
function liveControls(viewport: BenchViewport) {
  const live = viewport.tracing.live?.();
  if (!live)
    throw new Error(
      'The live trace is not running: set localStorage["catkit:live-trace"] = "on" and reload (or it failed: see the log).',
    );
  return live;
}

const percentile = (sorted: number[], share: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!;

/** An agent's capture, with the bench's settings if any, from a fresh trace. */
const captured =
  (settings?: (request: RenderRequest) => TraceBench): Mode =>
  async (viewport, request) => {
    pose(viewport, request.pose);
    viewport.tracing.restart();
    const image = await viewport.capture(request.width, request.height, {
      final: true,
      ...(settings ? { bench: settings(request) } : {}),
    });
    const trace = viewport.tracing.stats();
    if (!image) throw new Error("The viewport produced no image.");
    return { pixels: await pngPixels(image), trace };
  };

/** A capture that must come from the progressive tracer, as references do. */
const progressive =
  (settings: (request: RenderRequest) => TraceBench): Mode =>
  (viewport, request) => {
    if (viewport.tracing.live?.())
      throw new Error(
        'References come from the progressive tracer: turn the live trace off (localStorage["catkit:live-trace"]) and reload, or pass --references.',
      );
    return captured(settings)(viewport, request);
  };

/** The live trace's still mean as a capture, with `clamp` unless the request sets one. */
const liveStill =
  (clamp: number): Mode =>
  (viewport, request) => {
    liveControls(viewport);
    const { options = {} } = request;
    return captured(() => ({
      samples: options.frames ?? 2048,
      budgetMs: options.budgetMs ?? 600_000,
      seed: options.seed ?? 0,
      bounces: options.bounces ?? 4,
      clampIndirect: options.clamp ?? clamp,
      scale: options.scale ?? 1,
      denoise: false,
      ...(options.push === undefined ? {} : { originPush: options.push }),
      ...(options.sun === 0 ? { sun: false } : {}),
    }))(viewport, request);
  };

/** The live trace along a short orbit that ends at the pose; see `renderModes["live-moving"]`. */
function liveMoving(fixed: Record<string, number>): Mode {
  return (viewport, { pose: camera, width, height, options: requested = {} }) =>
    viewport.exclusive(() =>
      withViewportSizeAsync(viewport.renderer, viewport.navigation, width, height, async () => {
        const options = { ...requested, ...fixed };
        const live = liveControls(viewport);
        live.setScale(options.scale ?? null);
        live.setStages({ temporal: options.temporal !== 0, filter: options.filter !== 0 });
        try {
          const steps = options.steps ?? 60;
          const arc = options.arc ?? 20;
          const keep = options.keep ?? 0;
          const hold = options.hold ?? 0;
          const at = (step: number) => turned(camera, arc * (step / steps - 1));
          const images: Record<string, Uint8ClampedArray> = {};
          viewport.invalidate();
          // Build the traced scene and compile everything before timing anything.
          pose(viewport, at(-1));
          await until(
            () => {
              viewport.draw();
              return viewport.tracing.opacity() > 0 && !viewport.tracing.settling();
            },
            60_000,
            "the live trace to start",
          );
          for (let index = 0; index < 3; index++) {
            viewport.draw();
            await gpuIdle(viewport.renderer);
          }
          const times: number[] = [];
          let pixels: Uint8ClampedArray | null = null;
          for (let step = 0; step <= steps; step++) {
            pose(viewport, at(step));
            await gpuIdle(viewport.renderer);
            const start = performance.now();
            viewport.draw();
            // Read within the task that drew it, as a WebGPU canvas only holds it that long.
            if (step === steps) pixels = canvasPixels(viewport.renderer.domElement);
            else if (step > steps - keep)
              images[`moving-${steps - step}`] = canvasPixels(viewport.renderer.domElement);
            await gpuIdle(viewport.renderer);
            times.push(performance.now() - start);
          }
          // Held still: the first frames, for flicker, and the last.
          for (let frame = 1; frame <= hold; frame++) {
            viewport.draw();
            if (frame <= keep || frame === hold)
              images[`held-${frame}`] = canvasPixels(viewport.renderer.domElement);
            await gpuIdle(viewport.renderer);
          }
          // Inf or NaN left in any stage's output, by stage, before profiling runs it again.
          const nonFinite = options.finite
            ? Object.fromEntries(
                Object.entries(await live.nonFinite()).map(([name, count]) => [
                  `nonFinite-${name}`,
                  count,
                ]),
              )
            : {};
          const stages = options.profileRuns === 0 ? {} : await live.profile(options.profileRuns);
          times.sort((a, b) => a - b);
          return {
            pixels: pixels!,
            frameMs: percentile(times, 0.5),
            timings: { p95: percentile(times, 0.95), ...nonFinite, ...stages },
            images,
          };
        } finally {
          live.setScale(null);
          live.setStages({});
        }
      }),
    );
}

/**
 * How each mode makes its image of a pose. Add a renderer here and the bench scores it
 * against the reference like the rest.
 */
export const renderModes: Record<string, Mode> = {
  /** The tracer converged far: no indirect clamp, no denoiser, 2048 samples or 2 minutes. */
  reference: progressive(({ options = {} }) => ({
    samples: options.samples ?? 2048,
    budgetMs: options.budgetMs ?? 120_000,
    seed: options.seed ?? 0,
    clampIndirect: 0,
    denoise: false,
    ...(options.megakernel ? { megakernel: true } : {}),
    ...(options.bounces ? { bounces: options.bounces } : {}),
  })),
  /**
   * The reference with today's indirect clamp: 2048 samples, no denoiser. On scenes with
   * local lights the unclamped reference keeps fireflies at any count, so this is the one
   * that converges there.
   */
  "reference-clamped": progressive(({ options = {} }) => ({
    samples: options.samples ?? 2048,
    budgetMs: options.budgetMs ?? 120_000,
    seed: options.seed ?? 0,
    clampIndirect: 1.5,
    denoise: false,
    ...(options.megakernel ? { megakernel: true } : {}),
  })),
  /** What an agent's capture gets: 256 samples or 4 s, then OIDN. */
  capture: captured(),
  /**
   * The live trace's still view: the mean of `frames` frames (2048) with `bounces` path
   * vertices (4), unclamped, at kernel `scale` (1). Compare with `reference`.
   */
  "live-still": liveStill(0),
  /** The same with today's indirect clamp, 1.5; compare with `reference-clamped`. */
  "live-still-clamped": liveStill(1.5),
  /**
   * Live captures of the pose along a curve of budgets (ms after the first frame: 250,
   * 500, 1000, 2000, or `budgetMs` alone), each with OIDN (`b<ms>-oidn`) and without
   * (`b<ms>-mean`), and the filtered image without OIDN at 500 and 1000 (`b<ms>-filtered`),
   * at kernel `scale` (the capture's). The images come back by those names, and their frames,
   * gather, denoise and wall times as timings; the main image is the last one.
   */
  "live-capture-curve": async (viewport, request) => {
    liveControls(viewport);
    const { options = {} } = request;
    const budgets = options.budgetMs === undefined ? [250, 500, 1000, 2000] : [options.budgetMs];
    const variants = budgets.flatMap((budget) => [
      { name: `b${budget}-oidn`, bench: { budgetMs: budget } },
      { name: `b${budget}-mean`, bench: { budgetMs: budget, denoise: false } },
      ...(budget === 500 || budget === 1000
        ? [
            {
              name: `b${budget}-filtered`,
              bench: { budgetMs: budget, denoise: false, filtered: true },
            },
          ]
        : []),
    ]);
    const images: Record<string, Uint8ClampedArray> = {};
    const timings: Record<string, number> = {};
    let last: Uint8ClampedArray | null = null;
    for (const { name, bench } of variants) {
      const begun = performance.now();
      const scale = options.scale === undefined ? {} : { scale: options.scale };
      const result = await captured(() => ({ ...bench, ...scale }))(viewport, request);
      const trace = result.trace!;
      timings[`${name}-frames`] = trace.samples;
      timings[`${name}-gather`] = trace.gatherMs;
      timings[`${name}-first`] = trace.firstRoundMs;
      timings[`${name}-denoise`] = trace.denoiseMs;
      timings[`${name}-wall`] = performance.now() - begun;
      images[name] = last = result.pixels;
    }
    return { pixels: last!, images, timings };
  },
  /**
   * A live capture with its recipe changed, for choosing one: `budgetMs` after the first
   * frame, at most `frames`, kernel `scale`, `filtered` 1 for the filtered image instead of
   * the plain mean, `denoise` 0 to leave out OIDN. Unset, each is the agent's capture's.
   */
  "live-capture": (viewport, request) => {
    liveControls(viewport);
    const { options = {} } = request;
    return captured(() => ({
      ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
      ...(options.frames === undefined ? {} : { samples: options.frames }),
      ...(options.scale === undefined ? {} : { scale: options.scale }),
      ...(options.filtered === undefined ? {} : { filtered: options.filtered === 1 }),
      ...(options.denoise === undefined ? {} : { denoise: options.denoise !== 0 }),
      ...(options.push === undefined ? {} : { originPush: options.push }),
    }))(viewport, request);
  },
  /**
   * The live trace while the camera moves: `steps` (60) frames along an arc of `arc`
   * degrees (20) that ends at the pose, each GPU-synced, at kernel `scale` (by the frame's
   * size). frameMs is the median, timings has the 95th percentile and each stage of the last
   * frame run again `profileRuns` (20) times (0 skips it); the image is the last frame.
   * `keep` returns the last moving frames too, and `hold` holds the camera still that many
   * frames after the orbit, returning the first `keep` of them and the last. `finite` 1
   * counts the Inf and NaN channels left in each stage's output (`nonFinite-<stage>`).
   */
  "live-moving": liveMoving({}),
  /** The same with no temporal pass and no filter: step 1's raw frames. */
  "live-moving-raw": liveMoving({ temporal: 0, filter: 0 }),
  /** Temporal accumulation without the spatial filter. */
  "live-moving-temporal": liveMoving({ filter: 0 }),
  /** What the viewport shows while anything moves: one raster frame with SMAA. */
  raster: (viewport, { pose: camera, width, height }) =>
    viewport.exclusive(() =>
      withViewportSizeAsync(viewport.renderer, viewport.navigation, width, height, async () => {
        pose(viewport, camera);
        // As on a frame where the camera moved: the trace starts over and doesn't show.
        const frame = () => {
          viewport.tracing.restart();
          viewport.draw();
        };
        viewport.invalidate();
        // SMAA takes the new size a frame late, so the first frame after it is stretched.
        frame();
        await gpuIdle(viewport.renderer);
        frame();
        const pixels = canvasPixels(viewport.renderer.domElement);
        const times: number[] = [];
        for (let index = 0; index < 10; index++) {
          await gpuIdle(viewport.renderer);
          const start = performance.now();
          frame();
          await gpuIdle(viewport.renderer);
          times.push(performance.now() - start);
        }
        times.sort((a, b) => a - b);
        return { pixels, frameMs: times[times.length >> 1]! };
      }),
    ),
  /** What the viewport settles to once the view holds still: its own frames, 12 s, OIDN. */
  "traced-12s": (viewport, { pose: camera, width, height }) =>
    withViewportSizeAsync(viewport.renderer, viewport.navigation, width, height, async () => {
      pose(viewport, camera);
      viewport.tracing.restart();
      viewport.invalidate();
      await sleep(50);
      // The tracer counts as done at its time limit before a frame has recorded that and
      // started denoising, so wait for both.
      let trace = viewport.tracing.stats();
      await until(
        () => {
          trace = viewport.tracing.stats();
          return trace.traceMs > 0 && !viewport.tracing.active();
        },
        60_000,
        "the trace to finish",
      );
      // Moving particles keep the still view from averaging; then the frame is as it is.
      await until(() => viewport.idle(), 2000, "").catch(() => {});
      viewport.draw();
      return { pixels: canvasPixels(viewport.renderer.domElement), trace };
    }),
};

/** A float rgba texture's pixels, rows as stored (top down for the tracers' images). */
async function readLinear(
  renderer: THREE.WebGPURenderer,
  texture: THREE.Texture,
  [width, height]: [number, number],
) {
  const backend = (
    renderer as unknown as {
      backend: {
        copyTextureToBuffer(
          texture: THREE.Texture,
          x: number,
          y: number,
          width: number,
          height: number,
          face: number,
        ): Promise<Float32Array>;
      };
    }
  ).backend;
  const raw = await backend.copyTextureToBuffer(texture, 0, 0, width, height, 0);
  // Rows are padded to 256 bytes.
  const row = Math.ceil((width * 16) / 256) * 64;
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++)
    data.set(raw.subarray(y * row, y * row + width * 4), y * width * 4);
  return { width, height, data };
}

function base64(bytes: Uint8ClampedArray): string {
  let text = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text);
}

export function createRenderBench(viewport: BenchViewport) {
  let saved: { state: ViewState; camera: PlaygroundCamera; selected: string[] } | null = null;
  const settle = () => {
    viewport.flush();
    return viewport.loaded();
  };
  return {
    modes: () => Object.keys(renderModes),
    /** The tracer's account of its current or last trace. */
    trace: () => viewport.tracing.stats(),
    /** Show a pack's scene, or a model in the Model view, once it has loaded. */
    async open(view: { packId: string; sceneId?: string; modelId?: string }) {
      const pack = JSON.parse(await window.catkit.getPackText(view.packId)) as Pack;
      const scene = view.sceneId
        ? pack.scenes.find((item) => item.id === view.sceneId)
        : pack.scenes[0];
      if (!scene) throw new Error(`No scene ${view.sceneId ?? ""} in pack ${view.packId}.`);
      const model = view.modelId ? pack.models.find((item) => item.id === view.modelId) : undefined;
      if (view.modelId && !model)
        throw new Error(`No model ${view.modelId} in pack ${view.packId}.`);
      saved ??= {
        state: viewport.state(),
        camera: viewport.navigation.getCamera(),
        selected: [...viewport.selected()],
      };
      viewport.setSelection([]);
      const started = performance.now();
      viewport.show({ pack, scene, mode: model ? "model" : "playground", model });
      await sleep(100);
      await until(settle, 5 * 60_000, "the view to load");
      return {
        loadMs: Math.round(performance.now() - started),
        camera: viewport.navigation.getCamera(),
        canvas: viewport.renderer.getDrawingBufferSize(new THREE.Vector2()).toArray(),
      };
    },
    async render(mode: string, request: RenderRequest): Promise<RenderResult> {
      const make = renderModes[mode];
      if (!make)
        throw new Error(`Unknown mode ${mode}; there are ${Object.keys(renderModes).join(", ")}.`);
      const started = performance.now();
      try {
        const { pixels, trace, frameMs, timings, images } = await make(viewport, request);
        const wallMs = performance.now() - started;
        const size = pixels.length / 4;
        if (size !== request.width * request.height)
          throw new Error(`${mode} made ${size} pixels, not ${request.width}×${request.height}.`);
        return {
          width: request.width,
          height: request.height,
          pixels: base64(pixels),
          wallMs,
          ...(trace ? { trace } : {}),
          ...(frameMs === undefined ? {} : { frameMs }),
          ...(timings ? { timings } : {}),
          ...(images
            ? {
                images: Object.fromEntries(
                  Object.entries(images).map(([name, image]) => [name, base64(image)]),
                ),
              }
            : {}),
        };
      } finally {
        viewport.invalidate();
      }
    },
    /** Gather samples flat out at a size, with no image; `settings` as a capture takes them. */
    throughput(request: { pose: PlaygroundCamera; width: number; height: number } & TraceBench) {
      const { pose: camera, width, height, ...settings } = request;
      return viewport
        .exclusive(async () => {
          pose(viewport, camera);
          const canvas = viewport.renderer.getSize(new THREE.Vector2());
          viewport.navigation.resize(width, height);
          try {
            await viewport.tracing.converge(viewport.camera(), {
              size: [width, height],
              bench: { denoise: false, samples: 0, ...settings },
            });
            return viewport.tracing.stats();
          } finally {
            viewport.navigation.resize(canvas.x, canvas.y);
            viewport.tracing.endCapture();
          }
        })
        .finally(() => viewport.invalidate());
    },
    /**
     * A scene with a known answer (viewport-render-bench-analytic.ts) rendered by `renderer`
     * ("wavefront", "megakernel", "live" or "raster") and measured against it.
     */
    async analytic(id: string, renderer: string, options: { samples?: number } = {}) {
      if ((renderer === "live") !== !!viewport.tracing.live?.())
        throw new Error(
          renderer === "live"
            ? 'The live trace is not running: set localStorage["catkit:live-trace"] = "on" and reload.'
            : 'The live trace is on: remove localStorage["catkit:live-trace"] and reload.',
        );
      saved ??= {
        state: viewport.state(),
        camera: viewport.navigation.getCamera(),
        selected: [...viewport.selected()],
      };
      viewport.setSelection([]);
      const sized = <T>(
        camera: PlaygroundCamera,
        [width, height]: [number, number],
        task: () => Promise<T>,
      ) =>
        viewport.exclusive(async () => {
          const canvas = viewport.renderer.getSize(new THREE.Vector2());
          viewport.navigation.resize(width, height);
          try {
            pose(viewport, camera);
            const result = await task();
            return { result, camera: viewport.camera().clone() };
          } finally {
            viewport.navigation.resize(canvas.x, canvas.y);
          }
        });
      const result = await runAnalytic(
        {
          readPacks: async () => {
            const list = await window.catkit.listPacks();
            return Promise.all(
              list.map(async ({ id }) => JSON.parse(await window.catkit.getPackText(id)) as Pack),
            );
          },
          async show(pack, scene) {
            viewport.show({ pack, scene, mode: "playground", model: undefined });
            await sleep(100);
            await until(
              () => {
                viewport.flush();
                return viewport.loaded();
              },
              60_000,
              "the scene to load",
            );
          },
          roots: viewport.roots,
          world: viewport.world,
          stage: viewport.stage,
          async trace(camera, size, settings) {
            const { result, camera: used } = await sized(camera, size, async () => {
              try {
                await viewport.tracing.converge(viewport.camera(), { size, bench: settings });
                const texture = viewport.tracing.linearImage?.();
                if (!texture) throw new Error("The tracer has no image.");
                return await readLinear(viewport.renderer, texture, size);
              } finally {
                viewport.tracing.endCapture();
              }
            });
            viewport.invalidate();
            return { image: result, camera: used };
          },
          async raster(camera, size) {
            const { pixels } = await renderModes.raster!(viewport, {
              pose: camera,
              width: size[0],
              height: size[1],
            });
            // The pose at that size, for mapping pixels to the ground.
            const { camera: used } = await sized(camera, size, async () => null);
            return { pixels, camera: used };
          },
        },
        id,
        renderer,
        options,
      );
      viewport.invalidate();
      return {
        ...result,
        images: Object.fromEntries(
          Object.entries(result.images).map(([name, image]) => [name, base64(image)]),
        ),
      };
    },
    /** Put back what the studio showed before the bench opened anything. */
    close() {
      if (!saved) return;
      viewport.show(saved.state);
      viewport.navigation.setCamera(saved.camera);
      viewport.setSelection(saved.selected);
      saved = null;
    },
  };
}

function enabled(): boolean {
  try {
    return import.meta.env.DEV || globalThis.localStorage?.getItem("catkit:render-bench") === "on";
  } catch {
    return false;
  }
}

/** Puts the bench on `window` where enabled; returns what takes it off again. */
export function installRenderBench(viewport: BenchViewport): () => void {
  if (!enabled()) return () => {};
  const bench = createRenderBench(viewport);
  const host = window as { __catkitRenderBench?: unknown };
  host.__catkitRenderBench = bench;
  return () => {
    if (host.__catkitRenderBench === bench) delete host.__catkitRenderBench;
  };
}
