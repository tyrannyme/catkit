import * as THREE from "three/webgpu";
import { tsl, type ShaderNode } from "./tsl.ts";
import { TRANSMISSIVE_BACKGROUND_ENVIRONMENT, WebGPUPathTracer } from "three-gpu-pathtracer/webgpu";
import { createTraceEnvironmentTexture, type TraceLighting } from "./viewport-trace-environment.ts";
import { drawsInSoftware, gpuIdle, rendererBackend } from "./viewport-renderer.ts";
import { CAPTURE_DENOISE_LIMIT_MS, createTraceProgress } from "./viewport-progress.ts";
import { createViewportDenoiser, type DenoiseSource } from "./viewport-denoise.ts";

const {
  Fn,
  abs,
  clamp,
  dot,
  exp,
  float,
  ivec2,
  max,
  mix,
  orthographicDepthToViewZ,
  perspectiveDepthToViewZ,
  screenCoordinate,
  select,
  texture,
  textureLoad,
  uniform,
  vec3,
  vec4,
} = tsl;

type Node = ShaderNode;
type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

export type TraceSources = {
  /** Objects whose meshes the path tracer renders: models and the ground. */
  roots(): Iterable<THREE.Object3D>;
  /** Raster stand-ins for traced meshes, such as instanced batches. The tracer traces them too. */
  standIns(): Iterable<THREE.Object3D>;
  /** Drawn behind everything, never over the traced image: the painted sky. */
  backdrop(): Iterable<THREE.Object3D>;
  /** The sun and ambient fill, which the path tracer sees as one sky. */
  lighting(): TraceLighting & { sun: THREE.Light };
};

// While the traced image shows, raster draws in two passes: the base under it
// (everything traced, and the sky), then the overlays over it (water, particles,
// the grid, helpers). Lights join both. Asset batching already uses layer 31.
export const BASE_LAYER = 29;
export const OVERLAY_LAYER = 30;
/** Changes reset the image; tracing starts once nothing has changed for this long. */
const SETTLE_MS = 120;
/** Samples before the traced image starts to fade in, and when it fully covers. */
const FADE_START = 3;
const FADE_END = 24;
const VIEWPORT_SAMPLES = 256;
/** The viewport stops tracing after this long even below its samples, so it always goes idle. */
const TRACE_LIMIT_MS = 12000;
/** Paths in flight per viewport frame, which keeps the frames light. */
const VIEWPORT_PATHS = 250_000;
const CAPTURE_SAMPLES = 256;
const CAPTURE_BUDGET_MS = 4000;
/** However long the tracer takes to compile, a capture gives up on more samples after this. */
const CAPTURE_LIMIT_MS = 8000;
/** Sample rounds a capture queues between waits for the GPU. */
const CAPTURE_ROUNDS = 24;
/** Paths in flight per round: about one per pixel, up to the tracer's largest pool. */
const MAX_PATHS = 1_000_000;
/** Brightest indirect light one path vertex may add, in linear radiance, as Cycles' Clamp Indirect. */
const INDIRECT_CLAMP = 1.5;

/** `localStorage["catkit:denoise"] = "off"` shows the raw traced image, for comparing it. */
export function denoisingDisabled(): boolean {
  try {
    return globalThis.localStorage?.getItem("catkit:denoise") === "off";
  } catch {
    return false;
  }
}

export function drawable(object: THREE.Object3D): boolean {
  return (
    object instanceof THREE.Mesh ||
    object instanceof THREE.Line ||
    object instanceof THREE.Points ||
    object instanceof THREE.Sprite
  );
}

/** Standard materials only; unlit, wireframe and shader meshes stay raster overlays. */
export function traceable(object: THREE.Object3D): object is THREE.Mesh {
  if (!(object instanceof THREE.Mesh)) return false;
  const materials: THREE.Material[] = Array.isArray(object.material)
    ? object.material
    : [object.material];
  return materials.every(
    (material) =>
      (material as THREE.MeshStandardMaterial).isMeshStandardMaterial === true &&
      material.visible &&
      !(material as THREE.MeshStandardMaterial).wireframe,
  );
}

/**
 * The tracer's BVH sorts each geometry's index in place, and glTF parts that share an
 * index accessor share one index. Sorted for one part, the index no longer matches the
 * others' BVHs, which then miss their triangles. Each geometry gets its own index first.
 */
export function separateSharedIndices(
  geometries: Iterable<THREE.BufferGeometry>,
  owners: WeakMap<THREE.BufferAttribute, THREE.BufferGeometry>,
): void {
  for (const geometry of geometries) {
    const index = geometry.index;
    if (!index) continue;
    const owner = owners.get(index);
    if (!owner) owners.set(index, geometry);
    else if (owner !== geometry) {
      const copy = index.clone();
      geometry.setIndex(copy);
      owners.set(copy, geometry);
    }
  }
}

/**
 * The tracer builds its BVH from a geometry's own vertices and knows nothing of morph
 * targets, so a posed expression would go back to the rest shape once the traced image
 * takes over. A mesh with an expression on is traced as a copy with its weights baked in,
 * made again when they change. At rest it is traced as it is.
 */
export function posedGeometry(
  mesh: THREE.Mesh,
  posed: WeakMap<THREE.BufferGeometry, { weights: string; geometry: THREE.BufferGeometry }>,
): THREE.BufferGeometry {
  const source = mesh.geometry;
  const influences = mesh.morphTargetInfluences;
  if (!influences?.some((weight) => weight !== 0)) return source;
  const weights = influences.join();
  const made = posed.get(source);
  if (made?.weights === weights) return made.geometry;
  made?.geometry.dispose();
  const geometry = source.clone();
  geometry.morphAttributes = {};
  for (const name of ["position", "normal"] as const) {
    const base = source.getAttribute(name);
    const targets = source.morphAttributes[name];
    const baked = geometry.getAttribute(name);
    if (!base || !targets || !baked) continue;
    for (let vertex = 0; vertex < base.count; vertex += 1) {
      const value = [base.getX(vertex), base.getY(vertex), base.getZ(vertex)];
      for (const [index, target] of targets.entries()) {
        const weight = influences[index] ?? 0;
        if (!weight) continue;
        const delta = [target.getX(vertex), target.getY(vertex), target.getZ(vertex)];
        for (let axis = 0; axis < 3; axis += 1)
          value[axis]! +=
            weight *
            (source.morphTargetsRelative
              ? delta[axis]!
              : delta[axis]! - [base.getX(vertex), base.getY(vertex), base.getZ(vertex)][axis]!);
      }
      baked.setXYZ(vertex, value[0]!, value[1]!, value[2]!);
    }
  }
  posed.set(source, { weights, geometry });
  return geometry;
}

/**
 * A traced mesh as the tracer's own scene holds it: the same geometry (posed, if an
 * expression is on) and material, placed where the mesh stands in the world.
 */
export function traceView(
  mesh: THREE.Mesh,
  posed: WeakMap<THREE.BufferGeometry, { weights: string; geometry: THREE.BufferGeometry }>,
): THREE.Mesh {
  const geometry = posedGeometry(mesh, posed);
  let copy: THREE.Mesh;
  if (mesh instanceof THREE.InstancedMesh) {
    const instanced = new THREE.InstancedMesh(mesh.geometry, mesh.material, mesh.count);
    instanced.instanceMatrix = mesh.instanceMatrix;
    instanced.instanceColor = mesh.instanceColor;
    copy = instanced;
  } else if (mesh instanceof THREE.SkinnedMesh) {
    const skinned = new THREE.SkinnedMesh(geometry, mesh.material);
    skinned.bind(mesh.skeleton, mesh.bindMatrix);
    copy = skinned;
  } else copy = new THREE.Mesh(geometry, mesh.material);
  copy.matrixAutoUpdate = false;
  copy.matrix.copy(mesh.matrixWorld);
  copy.castShadow = mesh.castShadow;
  copy.receiveShadow = mesh.receiveShadow;
  return copy;
}

export function shownInWorld(object: THREE.Object3D): boolean {
  for (let current: THREE.Object3D | null = object; current; current = current.parent)
    if (!current.visible) return false;
  return true;
}

/** FNV-1a over float bits: a cheap fingerprint of everything that changes the image. */
export function createHash() {
  const float = new Float32Array(1);
  const bits = new Uint32Array(float.buffer);
  let value = 2166136261;
  const hash = {
    add(number: number) {
      float[0] = number;
      value = Math.imul(value ^ bits[0]!, 16777619) >>> 0;
      return hash;
    },
    addAll(numbers: ArrayLike<number>) {
      for (let index = 0; index < numbers.length; index++) hash.add(numbers[index]!);
      return hash;
    },
    color(color: THREE.Color) {
      return hash.add(color.r).add(color.g).add(color.b);
    },
    reset() {
      value = 2166136261;
      return hash;
    },
    value: () => value,
  };
  return hash;
}

/**
 * What the render bench (scripts/render-bench.ts) may change for one capture, until
 * `endCapture`. Without it a capture is the agent's: 256 samples or 4 s, clamped, denoised.
 */
export type TraceBench = {
  /** Samples per pixel to stop at; 0 for no limit. */
  samples?: number;
  /** Time to gather after the first round, in place of the capture's 4 s. */
  budgetMs?: number;
  /** 0 turns the indirect clamp off, and the composite's hold on lone bright pixels. */
  clampIndirect?: number;
  denoise?: boolean;
  bounces?: number;
  /** Paths in flight per round; by default one per pixel, up to a million. */
  paths?: number;
  /** Rounds queued between waits for the GPU; the first wait comes after one round. */
  rounds?: number;
  /** Offset into the sample sequence, so two traces of one view use different samples. */
  seed?: number;
  /** A fresh backend: the library's megakernel, or its default wavefront tracer. */
  megakernel?: boolean;
  /** Build the traced scene again first; "cold" also drops each geometry's BVH. */
  rebuild?: "warm" | "cold";
  /** Live trace only: the kernel's resolution as a share of the frame's, 1 or 0.5. */
  scale?: number;
  /** Live trace only: a capture shows the filtered image rather than the plain mean. */
  filtered?: boolean;
  /** Live trace only: the kernel's ray origin push, in pixel footprints. */
  originPush?: number;
  /** Live trace only: false leaves the sun out. */
  sun?: boolean;
};

/** What the last trace took, for the render bench. Times in ms. */
export type TraceStats = {
  width: number;
  height: number;
  /** Fewest samples any pixel has, and the mean. */
  samples: number;
  meanSamples: number;
  /** The last scene build, and `tracer.setScene` within it (BVHs and packing). */
  buildMs: number;
  setSceneMs: number;
  /** `tracer.updateTransforms` after a bench rebuild: what moving objects alone would cost. */
  updateTransformsMs: number;
  /** Captures: up to the GPU finishing the first round (build, kernel compile, uploads). */
  firstRoundMs: number;
  /** Captures: GPU-synced time after the first round, the mean samples and rounds in it. */
  gatherMs: number;
  gatherSamples: number;
  rounds: number;
  /** From the start of the trace until it stopped gathering. */
  traceMs: number;
  denoiseMs: number;
  denoised: boolean;
};

export type CaptureOptions = {
  /** The capture's size, which may differ from the canvas it is later drawn on. */
  size?: [number, number];
  /** Stop gathering samples by this time (performance.now()), to leave time to draw. */
  deadline?: number;
  signal?: AbortSignal;
  /** A deliverable capture rather than an agent's preview; offscreen, only these trace. */
  final?: boolean;
  bench?: TraceBench;
};

export type ViewportPathTracing = {
  /** `sceneChanged` false skips looking for scene changes on frames where only the view moved. */
  update(camera: ViewCamera, sceneChanged?: boolean): void;
  /** Gather a capture's samples now, within a time budget. */
  converge(camera: ViewCamera, options?: CaptureOptions): Promise<void>;
  /** Back to the canvas's size after a capture gathered at its own. */
  endCapture(): void;
  /** A hidden viewport draws nothing, so its time doesn't count against the trace limit. */
  setVisible(visible: boolean): void;
  /** Whether the traced scene is still being rebuilt. */
  settling(): boolean;
  /** Whether more frames would change the picture. */
  active(): boolean;
  opacity(): number;
  /** Start the trace over, as after a change to the view. */
  restart(): void;
  stats(): TraceStats;
  /**
   * Draw the frame into `target`: `rasterize` draws the raster scene there, and the
   * traced image and overlays go over it. `depth` is the target's depth texture.
   */
  render(
    camera: ViewCamera,
    target: THREE.RenderTarget,
    rasterize: () => void,
    depth: THREE.DepthTexture,
  ): void;
  dispose(): void;
  /** The live trace's own controls (viewport-live-tracing.ts), while it is the one running. */
  live?(): LiveTraceControls | null;
  /** For the render bench: the traced image, linear rgba32f, rows top down; read it before `endCapture`. */
  linearImage?(): THREE.Texture | null;
};

/** What the render bench may ask of the live trace. */
export type LiveTraceControls = {
  /**
   * The kernel's resolution as a share of the frame's: 1, or 0.5 for one pixel in four;
   * null to choose by the frame's size.
   */
  setScale(scale: number | null): void;
  /** Leave out the temporal pass, or the filter, to see the kernel's raw frames (step 1). */
  setStages(stages: { temporal?: boolean; filter?: boolean }): void;
  /**
   * Run each stage of the last live frame again, `runs` times back to back, and return
   * the GPU-synced ms per run of each: `gbuffer`, `kernel`, `temporal`, `filter`,
   * `resolve`, `composite`.
   */
  profile(runs?: number): Promise<Record<string, number>>;
  /** Inf or NaN channels in each stage's output after the last frame, by stage. */
  nonFinite(): Promise<Record<string, number>>;
};

const emptyStats: TraceStats = {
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
};

/** Raster only: the tracer needs WebGPU compute, and a GPU to finish a picture in time. */
const rasterOnly: ViewportPathTracing = {
  update() {},
  async converge() {},
  endCapture() {},
  setVisible() {},
  settling: () => false,
  active: () => false,
  opacity: () => 0,
  restart() {},
  stats: () => ({ ...emptyStats }),
  render(_camera, _target, rasterize) {
    rasterize();
  },
  dispose() {},
};

/**
 * Progressive path tracing for the viewport and its captures, on WebGPU compute.
 * While anything moves, raster shows alone; once the view and scene hold still,
 * the traced image gathers samples and fades in over it, with sky light, a soft
 * sun, bounce light and emissive glow that raster cannot show. Everything the
 * tracer leaves out (water, particles, the grid, gizmos) is drawn over it again.
 */
export function createViewportPathTracing(
  renderer: THREE.WebGPURenderer,
  world: THREE.Scene,
  sources: TraceSources,
  /** Loads OIDN and its weights the first time a trace has an image to denoise. */
  loadDenoiser: () => Promise<DenoiseSource> = () =>
    Promise.reject(new Error("No denoiser was given.")),
): ViewportPathTracing {
  if (rendererBackend(renderer) !== "WebGPU" || drawsInSoftware(renderer)) return rasterOnly;
  const tracer = new WebGPUPathTracer(renderer as never);
  tracer.renderDelay = 0;
  tracer.minSamples = 0;
  tracer.fadeDuration = 0;
  tracer.dynamicLowRes = false;
  /** The settings the render bench may change; it puts them back with this. */
  const configure = (changes: TraceBench = {}) => {
    tracer.maxBounces = changes.bounces ?? 4;
    tracer.maxSamples = changes.samples ?? VIEWPORT_SAMPLES;
    tracer.clampIndirect = changes.clampIndirect ?? INDIRECT_CLAMP;
  };
  configure();
  tracer.filterGlossyFactor = 0.5;
  // Rays that leave through glass see the sky; camera rays that miss stay clear for raster's.
  tracer.transmissiveBackground = TRANSMISSIVE_BACKGROUND_ENVIRONMENT;
  // Half float, as the tracer samples it with filtering; zero is zero in either.
  const clearBackground = new THREE.DataTexture(
    new Uint16Array(4),
    1,
    1,
    THREE.RGBAFormat,
    THREE.HalfFloatType,
  );
  clearBackground.mapping = THREE.EquirectangularReflectionMapping;
  clearBackground.minFilter = clearBackground.magFilter = THREE.LinearFilter;
  clearBackground.needsUpdate = true;
  // The tracer presents into whichever target is bound; this one only keeps it off the canvas.
  const scratch = new THREE.RenderTarget(1, 1, { depthBuffer: false });

  const depthCopy = new THREE.DepthTexture(1, 1, THREE.FloatType);
  const depthMap = texture(depthCopy) as unknown as Node;
  const uniforms = {
    opacity: uniform(0),
    fogColor: uniform(new THREE.Color()),
    fogDensity: uniform(0),
    cameraNear: uniform(0.1),
    cameraFar: uniform(100),
    perspective: uniform(1),
    size: uniform(new THREE.Vector2(1, 1)),
  };
  const u = uniforms as unknown as Record<keyof typeof uniforms, Node>;
  const luminance = (color: Node) => dot(color, vec3(0.2126, 0.7152, 0.0722)) as Node;
  /** The tracer's own image, for the coverage of a denoised one. */
  const rawImage = texture(new THREE.Texture()) as unknown as Node;
  /**
   * Draws a traced image over the frame, one material per image kind: the raw
   * tracer target and OIDN's output are different textures. Only the raw image
   * has its stray bright pixels held down; the denoised one is already smooth.
   */
  const createComposite = (denoised: boolean) => {
    const image = texture(new THREE.Texture()) as unknown as Node;
    const material = new THREE.NodeMaterial();
    material.transparent = true;
    material.depthTest = false;
    material.depthWrite = false;
    material.blending = THREE.CustomBlending;
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneMinusSrcAlphaFactor;
    material.blendSrcAlpha = THREE.OneFactor;
    material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    material.fragmentNode = Fn(() => {
      // Float targets can't be filtered; the tracer's rows run top down, like the screen's.
      const pixel = ivec2(screenCoordinate.xy) as Node;
      const limit = ivec2(u.size).sub(1);
      const load = (dx: number, dy: number) =>
        textureLoad(image, clamp(pixel.add(ivec2(dx, dy)), ivec2(0), limit)) as Node;
      const sampled = load(0, 0);
      const color = sampled.rgb.toVar() as Node;
      let coverage = clamp(sampled.a, 0, 1);
      if (denoised) {
        // OIDN's image can hold non-finite values where nothing was traced (the sky of a
        // 1280 × 720 HDRI scene came back black, and depth of field spread it over the
        // whole frame). Coverage comes from the traced image, and a value that isn't a
        // finite colour falls back to the traced one.
        const traced = textureLoad(rawImage, pixel) as Node;
        coverage = clamp(traced.a, 0, 1);
        // Each channel on its own: max() may drop a NaN, and a comparison with one is false.
        const finite = abs(color.r)
          .lessThan(65504)
          .and(abs(color.g).lessThan(65504))
          .and(abs(color.b).lessThan(65504));
        color.assign(select(finite, color, traced.rgb));
      } else {
        // A rare path that finds a small bright emitter leaves one pixel far brighter
        // than any around it; it is held to twice its brightest neighbour.
        let brightest: Node = float(-1);
        for (let y = -1; y <= 1; y++)
          for (let x = -1; x <= 1; x++) {
            if (x === 0 && y === 0) continue;
            const near = load(x, y);
            brightest = max(brightest, select(near.a.greaterThan(0.5), luminance(near.rgb), -1));
          }
        const level = luminance(color);
        const ceiling = brightest.mul(2).add(0.02);
        color.assign(
          select(
            brightest.greaterThanEqual(0).and(level.greaterThan(ceiling)),
            color.mul(ceiling.div(level)),
            color,
          ),
        );
      }
      // FogExp2 as the raster materials apply it, from the scene's depth.
      const depth = depthMap.sample(screenCoordinate.xy.div(u.size)).x;
      const viewZ = select(
        u.perspective.greaterThan(0.5),
        perspectiveDepthToViewZ(depth, u.cameraNear, u.cameraFar),
        orthographicDepthToViewZ(depth, u.cameraNear, u.cameraFar),
      ) as Node;
      const fog = exp(u.fogDensity.mul(u.fogDensity).mul(viewZ).mul(viewZ).negate()).oneMinus();
      const fogged = mix(color, u.fogColor, select(u.fogDensity.greaterThan(0), fog, 0));
      const alpha = coverage.mul(u.opacity);
      return vec4(fogged.mul(alpha), alpha);
    })();
    return { image, material };
  };
  const rawComposite = createComposite(false);
  const denoisedComposite = createComposite(true);
  const quad = new THREE.QuadMesh(rawComposite.material);

  let environment: THREE.DataTexture | undefined;
  let environmentKey = -1;
  const meshes = new Set<THREE.Mesh>();
  const base = new Set<THREE.Object3D>();
  const backdrop = new Set<THREE.Object3D>();
  const hash = createHash();
  /** HDRIs by number, for the hash. */
  const hdriIds = {
    keys: new Map<string, number>(),
    id(key: string) {
      let value = this.keys.get(key);
      if (value === undefined) this.keys.set(key, (value = this.keys.size));
      return value;
    },
  };
  const size = new THREE.Vector2();
  let sceneKey = -1;
  let cameraKey = -1;
  let viewCamera: ViewCamera | null = null;
  let sceneDirty = true;
  let cameraDirty = true;
  let changedAt = -Infinity;
  let failed = false;
  /** A capture's samples, shown in full rather than faded in. */
  let converged = false;
  const progress = createTraceProgress(VIEWPORT_SAMPLES, TRACE_LIMIT_MS);
  const denoiser = createViewportDenoiser(
    renderer,
    denoisingDisabled()
      ? () => Promise.reject(new Error("Denoising is turned off."))
      : loadDenoiser,
  );
  let measuring = false;
  let generation = 0;
  let frames = 0;

  const fail = (cause: unknown) => {
    // Raster stays; a scene the tracer cannot take must not break the viewport.
    failed = true;
    console.error("[catkit] Path tracing stopped:", cause);
  };
  /** The render bench's settings for the capture under way, if any. */
  let bench: TraceBench | null = null;
  const stats: TraceStats = { ...emptyStats };
  /** When the current trace began, for the log. */
  let traceStart = 0;
  const reset = () => {
    generation++;
    traceStart = performance.now();
    progress.reset(traceStart);
    denoiser.reset();
    frames = 0;
    converged = false;
    const { buildMs, setSceneMs, updateTransformsMs } = stats;
    Object.assign(stats, emptyStats, { buildMs, setSceneMs, updateTransformsMs });
  };
  /** Sample counts come back from the GPU a frame or two late. */
  const measure = () => {
    if (measuring) return;
    measuring = true;
    const token = generation;
    void tracer
      .getSampleCountsAsync()
      .then((counts) => {
        if (token === generation) progress.record(counts.min);
      })
      .catch(fail)
      .finally(() => {
        measuring = false;
      });
  };

  const lightingKey = (lighting: TraceLighting) =>
    hash
      .reset()
      .add(lighting.hdri ? hdriIds.id(lighting.hdri.key) : -1)
      .add(lighting.hdri?.rotation ?? 0)
      .add(lighting.hdri?.intensity ?? 1)
      .color(lighting.sky)
      .color(lighting.ground)
      .add(lighting.ambientIntensity)
      .color(lighting.sunColor)
      .add(lighting.sunIntensity)
      .add(lighting.sunDirection.x)
      .add(lighting.sunDirection.y)
      .add(lighting.sunDirection.z)
      .add(lighting.sunRadius)
      .value();

  const classify = () => {
    meshes.clear();
    base.clear();
    backdrop.clear();
    for (const root of sources.roots())
      root.traverse((object) => {
        if (traceable(object)) meshes.add(object);
      });
    for (const object of sources.standIns())
      if (traceable(object)) meshes.add(object as THREE.Mesh);
    for (const object of meshes) base.add(object);
    for (const object of sources.backdrop()) {
      base.add(object);
      backdrop.add(object);
    }
  };

  /** Everything the traced image depends on, apart from the camera. */
  const sceneHash = () => {
    const lighting = sources.lighting();
    hash.reset().add(lightingKey(lighting));
    for (const mesh of meshes) {
      if (!shownInWorld(mesh)) continue;
      hash.add(mesh.id).add(mesh.geometry.id).addAll(mesh.matrixWorld.elements);
      const position = mesh.geometry.getAttribute("position");
      if (position)
        hash.add(
          position instanceof THREE.BufferAttribute ? position.version : position.data.version,
        );
      if (mesh instanceof THREE.InstancedMesh)
        hash.add(mesh.count).add(mesh.instanceMatrix.version);
      if (mesh instanceof THREE.SkinnedMesh)
        for (const bone of mesh.skeleton.bones) hash.addAll(bone.matrixWorld.elements);
      if (mesh.morphTargetInfluences) hash.addAll(mesh.morphTargetInfluences);
      // The material values an edit can change.
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials as THREE.MeshStandardMaterial[])
        hash
          .add(material.version)
          .color(material.color)
          .color(material.emissive)
          .add(material.emissiveIntensity)
          .add(material.roughness)
          .add(material.metalness)
          .add(material.opacity)
          .add(material.map ? material.map.id : -1)
          .add(material.normalMap ? material.normalMap.id : -1)
          .add(material.emissiveMap ? material.emissiveMap.id : -1)
          .add(material.roughnessMap ? material.roughnessMap.id : -1)
          .add(material.alphaMap ? material.alphaMap.id : -1)
          .add((material as THREE.MeshPhysicalMaterial).transmission ?? 0);
    }
    world.traverseVisible((object) => {
      if (!(object instanceof THREE.Light) || object === lighting.sun) return;
      if (object instanceof THREE.HemisphereLight) return;
      hash.addAll(object.matrixWorld.elements).color(object.color).add(object.intensity);
      if (object instanceof THREE.PointLight || object instanceof THREE.SpotLight)
        hash.add(object.distance).add(object.decay);
      if (object instanceof THREE.SpotLight)
        hash.addAll(object.target.matrixWorld.elements).add(object.angle).add(object.penumbra);
    });
    return hash.value();
  };

  // Orbit controls can leave the camera flip-flopping in its last float bits from
  // frame to frame; rounding keeps that from resetting the trace forever.
  /** A capture's size while it gathers samples off the canvas. */
  let captureSize: [number, number] | null = null;
  const cameraHash = (camera: ViewCamera) => {
    if (captureSize) size.set(...captureSize);
    else renderer.getDrawingBufferSize(size);
    hash.reset().add(size.x).add(size.y);
    // "+ 0" turns -0 into 0, which has different bits.
    for (const value of camera.matrixWorld.elements) hash.add(Math.round(value * 1e5) + 0);
    for (const value of camera.projectionMatrix.elements) hash.add(Math.round(value * 1e5) + 0);
    return hash.value();
  };

  /**
   * The tracer reads a scene of its own: views of the traced meshes and the local
   * lights where they stand, and the sky. It walks every object it is given, hidden
   * ones too, so it never sees the world's helpers or the bounds-only meshes batching
   * leaves behind.
   */
  const traceScene = new THREE.Scene();
  traceScene.matrixWorldAutoUpdate = true;
  const posed = new WeakMap<
    THREE.BufferGeometry,
    { weights: string; geometry: THREE.BufferGeometry }
  >();
  const indexOwners = new WeakMap<THREE.BufferAttribute, THREE.BufferGeometry>();
  const build = (camera: ViewCamera) => {
    const begun = performance.now();
    const lighting = sources.lighting();
    const key = lightingKey(lighting);
    if (!environment || key !== environmentKey) {
      environment?.dispose();
      environment = createTraceEnvironmentTexture(lighting);
      environmentKey = key;
    }
    traceScene.clear();
    separateSharedIndices(
      [...meshes].map((mesh) => mesh.geometry),
      indexOwners,
    );
    // Thin glass casts no shadow, so sunlight reaches a room through its windows.
    const glass = new Set<THREE.MeshPhysicalMaterial>();
    for (const mesh of meshes) {
      if (!shownInWorld(mesh) || !mesh.geometry.getAttribute("position")) continue;
      for (const material of [mesh.material].flat())
        if ((material as THREE.MeshPhysicalMaterial).transmission > 0)
          glass.add(material as THREE.MeshPhysicalMaterial);
      traceScene.add(traceView(mesh, posed));
    }
    // The sun is in the sky texture; point and spot lights are traced as they are.
    world.traverseVisible((object) => {
      if (!(object instanceof THREE.PointLight || object instanceof THREE.SpotLight)) return;
      const light = object.clone(false);
      light.matrixAutoUpdate = false;
      light.matrix.copy(object.matrixWorld);
      if (light instanceof THREE.SpotLight && object instanceof THREE.SpotLight) {
        light.target = new THREE.Object3D();
        light.target.position.setFromMatrixPosition(object.target.matrixWorld);
        traceScene.add(light.target);
      }
      traceScene.add(light);
    });
    traceScene.background = clearBackground;
    traceScene.environment = environment;
    try {
      for (const material of glass) Object.assign(material, { castShadow: false });
      const settingScene = performance.now();
      tracer.setScene(traceScene, camera);
      stats.setSceneMs = performance.now() - settingScene;
    } finally {
      for (const material of glass) delete (material as { castShadow?: boolean }).castShadow;
    }
    stats.buildMs = performance.now() - begun;
  };

  /** Start denoising the traced image unless that is under way or done. */
  const denoise = () =>
    bench?.denoise !== false &&
    denoiser.start(
      () => tracer.target,
      traceScene,
      viewCamera!,
      `(${progress.samples()} samples in ${Math.round(performance.now() - traceStart)} ms)`,
    );

  /** Reset on any change; rebuild and sample once the view has held still. */
  const update = (camera: ViewCamera, force = false, sceneChanged = true) => {
    if (failed) return;
    try {
      const now = performance.now();
      if (sceneChanged || force) classify();
      const nextScene = sceneChanged || force ? sceneHash() : sceneKey;
      if (nextScene !== sceneKey) {
        sceneKey = nextScene;
        sceneDirty = true;
        changedAt = now;
      }
      const nextCamera = cameraHash(camera);
      if (nextCamera !== cameraKey || camera !== viewCamera) {
        cameraKey = nextCamera;
        viewCamera = camera;
        cameraDirty = true;
        changedAt = now;
      }
      if (!force && now - changedAt < SETTLE_MS) return;
      if (sceneDirty) build(camera);
      else if (cameraDirty) {
        tracer.setCamera(camera);
        tracer.updateCamera();
      }
      if (sceneDirty || cameraDirty) reset();
      sceneDirty = cameraDirty = false;
      // Done at its samples or its time limit: denoise what it gathered, then nothing more
      // to draw until a change. The tracer's own gate never fires at the time limit.
      if (progress.done(now)) {
        stats.samples = progress.samples();
        stats.traceMs ||= now - traceStart;
        if (progress.samples() > 0) denoise();
        return;
      }
      tracer.frameBudget = VIEWPORT_PATHS;
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(scratch);
      try {
        tracer.renderSample();
      } finally {
        renderer.setRenderTarget(previous);
      }
      frames++;
      if (frames % 4 === 1) measure();
    } catch (cause) {
      fail(cause);
    }
  };

  /** Denoise the capture's samples now, within a time limit; a pass that overruns is dropped. */
  const settleDenoise = async (signal?: AbortSignal) => {
    const limit = performance.now() + CAPTURE_DENOISE_LIMIT_MS;
    denoise();
    while (!denoiser.settled() && performance.now() < limit) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      signal?.throwIfAborted();
    }
    // Unfinished, the pass would keep the GPU busy and its partial result must not show.
    if (!denoiser.ready()) denoiser.reset();
  };

  const opacity = () => {
    if (failed || sceneDirty || cameraDirty) return 0;
    const samples = progress.samples();
    // A denoised image is clean at any count, so it shows in full.
    if (converged || denoiser.ready()) return samples > 0 ? 1 : 0;
    return THREE.MathUtils.clamp((samples - FADE_START) / (FADE_END - FADE_START), 0, 1);
  };

  /** The library's switch between its backends, which it keeps private. */
  const useMegakernel = (value: boolean) =>
    (tracer as unknown as { useMegakernel(value: boolean): void }).useMegakernel(value);

  const restart = () => {
    cameraDirty = true;
    changedAt = performance.now();
  };

  /** The render bench's settings, until `endCapture`; the trace starts over with them. */
  const useBench = (settings: TraceBench) => {
    bench = settings;
    // A fresh backend has the library's defaults; `configure` sets CatKit's again.
    if (settings.megakernel !== undefined) useMegakernel(settings.megakernel);
    configure(settings);
    if (settings.rebuild === "cold")
      for (const mesh of meshes) delete (mesh.geometry as { boundsTree?: unknown }).boundsTree;
    if (settings.rebuild) sceneDirty = true;
    restart();
  };

  const assignLayers = () => {
    world.traverseVisible((object) => {
      if (object instanceof THREE.Light) {
        object.layers.enable(BASE_LAYER);
        object.layers.enable(OVERLAY_LAYER);
      } else if (drawable(object)) {
        const inBase = base.has(object);
        if (inBase) object.layers.enable(BASE_LAYER);
        else object.layers.disable(BASE_LAYER);
        if (inBase) object.layers.disable(OVERLAY_LAYER);
        else object.layers.enable(OVERLAY_LAYER);
      }
    });
  };

  return {
    update: (camera, sceneChanged) => update(camera, false, sceneChanged),
    async converge(camera, options = {}) {
      const { deadline = Infinity, signal } = options;
      signal?.throwIfAborted();
      if (options.size) {
        captureSize = options.size;
        tracer.synchronizeRenderSize = false;
        tracer.setSize(...options.size);
      }
      // The bench's settings each reset the tracer, so they come before the trace starts over.
      const entered = performance.now();
      if (options.bench) useBench(options.bench);
      update(camera, true);
      if (failed) return;
      if (bench?.rebuild) {
        const moving = performance.now();
        tracer.updateTransforms();
        stats.updateTransformsMs = performance.now() - moving;
      }
      if (bench?.seed) {
        const backend = (
          tracer as unknown as { _pathTracer: { seed?: number; kernel?: { seed: number } } }
        )._pathTracer;
        if (backend.kernel) backend.kernel.seed = bench.seed;
        else backend.seed = bench.seed;
      }
      const [width, height] = captureSize ?? renderer.getDrawingBufferSize(size).toArray();
      tracer.frameBudget = bench?.paths ?? Math.min(MAX_PATHS, width * height);
      const wanted = bench?.samples === 0 ? Infinity : (bench?.samples ?? CAPTURE_SAMPLES);
      const budget = bench?.budgetMs ?? CAPTURE_BUDGET_MS;
      const limit = budget + CAPTURE_LIMIT_MS - CAPTURE_BUDGET_MS;
      Object.assign(stats, { width, height });
      // The first round compiles the tracer and builds its scene; the budget starts after it.
      const begun = performance.now();
      let start = Infinity;
      let startSamples = 0;
      try {
        while (
          performance.now() - Math.min(start, performance.now()) < budget &&
          performance.now() - begun < limit &&
          performance.now() < deadline
        ) {
          const previous = renderer.getRenderTarget();
          renderer.setRenderTarget(scratch);
          // The bench times its first round alone: compile and uploads, apart from tracing.
          const rounds = bench && start === Infinity ? 1 : (bench?.rounds ?? CAPTURE_ROUNDS);
          try {
            for (let step = 0; step < rounds; step++) tracer.renderSample();
          } finally {
            renderer.setRenderTarget(previous);
          }
          // Waiting for the GPU makes the budget measure real work.
          await gpuIdle(renderer);
          signal?.throwIfAborted();
          const now = performance.now();
          const counts = await tracer.getSampleCountsAsync();
          progress.record(counts.min);
          Object.assign(stats, { samples: counts.min, meanSamples: counts.avg });
          if (start === Infinity) {
            start = now;
            startSamples = counts.avg;
            stats.firstRoundMs = now - entered;
          } else {
            stats.rounds += rounds;
            stats.gatherMs = now - start;
            stats.gatherSamples = counts.avg - startSamples;
          }
          if (progress.samples() >= wanted) break;
        }
        converged = true;
        const gathered = performance.now();
        stats.traceMs = gathered - entered;
        // The saved image is the denoised one; if OIDN can't run, it is the raw samples.
        if (progress.samples() > 0 && bench?.denoise !== false) await settleDenoise(signal);
        stats.denoiseMs = performance.now() - gathered;
        console.info(
          `[catkit] Capture ${width}×${height}: ${progress.samples()} samples in ${Math.round(gathered - begun)} ms (compile included), denoise ${Math.round(performance.now() - gathered)} ms${denoiser.ready() ? "" : " (not applied)"}`,
        );
      } catch (cause) {
        // A cancelled capture leaves the tracer working; only a GPU failure stops it.
        if (signal?.aborted) throw cause;
        fail(cause);
      }
    },
    endCapture() {
      if (bench) {
        if (bench.megakernel) useMegakernel(false);
        bench = null;
        configure();
        restart();
      }
      if (!captureSize) return;
      captureSize = null;
      tracer.synchronizeRenderSize = true;
    },
    restart,
    stats: () => ({ ...stats, denoised: denoiser.ready() }),
    linearImage: () => tracer.target,
    setVisible(visible) {
      if (visible) progress.resume(performance.now());
      else progress.pause(performance.now());
    },
    settling: () => !failed && sceneDirty,
    active: () =>
      !failed &&
      (sceneDirty || cameraDirty || !progress.done(performance.now()) || denoiser.busy()),
    opacity,
    render(camera, target, rasterize, depth) {
      const amount = opacity();
      const raw = tracer.target;
      const image = amount > 0 ? (denoiser.texture() ?? raw) : raw;
      // The traced pixels map one to one onto the target, so only a matching size composites.
      if (
        amount === 0 ||
        !image ||
        image.width !== target.width ||
        image.height !== target.height
      ) {
        rasterize();
        return;
      }
      assignLayers();
      const fog = world.fog instanceof THREE.FogExp2 && world.fog.density > 0 ? world.fog : null;
      const autoClear = renderer.autoClear;
      const mask = camera.layers.mask;
      const background = world.background;
      try {
        camera.layers.set(BASE_LAYER);
        renderer.setRenderTarget(target);
        rasterize();
        renderer.autoClear = false;
        // A bench image keeps every bright pixel, as the denoised image does.
        const held = image === raw && !bench;
        const composite = held ? rawComposite : denoisedComposite;
        composite.image.value = image;
        rawImage.value = raw;
        quad.material = composite.material;
        uniforms.opacity.value = amount;
        uniforms.size.value.set(target.width, target.height);
        uniforms.fogDensity.value = fog?.density ?? 0;
        if (fog) {
          if (
            depthCopy.image.width !== depth.image.width ||
            depthCopy.image.height !== depth.image.height
          ) {
            depthCopy.image.width = depth.image.width;
            depthCopy.image.height = depth.image.height;
            depthCopy.needsUpdate = true;
          }
          renderer.copyTextureToTexture(depth, depthCopy);
          uniforms.fogColor.value.copy(fog.color);
          uniforms.cameraNear.value = camera.near;
          uniforms.cameraFar.value = camera.far;
          uniforms.perspective.value = camera instanceof THREE.OrthographicCamera ? 0 : 1;
        }
        renderer.setRenderTarget(target);
        quad.render(renderer);
        camera.layers.set(OVERLAY_LAYER);
        // A background would clear over the traced image.
        world.background = null;
        renderer.render(world, camera);
      } finally {
        camera.layers.mask = mask;
        world.background = background;
        renderer.autoClear = autoClear;
      }
    },
    dispose() {
      denoiser.dispose();
      tracer.dispose();
      rawComposite.material.dispose();
      denoisedComposite.material.dispose();
      depthCopy.dispose();
      scratch.dispose();
      clearBackground.dispose();
      environment?.dispose();
    },
  };
}
