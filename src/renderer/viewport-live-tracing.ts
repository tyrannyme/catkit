import * as THREE from "three/webgpu";
import { gpuIdle, rendererBackend } from "./viewport-renderer.ts";
import { CAPTURE_DENOISE_LIMIT_MS, createLiveViewState } from "./viewport-progress.ts";
import { jitterOffset } from "./viewport-postprocessing.ts";
import { createViewportDenoiser, type DenoiseSource } from "./viewport-denoise.ts";
import {
  BASE_LAYER,
  OVERLAY_LAYER,
  createHash,
  createViewportPathTracing,
  denoisingDisabled,
  drawable,
  type CaptureOptions,
  type LiveTraceControls,
  type TraceBench,
  type TraceSources,
  type TraceStats,
  type ViewportPathTracing,
} from "./viewport-path-tracing.ts";
import { createLiveScene } from "./viewport-live-scene.ts";
import { createLiveGBuffer } from "./viewport-live-gbuffer.ts";
import { createLiveKernel, textureSize, type LiveKernelSettings } from "./viewport-live-kernel.ts";
import { createLiveTemporal } from "./viewport-live-temporal.ts";
import { createLiveFilter } from "./viewport-live-filter.ts";
import { createLiveComposite } from "./viewport-live-composite.ts";
import { STILL_PREFIX, chooseKernelScale, stillMeanShare } from "./viewport-live-history.ts";

type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

/** The painted sky and background, drawn under the traced image but never into the G-buffer. */
const BACKDROP_LAYER = 28;
/** Changes rebuild the traced scene once nothing has changed for this long. */
const SETTLE_MS = 120;
/** A still view stops at this many frames, or after the time limit, then shows its mean. */
const STILL_FRAMES = 256;
const TRACE_LIMIT_MS = 12000;
/** Path vertices while anything moves (the surface and one bounce), and once still. */
const MOVING_BOUNCES = 2;
const STILL_BOUNCES = 4;
/** As the progressive tracer's: the brightest indirect light one path vertex may add. */
const INDIRECT_CLAMP = 1.5;
/**
 * A capture: still frames at the kernel scale below, for up to this many frames or this
 * long after the first (which compiles), then OIDN over their plain mean. Measured on the
 * render bench; see LIVE_CAPTURE in the step 3 notes.
 */
const CAPTURE_FRAMES = 256;
const CAPTURE_BUDGET_MS = 1000;
const CAPTURE_SCALE = 1;
/**
 * How far a capture's rays leave the G-buffer surface, in pixel footprints. Captures draw
 * every model at full detail, as the traced scene has it, so they need less than the
 * viewport's 1.5 (whose G-buffer may hold a simpler level of detail); more lightens contact
 * shadows and crevices.
 */
const CAPTURE_ORIGIN_PUSH = 0.5;
/** Frames after a build or a resize whose GPU errors stop the live trace. */
const CHECKED_FRAMES = 3;
/** The pixel each kernel thread takes within its 2 × 2 block, frame by frame, at scale 0.5. */
const PHASES: Array<[number, number]> = [
  [0, 0],
  [1, 1],
  [1, 0],
  [0, 1],
];

/** `localStorage["catkit:live-trace"] = "on"` replaces the progressive tracer with the live one. */
export function liveTraceEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem("catkit:live-trace") === "on";
  } catch {
    return false;
  }
}

const zeroStats = (): TraceStats => ({
  width: 0,
  height: 0,
  samples: 0,
  meanSamples: 0,
  buildMs: 0,
  setSceneMs: 0,
  updateTransformsMs: 0,
  firstRoundMs: 0,
  gatherMs: 0,
  gatherSamples: 0,
  rounds: 0,
  traceMs: 0,
  denoiseMs: 0,
  denoised: false,
});

/**
 * The live traced viewport, behind `localStorage["catkit:live-trace"] = "on"`: a traced
 * image on every frame, moving or not. Raster draws the G-buffer, a compute kernel
 * traces one path per pixel from it, and a still view keeps the running mean of its
 * frames. If anything about it fails, the progressive tracer takes over and the log says
 * why; WebGL 2 stays raster.
 */
export function createViewportLiveTracing(
  renderer: THREE.WebGPURenderer,
  world: THREE.Scene,
  sources: TraceSources,
  loadDenoiser?: () => Promise<DenoiseSource>,
): ViewportPathTracing {
  if (rendererBackend(renderer) !== "WebGPU")
    return createViewportPathTracing(renderer, world, sources, loadDenoiser);
  let fallback: ViewportPathTracing | null = null;
  let live: LiveTracing | null = null;
  let visible = true;
  let disposed = false;
  const fail = (cause: unknown) => {
    // A GPU error reported after `dispose` must not make a tracer for a viewport that is gone.
    if (fallback || disposed) return;
    console.error("[catkit] Live tracing stopped; the progressive tracer takes over:", cause);
    const failed = live;
    live = null;
    try {
      failed?.dispose();
    } catch (error) {
      console.error("[catkit] Live tracing did not clean up:", error);
    }
    fallback = createViewportPathTracing(renderer, world, sources, loadDenoiser);
    fallback.setVisible(visible);
  };
  try {
    live = createLiveTracing(renderer, world, sources, fail, loadDenoiser);
  } catch (cause) {
    fail(cause);
  }
  const current = (): ViewportPathTracing => fallback ?? live!;
  return {
    update: (camera, sceneChanged) => current().update(camera, sceneChanged),
    async converge(camera, options) {
      const used = current();
      await used.converge(camera, options);
      // The live trace failed during the capture: the progressive tracer makes it.
      if (current() !== used) await current().converge(camera, options);
    },
    endCapture: () => current().endCapture(),
    setVisible(value) {
      visible = value;
      current().setVisible(value);
    },
    settling: () => current().settling(),
    active: () => current().active(),
    opacity: () => current().opacity(),
    restart: () => current().restart(),
    stats: () => current().stats(),
    render: (camera, target, rasterize, depth) =>
      current().render(camera, target, rasterize, depth),
    dispose() {
      disposed = true;
      live?.dispose();
      fallback?.dispose();
    },
    live: () => (fallback ? null : (live?.controls ?? null)),
    linearImage: () => current().linearImage?.() ?? null,
  };
}

type LiveTracing = ViewportPathTracing & { controls: LiveTraceControls };

function createLiveTracing(
  renderer: THREE.WebGPURenderer,
  world: THREE.Scene,
  sources: TraceSources,
  fail: (cause: unknown) => void,
  loadDenoiser: () => Promise<DenoiseSource> = () =>
    Promise.reject(new Error("No denoiser was given.")),
): LiveTracing {
  const device = (renderer.backend as { device?: GPUDevice }).device;
  // If one part can't be made, the ones already made go with it.
  const made: Array<{ dispose(): void }> = [];
  const make = <T extends { dispose(): void }>(create: () => T): T => {
    try {
      const part = create();
      made.push(part);
      return part;
    } catch (cause) {
      for (const part of made.reverse()) part.dispose();
      throw cause;
    }
  };
  const scene = make(() => createLiveScene(renderer, world, sources));
  const gbuffer = make(() => createLiveGBuffer());
  const kernel = make(() => createLiveKernel(gbuffer));
  const temporal = make(() => createLiveTemporal(renderer));
  const filter = make(() => createLiveFilter(renderer));
  const composite = make(() => createLiveComposite(gbuffer));
  const denoiser = make(() =>
    createViewportDenoiser(
      renderer,
      denoisingDisabled()
        ? () => Promise.reject(new Error("Denoising is turned off."))
        : loadDenoiser,
    ),
  );

  let failed = false;
  let cameraKey = -1;
  let viewCamera: ViewCamera | null = null;
  /** Every live frame, for the seed of moving frames. */
  let frameCount = 0;
  let checkFrames = 0;
  /** The kernel's scale, for the bench; null follows the frame's size (`chooseKernelScale`). */
  let scale: number | null = null;
  /** The bench can leave out the temporal pass and the filter: step 1's raw frames. */
  const stages = { temporal: true, filter: true };
  /** Raster while the scene changes, then the still view's frames, or a capture's, held until the view changes. */
  const view = createLiveViewState({
    settleMs: SETTLE_MS,
    frames: STILL_FRAMES,
    limitMs: TRACE_LIMIT_MS,
  });
  const still = view.still;
  /** While a capture gathers: its kernel scale, and whether it shows the filtered image. */
  let capturing: { scale: number; filtered: boolean } | null = null;
  let captureSize: [number, number] | null = null;
  let bench: TraceBench | null = null;
  const stats = zeroStats();
  /** The stats describe the last capture, until the bench starts a trace over. */
  let captureStats = false;
  const previousViewProjection = new THREE.Matrix4();
  const size = new THREE.Vector2();
  const hash = createHash();
  let lastFrame: {
    camera: ViewCamera;
    target: THREE.RenderTarget;
    depth: THREE.DepthTexture;
  } | null = null;

  const stop = (cause: unknown) => {
    if (failed) return;
    failed = true;
    fail(cause);
  };

  const stride = () =>
    (capturing?.scale ?? scale ?? chooseKernelScale(gbuffer.width(), gbuffer.height())) < 1 ? 2 : 1;

  /** Any change to the view or the scene: the mean starts over and a held capture goes. */
  const restartStill = (now = performance.now()) => {
    view.restart(now);
    denoiser.reset();
  };

  // Orbit controls can leave the camera flip-flopping in its last float bits; rounding
  // keeps that from restarting the mean forever.
  const cameraHash = (camera: ViewCamera) => {
    if (captureSize) size.set(...captureSize);
    else renderer.getDrawingBufferSize(size);
    hash.reset().add(size.x).add(size.y);
    for (const value of camera.matrixWorld.elements) hash.add(Math.round(value * 1e5) + 0);
    for (const value of camera.projectionMatrix.elements) hash.add(Math.round(value * 1e5) + 0);
    return hash.value();
  };

  const rebuild = () => {
    const { previous, buildMs, setSceneMs } = scene.build();
    kernel.setScene(scene);
    gbuffer.forgetCopies();
    previous?.dispose();
    checkFrames = CHECKED_FRAMES;
    temporal.reset();
    view.built(performance.now());
    denoiser.reset();
    Object.assign(stats, { buildMs, setSceneMs });
  };

  const update = (camera: ViewCamera, sceneChanged = true, force = false) => {
    if (failed) return;
    try {
      const now = performance.now();
      // A changed scene shows raster until it holds still and is rebuilt, as with the
      // progressive tracer: tracing the old scene under the new G-buffer would smear it.
      if (sceneChanged || force) {
        scene.classify();
        if (view.scene(scene.key(), now)) {
          temporal.reset();
          denoiser.reset();
        }
      }
      const nextCamera = cameraHash(camera);
      if (nextCamera !== cameraKey || camera !== viewCamera) {
        cameraKey = nextCamera;
        viewCamera = camera;
        restartStill(now);
      }
      if (view.needsBuild(now, force)) rebuild();
    } catch (cause) {
      stop(cause);
    }
  };

  const assignLayers = () => {
    world.traverseVisible((object) => {
      if (object instanceof THREE.Light) {
        // Only the overlays are lit by raster: three renders every shadow map again for
        // each scene pass a light is in, and the G-buffer and the sky need none.
        object.layers.disable(BASE_LAYER);
        object.layers.disable(BACKDROP_LAYER);
        object.layers.enable(OVERLAY_LAYER);
      } else if (drawable(object)) {
        const traced =
          scene.meshes.has(object as THREE.Mesh) && !scene.overlaid.has(object as THREE.Mesh);
        const sky = scene.backdrop.has(object);
        object.layers[traced ? "enable" : "disable"](BASE_LAYER);
        object.layers[sky ? "enable" : "disable"](BACKDROP_LAYER);
        object.layers[traced || sky ? "disable" : "enable"](OVERLAY_LAYER);
      }
    });
  };

  /** The scene's traced meshes into the G-buffer, with no background. */
  const drawGBuffer = (camera: ViewCamera, sample: number) => {
    const mask = camera.layers.mask;
    const background = world.background;
    try {
      camera.layers.set(BASE_LAYER);
      world.background = null;
      gbuffer.render(renderer, camera, () => renderer.render(world, camera), scene.blended, sample);
    } finally {
      camera.layers.mask = mask;
      world.background = background;
    }
  };

  /**
   * Trace one frame. `stillFrames` is how many frames the still view's mean holds with this
   * one, 0 while moving; `rawShare` how much of the image shown is that plain mean. A
   * capture of the plain mean leaves out the temporal pass and the filter (`filter` false);
   * one of the filtered image shows only its last frame (`filteredWeight` 1).
   */
  const trace = (
    camera: ViewCamera,
    settings: LiveKernelSettings,
    {
      stillFrames,
      carry,
      rawShare,
      filter = true,
      filteredWeight,
    }: {
      stillFrames: number;
      carry: number;
      rawShare: number;
      filter?: boolean;
      filteredWeight?: number;
    },
  ) => {
    const phase = PHASES[frameCount % (stride() * stride())]!;
    kernel.run(renderer, camera, scene, settings, phase);
    const passes = filter ? runPasses(camera, phase, stillFrames > 0, carry) : null;
    const weight = stillFrames > 0 ? 1 / stillFrames : 0;
    composite.run(renderer, camera, {
      raw: kernel.outputs,
      filtered: passes,
      stride: stride(),
      phase,
      rawWeight: weight,
      filteredWeight: filteredWeight ?? (weight || 1),
      rawShare,
    });
    previousViewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frameCount++;
  };

  /** The temporal pass and the filter on the kernel's last frame, unless the bench left them out. */
  const runPasses = (
    camera: ViewCamera,
    phase: [number, number],
    still: boolean,
    carry: number,
  ) => {
    if (!stages.temporal) return null;
    const history = temporal.run({
      ...kernel.outputs,
      gbuffer,
      stride: stride(),
      phase,
      camera,
      previousViewProjection,
      still,
      carry,
    });
    const lighting = stages.filter
      ? filter.run({ history, gbuffer, stride: stride(), phase, camera })
      : history;
    return { ...lighting, surfaces: history.surfaces };
  };

  const resize = (width: number, height: number) => {
    if (gbuffer.width() === width && gbuffer.height() === height && composite.width() === width)
      return;
    gbuffer.setSize(width, height);
    composite.setSize(width, height);
    checkFrames = CHECKED_FRAMES;
  };

  /** Every target down to one pixel, until the next frame sizes them for the canvas again. */
  const release = () => {
    resize(1, 1);
    kernel.setSize(1, 1, 1);
    temporal.release();
    filter.release();
  };

  /** Jitter the camera within the pixel for a still frame, unless something else already does. */
  const withJitter = <T>(
    camera: ViewCamera,
    index: number,
    width: number,
    height: number,
    run: () => T,
  ) => {
    const jitter = index > 0 && !camera.view?.enabled ? jitterOffset(index) : null;
    if (jitter) camera.setViewOffset(width, height, jitter[0], jitter[1], width, height);
    try {
      return run();
    } finally {
      if (jitter) camera.clearViewOffset();
    }
  };

  /** GPU validation and memory errors in the frames after a build or resize stop the live trace. */
  const checked = (run: () => void) => {
    if (checkFrames <= 0 || !device) return run();
    checkFrames--;
    device.pushErrorScope("out-of-memory");
    device.pushErrorScope("validation");
    try {
      run();
    } finally {
      const validation = device.popErrorScope();
      const memory = device.popErrorScope();
      void Promise.all([validation, memory]).then(([first, second]) => {
        const error = first ?? second;
        if (error) stop(new Error(`GPU ${error.constructor.name}: ${error.message}`));
      }, stop);
    }
  };

  const frame = (
    camera: ViewCamera,
    target: THREE.RenderTarget,
    depth: THREE.DepthTexture,
    traceThis: boolean,
  ) => {
    const { width, height } = target;
    resize(width, height);
    kernel.setSize(width, height, stride());
    assignLayers();
    const fog = world.fog instanceof THREE.FogExp2 && world.fog.density > 0 ? world.fog : null;
    const autoClear = renderer.autoClear;
    const mask = camera.layers.mask;
    const background = world.background;
    try {
      // The first still frame starts the plain mean over (the moving frames before it had
      // fewer bounces) and keeps only STILL_PREFIX frames of the moving history.
      const stillFrames = still.frames();
      const seed = stillFrames > 0 ? stillFrames : frameCount;
      withJitter(camera, traceThis ? stillFrames : 0, width, height, () => {
        drawGBuffer(camera, traceThis ? seed : 0);
        if (!traceThis) return;
        trace(
          camera,
          {
            bounces: stillFrames > 0 ? STILL_BOUNCES : MOVING_BOUNCES,
            clampIndirect: INDIRECT_CLAMP,
            seed,
          },
          {
            stillFrames,
            carry: stillFrames === 1 ? STILL_PREFIX : Infinity,
            rawShare: stillMeanShare(stillFrames, STILL_FRAMES),
          },
        );
      });
      // The sky and background under the traced image, the G-buffer's depth for what follows.
      renderer.setRenderTarget(target);
      renderer.autoClear = true;
      camera.layers.set(BACKDROP_LAYER);
      renderer.render(world, camera);
      renderer.copyTextureToTexture(gbuffer.depth, depth);
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      // A held capture shows what it gathered: OIDN's image of it once that is done.
      const denoised = traceThis ? null : denoiser.texture();
      if (denoised) composite.drawImage(renderer, denoised, fog);
      else composite.draw(renderer, 1, fog);
      camera.layers.set(OVERLAY_LAYER);
      // A background would clear over the traced image.
      world.background = null;
      renderer.render(world, camera);
    } finally {
      camera.layers.mask = mask;
      world.background = background;
      renderer.autoClear = autoClear;
    }
    if (traceThis) still.traced();
    lastFrame = { camera, target, depth };
  };

  const render: ViewportPathTracing["render"] = (camera, target, rasterize, depth) => {
    const show = failed
      ? "raster"
      : view.show(
          performance.now(),
          composite.width() === target.width && composite.height() === target.height,
        );
    if (show === "raster") {
      rasterize();
      return;
    }
    try {
      checked(() => frame(camera, target, depth, show === "trace"));
    } catch (cause) {
      stop(cause);
      renderer.setRenderTarget(target);
      rasterize();
    }
  };

  /** OIDN over the held capture, within a time limit; a pass that overruns is dropped. */
  const settleDenoise = async (camera: ViewCamera, about: string, signal?: AbortSignal) => {
    const limit = performance.now() + CAPTURE_DENOISE_LIMIT_MS;
    denoiser.start(() => composite.image(), scene.traceScene, camera, about);
    while (!denoiser.settled() && performance.now() < limit) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      signal?.throwIfAborted();
    }
    // Unfinished, the pass would keep the GPU busy and its partial result must not show.
    if (!denoiser.ready()) denoiser.reset();
  };

  /**
   * A capture: the live image held still for `CAPTURE_FRAMES` frames or `CAPTURE_BUDGET_MS`
   * after the first, at `CAPTURE_SCALE`, then OIDN over their plain mean. It gathers in the
   * live targets at the capture's size, off the canvas, so the canvas keeps its last frame
   * meanwhile; the result shows, one pixel to one, until the view changes or `endCapture`
   * puts the canvas's own size back.
   */
  const converge = async (camera: ViewCamera, options: CaptureOptions = {}) => {
    const { deadline = Infinity, signal } = options;
    signal?.throwIfAborted();
    const entered = performance.now();
    bench = options.bench ?? null;
    capturing = {
      scale: bench?.scale ?? CAPTURE_SCALE,
      filtered: (bench?.filtered ?? false) && stages.temporal,
    };
    captureSize = options.size ?? null;
    update(camera, true, true);
    if (bench?.rebuild) rebuild();
    restartStill();
    if (failed) return;
    const [width, height] = captureSize ?? renderer.getDrawingBufferSize(size).toArray();
    const wanted = bench?.samples === 0 ? Infinity : (bench?.samples ?? CAPTURE_FRAMES);
    const budget = bench?.budgetMs ?? CAPTURE_BUDGET_MS;
    const settings = {
      bounces: bench?.bounces ?? STILL_BOUNCES,
      clampIndirect: bench?.clampIndirect ?? INDIRECT_CLAMP,
      originPush: bench?.originPush ?? CAPTURE_ORIGIN_PUSH,
      ...(bench?.sun === false ? { sun: false } : {}),
    };
    const seed = bench?.seed ?? 0;
    const { filtered } = capturing;
    Object.assign(stats, zeroStats(), {
      buildMs: stats.buildMs,
      setSceneMs: stats.setSceneMs,
      width,
      height,
    });
    resize(width, height);
    kernel.setSize(width, height, stride());
    assignLayers();
    let frames = 0;
    let start = Infinity;
    try {
      while (frames < wanted && performance.now() < deadline) {
        const now = performance.now();
        if (start !== Infinity && now - start >= budget) break;
        checked(() =>
          withJitter(camera, frames, width, height, () => {
            drawGBuffer(camera, seed + frames);
            trace(
              camera,
              { ...settings, seed: seed + frames },
              {
                stillFrames: frames + 1,
                carry: frames === 0 ? 0 : Infinity,
                rawShare: filtered ? 0 : 1,
                filter: filtered,
                ...(filtered ? { filteredWeight: 1 } : {}),
              },
            );
          }),
        );
        frames++;
        // The first frame compiles the kernel; the budget starts once it is done.
        if (start === Infinity) {
          await gpuIdle(renderer);
          start = performance.now();
          stats.firstRoundMs = start - entered;
        } else if (frames % 8 === 0) await gpuIdle(renderer);
        signal?.throwIfAborted();
        if (failed) return;
      }
      await gpuIdle(renderer);
      const gathered = performance.now();
      // With no frames (the deadline was spent before the first), raster shows instead.
      view.hold(frames);
      captureStats = true;
      Object.assign(stats, {
        samples: frames,
        meanSamples: frames,
        gatherMs: gathered - start,
        gatherSamples: frames - 1,
        rounds: frames - 1,
        traceMs: gathered - entered,
      });
      // The saved image is the denoised one; if OIDN can't run, it is the frames' mean.
      if (frames > 0 && bench?.denoise !== false)
        await settleDenoise(camera, `(${frames} live frames)`, signal);
      stats.denoiseMs = performance.now() - gathered;
      stats.denoised = denoiser.ready();
      console.info(
        `[catkit] Capture ${width}×${height}: ${frames} live frames in ${Math.round(gathered - entered)} ms (compile ${Math.round(stats.firstRoundMs)} ms included), denoise ${Math.round(stats.denoiseMs)} ms${denoiser.ready() ? "" : " (not applied)"}`,
      );
    } catch (cause) {
      if (signal?.aborted) {
        // The partial mean, or an unfinished denoise of it, must never show later.
        restartStill();
        throw cause;
      }
      stop(cause);
    } finally {
      capturing = null;
    }
  };

  /** What one moving frame traces, per covered pixel, from a kernel that counts its rays. */
  let counting: ReturnType<typeof createLiveKernel> | null = null;
  const countRays = async (
    camera: ViewCamera,
    settings: LiveKernelSettings,
    phase: [number, number],
  ) => {
    counting ??= createLiveKernel(gbuffer, { countRays: true });
    counting.setScene(scene);
    counting.setSize(gbuffer.width(), gbuffer.height(), stride());
    counting.counters!.reset();
    counting.run(renderer, camera, scene, settings, phase);
    const counted = await counting.counters!.read(renderer);
    const per = (value: number) => value / Math.max(1, counted.pixels);
    return {
      coveredPixels: counted.pixels,
      shadowRaysPerPixel: per(counted.shadow),
      bounceRaysPerPixel: per(counted.bounce),
      bounceHitsPerPixel: per(counted.hits),
    };
  };

  /**
   * Run each stage of the last frame `runs` times back to back, GPU-synced, three rounds
   * interleaved; the least ms per run of each, since other work on the GPU only adds.
   */
  const profile = async (runs = 20) => {
    if (!lastFrame || failed) throw new Error("No live frame to profile.");
    const { camera, target, depth } = lastFrame;
    const settings = { bounces: MOVING_BOUNCES, clampIndirect: INDIRECT_CLAMP, seed: frameCount };
    const fog = world.fog instanceof THREE.FogExp2 && world.fog.density > 0 ? world.fog : null;
    const autoClear = renderer.autoClear;
    const mask = camera.layers.mask;
    const background = world.background;
    const phase = PHASES[0]!;
    const trace = (changes: Partial<LiveKernelSettings>) => () =>
      kernel.run(renderer, camera, scene, { ...settings, ...changes }, phase);
    const passes: Record<string, () => void> = {
      gbuffer: () => drawGBuffer(camera, frameCount),
      kernel: trace({}),
      // The same kernel doing less, to see where its time goes: no rays at all; only the
      // first vertex's two light samples (A); the bounce and its light samples (B); the
      // bounce alone; everything but the sun.
      kernelNoRays: trace({ bounces: 0 }),
      kernelA: trace({ parts: 1 }),
      kernelB: trace({ parts: 6 }),
      kernelBounce: trace({ parts: 2 }),
      kernelNoSun: trace({ sun: false }),
      kernelStill: trace({ bounces: STILL_BOUNCES }),
      temporal: () => {
        if (stages.temporal)
          temporal.run({
            ...kernel.outputs,
            gbuffer,
            stride: stride(),
            phase,
            camera,
            previousViewProjection,
            still: false,
            carry: Infinity,
          });
      },
      filter: () => {
        if (stages.temporal && stages.filter)
          filter.run({ history: temporal.history(), gbuffer, stride: stride(), phase, camera });
      },
      resolve: () =>
        composite.run(renderer, camera, {
          raw: kernel.outputs,
          filtered: stages.temporal
            ? {
                ...(stages.filter ? filter.output() : temporal.history()),
                surfaces: temporal.history().surfaces,
              }
            : null,
          stride: stride(),
          phase,
          rawWeight: 0,
          filteredWeight: 1,
          rawShare: 0,
        }),
      composite: () => {
        renderer.setRenderTarget(target);
        renderer.autoClear = false;
        composite.draw(renderer, 1, fog);
      },
      raster: () => {
        renderer.setRenderTarget(target);
        renderer.autoClear = true;
        camera.layers.set(BACKDROP_LAYER);
        renderer.render(world, camera);
        renderer.copyTextureToTexture(gbuffer.depth, depth);
        renderer.autoClear = false;
        camera.layers.set(OVERLAY_LAYER);
        world.background = null;
        renderer.render(world, camera);
        camera.layers.mask = mask;
        world.background = background;
      },
    };
    const best: Record<string, number> = {};
    try {
      for (let round = 0; round < 3; round++)
        for (const [name, stage] of Object.entries(passes)) {
          await gpuIdle(renderer);
          const begun = performance.now();
          for (let run = 0; run < runs; run++) stage();
          await gpuIdle(renderer);
          best[name] = Math.min(best[name] ?? Infinity, (performance.now() - begun) / runs);
        }
      const pixels = textureSize(kernel.outputs.diffuse);
      return {
        ...best,
        ...(await countRays(camera, settings, phase)),
        kernelPixels: pixels.width * pixels.height,
      };
    } finally {
      camera.layers.mask = mask;
      world.background = background;
      renderer.autoClear = autoClear;
    }
  };

  return {
    update: (camera, sceneChanged) => update(camera, sceneChanged),
    converge,
    endCapture() {
      // A capture at the canvas's size stays on the canvas, as the progressive tracer's
      // does; one at another size, with the bench's settings or with no frames gives way to
      // the canvas's own still view.
      if (captureSize || bench || view.empty()) restartStill();
      // The targets go back to the canvas's size on the next frame; a background viewport
      // may never draw one, so it must not keep a capture's size meanwhile.
      if (captureSize) release();
      bench = null;
      captureSize = null;
    },
    setVisible(visible) {
      if (visible) still.resume(performance.now());
      else still.pause(performance.now());
    },
    settling: () => !failed && view.settling(),
    active: () => !failed && view.active(performance.now(), denoiser.busy()),
    opacity: () => (failed ? 0 : view.opacity()),
    restart() {
      captureStats = false;
      restartStill();
    },
    stats: () => ({
      ...stats,
      ...(captureStats
        ? {}
        : { samples: still.frames(), meanSamples: still.frames(), denoised: denoiser.ready() }),
    }),
    render,
    linearImage: () => composite.image(),
    dispose() {
      denoiser.dispose();
      scene.dispose();
      gbuffer.dispose();
      kernel.dispose();
      temporal.dispose();
      filter.dispose();
      composite.dispose();
      counting?.dispose();
    },
    controls: {
      setScale(value) {
        scale = value === null ? null : value < 1 ? 0.5 : 1;
        checkFrames = CHECKED_FRAMES;
        restartStill();
      },
      setStages(value) {
        stages.temporal = value.temporal ?? true;
        stages.filter = stages.temporal && (value.filter ?? true);
        // Passes switched on compile on their next frame: check it as after a build.
        checkFrames = CHECKED_FRAMES;
        temporal.reset();
        restartStill();
      },
      profile,
      async nonFinite() {
        const history = temporal.history();
        const filtered = filter.output();
        const images = composite.images();
        const textures: Record<string, THREE.Texture> = {
          kernelDiffuse: kernel.outputs.diffuse,
          kernelSpecular: kernel.outputs.specular,
          historyDiffuse: history.diffuse,
          historySpecular: history.specular,
          historyMoments: history.moments,
          filterDiffuse: filtered.diffuse,
          filterSpecular: filtered.specular,
          imageRaw: images.raw,
          imageFiltered: images.filtered,
        };
        const counts: Record<string, number> = {};
        for (const [name, texture] of Object.entries(textures)) {
          const { nonFinite, max } = await finiteCheck(renderer, texture);
          counts[name] = nonFinite;
          counts[`${name}Max`] = max;
        }
        return counts;
      },
    },
  };
}

/**
 * Channels of a float or half-float rgba texture that are Inf or NaN, and the largest
 * finite rgb value (bench).
 */
async function finiteCheck(renderer: THREE.WebGPURenderer, texture: THREE.Texture) {
  const { width, height } = textureSize(texture);
  const backend = renderer.backend as unknown as {
    copyTextureToBuffer(
      texture: THREE.Texture,
      x: number,
      y: number,
      width: number,
      height: number,
      face: number,
    ): Promise<ArrayBufferView>;
  };
  const data = await backend.copyTextureToBuffer(texture, 0, 0, width, height, 0);
  if (!(data instanceof Float32Array || data instanceof Uint16Array))
    throw new Error(`No float texels in ${texture.name}.`);
  const values =
    data instanceof Float32Array ? data : Float32Array.from(data, THREE.DataUtils.fromHalfFloat);
  // Rows are padded with zeros, which are finite; alpha holds counts and distances.
  let nonFinite = 0;
  let max = 0;
  for (let index = 0; index < values.length; index++) {
    const value = values[index]!;
    if (!Number.isFinite(value)) nonFinite++;
    else if ((index & 3) !== 3) max = Math.max(max, value);
  }
  return { nonFinite, max };
}
