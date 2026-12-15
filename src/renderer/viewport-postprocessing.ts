import * as THREE from "three/webgpu";
import { tsl, type ShaderNode } from "./tsl.ts";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { smaa } from "three/addons/tsl/display/SMAANode.js";
import { ViewportDepthOfFieldPass } from "./viewport-depth-of-field.ts";
import { createStillAccumulation } from "./viewport-progress.ts";
import { beginFrame, drawsInSoftware } from "./viewport-renderer.ts";
import type { ViewportPathTracing } from "./viewport-path-tracing.ts";
import { resolvePostprocessing, type ScenePostprocessing } from "../shared/scene-postprocessing.ts";

const {
  Fn,
  clamp,
  dot,
  float,
  getViewPosition,
  mix,
  renderOutput,
  smoothstep,
  texture,
  uniform,
  uv,
  vec3,
  vec4,
} = tsl;

type Node = ShaderNode;
type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

/** Jittered frames a still view gathers for its anti-aliasing, and so does a capture. */
export const ACCUMULATION_SAMPLES = 16;

/** The same without a GPU, where each of those frames takes seconds. */
export const SOFTWARE_ACCUMULATION_SAMPLES = 4;

/** AO is deliberately bounded: high resolution exports need sharp color, not 4K noise. */
export function occlusionScale(width: number, height: number): number {
  return Math.min(0.5, 1280 / Math.max(width, height, 1));
}

/** Halton (2, 3) offsets inside the pixel, centred on it. The first sample is the centre. */
export function jitterOffset(index: number): [number, number] {
  if (index === 0) return [0, 0];
  const halton = (value: number, base: number) => {
    let result = 0;
    let fraction = 1 / base;
    for (let rest = value; rest > 0; rest = Math.floor(rest / base), fraction /= base)
      result += fraction * (rest % base);
    return result;
  };
  return [halton(index, 2) - 0.5, halton(index, 3) - 0.5];
}

/** The graded output: vignette, saturation and contrast after tone mapping, as before. */
function grade(
  color: Node,
  settings: { vignette: Node; saturation: Node; contrast: Node },
): THREE.Node {
  return Fn(() => {
    const luminance = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
    const saturated = mix(vec3(luminance), color.rgb, settings.saturation) as Node;
    const contrasted = saturated.sub(0.5).mul(settings.contrast).add(0.5) as Node;
    const centered = (uv() as Node).sub(0.5).mul(1.41421356) as Node;
    const edge = smoothstep(0.2, 1, dot(centered, centered));
    const vignetted = contrasted.mul(float(1).sub(settings.vignette.mul(edge)));
    return vec4(clamp(vignetted, 0, 1), color.a);
  })();
}

function renderTarget(depth = false) {
  return new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    depthBuffer: depth,
    ...(depth ? { depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType) } : {}),
  });
}

/**
 * One render path for the editor, agent previews and full resolution captures.
 * The scene draws once into an HDR target whose depth feeds ambient occlusion, depth
 * of field and the traced image's fog. Then bloom, tone mapping and grading, and
 * last anti-aliasing: SMAA while anything moves, and once the view holds still,
 * jittered frames averaged into a supersampled image.
 */
export function createViewportPostprocessing(
  renderer: THREE.WebGPURenderer,
  world: THREE.Scene,
  tracing?: ViewportPathTracing,
) {
  let settings = resolvePostprocessing();
  // Shadows, reflections and the frame's passes each read the world. The viewport
  // updates its matrices when the scene changed, instead of every one of those renders.
  world.matrixWorldAutoUpdate = false;

  const scene = renderTarget(true);
  const effects = [renderTarget(), renderTarget()] as const;
  const frame = renderTarget();
  const history = [renderTarget(), renderTarget()] as const;
  const quad = new THREE.QuadMesh(new THREE.NodeMaterial());

  const uniforms = {
    occlusion: uniform(0),
    /** How many pixels the occlusion's radius covers a metre from the eye. */
    occlusionReach: uniform(0),
    vignette: uniform(0),
    saturation: uniform(1),
    contrast: uniform(1),
    weight: uniform(1),
  };
  const u = uniforms as unknown as Record<keyof typeof uniforms, Node>;

  // Ambient occlusion multiplies the scene colour, as SSAO did.
  const sceneColor = texture(scene.texture) as unknown as Node;
  const sceneDepth = texture(scene.depthTexture!) as unknown as Node;
  let occlusion: { camera: ViewCamera; node: Node; material: THREE.NodeMaterial } | null = null;
  const occlusionFor = (camera: ViewCamera) => {
    if (occlusion?.camera === camera) return occlusion;
    occlusion?.node.dispose();
    occlusion?.material.dispose();
    const node = ao(sceneDepth, null as never, camera) as unknown as Node;
    node.samples.value = 16;
    const material = new THREE.NodeMaterial();
    const amount = (node.getTextureNode() as Node).sample(uv()).r;
    // Far away the radius covers less than a pixel, and what is left is the depth's rounding,
    // drawn as streaks over flat ground.
    const inverse = uniform(camera.projectionMatrixInverse) as unknown as Node;
    const away =
      "isPerspectiveCamera" in camera
        ? (getViewPosition(uv(), sceneDepth.r, inverse as never) as unknown as Node).z.negate()
        : float(1);
    const visible = smoothstep(1, 3, u.occlusionReach.div(away));
    material.fragmentNode = vec4(
      sceneColor.rgb.mul(mix(1, amount, u.occlusion.mul(visible))),
      sceneColor.a,
    );
    return (occlusion = { camera, node, material });
  };
  const depthOfField = new ViewportDepthOfFieldPass();

  // Bloom, tone mapping and grading, from whichever target the effects ended in.
  const graded = texture(scene.texture) as unknown as Node;
  let bloomNode: Node | null = null;
  const output = new THREE.RenderPipeline(renderer);
  output.outputColorTransform = false;
  let outputKey = "";
  const updateOutput = (bloomOn: boolean) => {
    const key = `${bloomOn}`;
    if (key === outputKey) return;
    outputKey = key;
    let color: Node = graded;
    if (bloomOn) {
      bloomNode ??= bloom(graded, 0, 0, 0) as unknown as Node;
      color = graded.add(bloomNode);
    }
    output.outputNode = grade(
      renderOutput(color, renderer.toneMapping, renderer.outputColorSpace) as Node,
      u,
    );
    output.needsUpdate = true;
  };

  // The finished frame reaches the canvas through SMAA, or as the running average.
  const framed = texture(frame.texture) as unknown as Node;
  const moving = new THREE.RenderPipeline(renderer, smaa(framed) as unknown as Node);
  moving.outputColorTransform = false;
  const averaged = texture(history[0].texture) as unknown as Node;
  const averagedOutput = new THREE.RenderPipeline(renderer, averaged);
  averagedOutput.outputColorTransform = false;
  const accumulate = new THREE.NodeMaterial();
  const previous = texture(history[1].texture) as unknown as Node;
  accumulate.fragmentNode = mix(previous, framed, u.weight);
  accumulate.depthTest = accumulate.depthWrite = false;

  const size = new THREE.Vector2();
  let width = 0;
  let height = 0;
  const samples = drawsInSoftware(renderer) ? SOFTWARE_ACCUMULATION_SAMPLES : ACCUMULATION_SAMPLES;
  const still = createStillAccumulation(samples);
  let current = 0;
  let viewKey = "";
  let dirty = true;

  const resize = () => {
    renderer.getDrawingBufferSize(size);
    if (size.x === width && size.y === height) return;
    width = size.x;
    height = size.y;
    for (const target of [scene, ...effects, frame, ...history]) target.setSize(width, height);
    depthOfField.setSize(width, height);
    dirty = true;
  };

  const fullscreen = (material: THREE.Material, target: THREE.RenderTarget | null) => {
    quad.material = material;
    renderer.setRenderTarget(target);
    quad.render(renderer);
  };

  /** The scene and its effects, tone mapped and graded, into `frame`. */
  const renderFrame = (camera: ViewCamera, jitter: [number, number]) => {
    beginFrame(renderer);
    const autoClear = renderer.autoClear;
    renderer.autoClear = true;
    if (jitter[0] || jitter[1])
      camera.setViewOffset(width, height, jitter[0], jitter[1], width, height);
    try {
      renderer.setRenderTarget(scene);
      const rasterize = () => renderer.render(world, camera);
      if (tracing) tracing.render(camera, scene, rasterize, scene.depthTexture!);
      else rasterize();
    } finally {
      if (jitter[0] || jitter[1]) camera.clearViewOffset();
    }
    let source: THREE.RenderTarget = scene;
    let spare = 0;
    if (settings.enabled) {
      // The traced image has real occlusion, so screen-space AO fades out under it.
      const strength = settings.ambientOcclusion * (1 - (tracing?.opacity() ?? 0));
      if (strength > 0) {
        const pass = occlusionFor(camera);
        pass.node.resolutionScale = occlusionScale(width, height);
        pass.node.radius.value = settings.aoRadius;
        uniforms.occlusion.value = strength;
        uniforms.occlusionReach.value =
          (settings.aoRadius * camera.projectionMatrix.elements[5]! * height) / 2;
        fullscreen(pass.material, effects[spare]!);
        source = effects[spare]!;
        spare = 1 - spare;
      }
      depthOfField.configure(camera, settings);
      if (depthOfField.enabled) {
        depthOfField.render(renderer, source.texture, scene.depthTexture!, effects[spare]!);
        source = effects[spare]!;
      }
    }
    const bloomOn = settings.enabled && settings.bloomStrength > 0;
    updateOutput(bloomOn);
    if (bloomOn && bloomNode) {
      bloomNode.strength.value = settings.bloomStrength;
      bloomNode.radius.value = settings.bloomRadius;
      bloomNode.threshold.value = settings.bloomThreshold;
    }
    uniforms.vignette.value = settings.enabled ? settings.vignette : 0;
    uniforms.saturation.value = settings.enabled ? settings.saturation : 1;
    uniforms.contrast.value = settings.enabled ? settings.contrast : 1;
    graded.value = source.texture;
    renderer.setRenderTarget(frame);
    output.render();
    renderer.autoClear = autoClear;
  };

  /** Fold `frame` into the running average. */
  const fold = () => {
    uniforms.weight.value = 1 / (still.samples() + 1);
    const target = history[current]!;
    previous.value = history[1 - current]!.texture;
    fullscreen(accumulate, target);
    averaged.value = target.texture;
    current = 1 - current;
    still.add();
  };

  const present = () => {
    renderer.setRenderTarget(null);
    if (still.samples() > 1) averagedOutput.render();
    else moving.render();
  };

  const cameraKey = (camera: ViewCamera) =>
    [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, width, height]
      .map((value) => Math.round(value * 1e5))
      .join();

  return {
    update(value?: ScenePostprocessing) {
      settings = resolvePostprocessing(value);
      dirty = true;
    },
    /** Something besides the camera changed, so the still image starts over. */
    invalidate() {
      dirty = true;
    },
    /** Whether a still view is still gathering anti-aliasing samples. */
    accumulating: () => still.gathering(),
    /** Compile an object's shaders in parallel, for the target the scene draws into. */
    compile(object: THREE.Object3D, camera: ViewCamera): Promise<unknown> {
      const previousTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(scene);
      try {
        return renderer.compileAsync(object, camera, world);
      } finally {
        renderer.setRenderTarget(previousTarget);
      }
    },
    /**
     * Draw one frame. A view that held still since the last one adds a jittered
     * sample to its average; anything else starts the average over.
     */
    draw(camera: ViewCamera, sceneChanged = true) {
      resize();
      tracing?.update(camera, sceneChanged);
      const key = cameraKey(camera);
      // A traced image that is still gathering changes every frame.
      if (dirty || key !== viewKey || tracing?.active()) still.restart();
      dirty = false;
      viewKey = key;
      if (still.complete()) {
        present();
        return;
      }
      renderFrame(camera, jitterOffset(still.samples()));
      fold();
      present();
    },
    /** A capture's frame: every anti-aliasing sample at once, then the canvas. */
    drawStill(camera: ViewCamera) {
      resize();
      tracing?.update(camera);
      still.restart();
      for (let index = 0; index < samples; index++) {
        renderFrame(camera, jitterOffset(index));
        fold();
      }
      viewKey = cameraKey(camera);
      dirty = false;
      present();
    },
    sceneTarget: scene,
    dispose() {
      for (const target of [scene, ...effects, frame, ...history]) target.dispose();
      occlusion?.node.dispose();
      occlusion?.material.dispose();
      bloomNode?.dispose();
      depthOfField.dispose();
      output.dispose();
      moving.dispose();
      averagedOutput.dispose();
      accumulate.dispose();
    },
  };
}

export type ViewportPostprocessing = ReturnType<typeof createViewportPostprocessing>;
