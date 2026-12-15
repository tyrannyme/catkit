import * as THREE from "three/webgpu";
import { tsl, type ShaderNode } from "./tsl.ts";
import type { ResolvedPostprocessing } from "../shared/scene-postprocessing.ts";

const {
  Fn,
  Loop,
  abs,
  clamp,
  cos,
  float,
  floor,
  fract,
  max,
  min,
  mix,
  orthographicDepthToViewZ,
  perspectiveDepthToViewZ,
  select,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uv,
  vec2,
  vec4,
} = tsl;

type Node = ShaderNode;
type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

/** Signed circle of confusion: negative is in front of the focal plane. */
export function lensCircleOfConfusion(depth: number, focus: number, aperture: number): number {
  return THREE.MathUtils.clamp(((depth - focus) / Math.max(depth, 0.001)) * aperture * 4, -1, 1);
}

const TAPS = 96;
const placeholder = new THREE.Texture();

/**
 * HDR disk bokeh with separate foreground/background gathers and a full-res sharp
 * layer: a half-resolution prefilter, one gather and a composite. The scene's own
 * depth buffer drives the lens, so it costs no extra scene render.
 */
export class ViewportDepthOfFieldPass {
  enabled = false;
  readonly prefilterTarget = new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    depthBuffer: false,
  });
  readonly blurTarget = this.prefilterTarget.clone();
  readonly uniforms = {
    cameraNear: uniform(0.01),
    cameraFar: uniform(500),
    perspective: uniform(1),
    focusDistance: uniform(10),
    aperture: uniform(0.35),
    maxRadius: uniform(16),
    radiusUv: uniform(new THREE.Vector2()),
    resolution: uniform(new THREE.Vector2()),
    texel: uniform(new THREE.Vector2(1, 1)),
    blurTexel: uniform(new THREE.Vector2()),
  };
  private readonly color = texture(placeholder) as unknown as Node;
  private readonly depth = texture(placeholder) as unknown as Node;
  private readonly prefilterMaterial = new THREE.NodeMaterial();
  private readonly gatherMaterial = new THREE.NodeMaterial();
  private readonly compositeMaterial = new THREE.NodeMaterial();
  private readonly quad = new THREE.QuadMesh(new THREE.NodeMaterial());
  private width = 1;
  private height = 1;

  constructor() {
    const u = this.uniforms as unknown as Record<keyof ViewportDepthOfFieldPass["uniforms"], Node>;
    const circleOfConfusion = (at: Node) => {
      const depth = this.depth.sample(at).x;
      const viewDepth = select(
        u.perspective.greaterThan(0.5),
        perspectiveDepthToViewZ(depth, u.cameraNear, u.cameraFar),
        orthographicDepthToViewZ(depth, u.cameraNear, u.cameraFar),
      ).negate() as Node;
      return clamp(
        viewDepth.sub(u.focusDistance).div(max(viewDepth, 0.001)).mul(u.aperture).mul(4),
        -1,
        1,
      ) as Node;
    };
    for (const material of [this.prefilterMaterial, this.gatherMaterial, this.compositeMaterial]) {
      material.depthTest = false;
      material.depthWrite = false;
    }
    this.prefilterMaterial.fragmentNode = Fn(() => {
      const color = vec4(0).toVar() as Node;
      const coc = float(0).toVar() as Node;
      for (const [x, y] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const) {
        const at = (uv() as Node).add(vec2(x - 0.5, y - 0.5).mul(u.texel));
        color.addAssign(this.color.sample(at).mul(0.25));
        const sampleCoc = circleOfConfusion(at);
        coc.assign(select(abs(sampleCoc).greaterThan(abs(coc)), sampleCoc, coc));
      }
      return vec4(color.rgb, coc);
    })();
    const source = texture(this.prefilterTarget.texture) as unknown as Node;
    this.gatherMaterial.fragmentNode = Fn(() => {
      const at = uv() as Node;
      const center = source.sample(at) as Node;
      const farColor = center.rgb.toVar() as Node;
      const farWeight = float(1).toVar() as Node;
      const nearColor = vec4(0).rgb.toVar() as Node;
      const nearWeight = float(0).toVar() as Node;
      // A fixed low-discrepancy disk keeps captures deterministic, with circular
      // highlights instead of the cross-shaped taps of separable Gaussian blur.
      const pixel = floor(at.mul(u.resolution)) as Node;
      const rotation = fract(
        fract(pixel.x.mul(0.06711056).add(pixel.y.mul(0.00583715))).mul(52.9829189),
      ).mul(6.2831853);
      Loop(TAPS, ({ i }: { i: Node }) => {
        const index = float(i);
        const radius = sqrt(index.add(0.5).div(TAPS)) as Node;
        const angle = index.mul(2.39996323).add(rotation);
        const offset = vec2(cos(angle), sin(angle)).mul(radius).mul(u.radiusUv);
        const sampleValue = source.sample(clamp(at.add(offset), vec2(0), vec2(1))) as Node;
        // Focused silhouettes never pull defocused background over their edge.
        const farRadius = max(0, min(center.a, sampleValue.a)) as Node;
        const farAmount = smoothstep(farRadius.sub(0.035), farRadius.add(0.035), radius).oneMinus();
        farColor.addAssign(sampleValue.rgb.mul(farAmount));
        farWeight.addAssign(farAmount);
        // Nearby blurred geometry may spread across the focal plane naturally.
        const nearRadius = max(0, sampleValue.a.negate()) as Node;
        const nearAmount = smoothstep(
          nearRadius.sub(0.035),
          nearRadius.add(0.035),
          radius,
        ).oneMinus();
        nearColor.addAssign(sampleValue.rgb.mul(nearAmount));
        nearWeight.addAssign(nearAmount);
      });
      const coverage = min(1, nearWeight.div(TAPS).mul(2)).toVar() as Node;
      coverage.assign(
        select(
          center.a.lessThan(-0.05),
          max(coverage, smoothstep(0.05, 0.3, center.a.negate())),
          coverage,
        ),
      );
      return vec4(
        mix(farColor.div(farWeight), nearColor.div(max(nearWeight, 0.0001)), coverage),
        coverage,
      );
    })();
    const blurred = texture(this.blurTarget.texture) as unknown as Node;
    this.compositeMaterial.fragmentNode = Fn(() => {
      const at = uv() as Node;
      const sharp = this.color.sample(at) as Node;
      const soft = blurred
        .sample(at.add(vec2(-0.5, -0.5).mul(u.blurTexel)))
        .add(blurred.sample(at.add(vec2(0.5, -0.5).mul(u.blurTexel))))
        .add(blurred.sample(at.add(vec2(-0.5, 0.5).mul(u.blurTexel))))
        .add(blurred.sample(at.add(vec2(0.5, 0.5).mul(u.blurTexel))))
        .mul(0.25) as Node;
      const amount = max(smoothstep(0.5, 1.5, abs(circleOfConfusion(at)).mul(u.maxRadius)), soft.a);
      return vec4(mix(sharp.rgb, soft.rgb, amount), sharp.a);
    })();
  }

  configure(camera: ViewCamera, settings: ResolvedPostprocessing) {
    this.enabled = settings.depthOfField && settings.aperture > 0 && settings.maxBlur > 0;
    const u = this.uniforms;
    u.cameraNear.value = camera.near;
    u.cameraFar.value = camera.far;
    u.perspective.value = camera instanceof THREE.PerspectiveCamera ? 1 : 0;
    u.focusDistance.value = settings.focusDistance;
    u.aperture.value = settings.aperture;
    const radius = (settings.maxBlur * this.height) / 1080;
    u.maxRadius.value = radius;
    u.radiusUv.value.set(radius / this.width, radius / this.height);
  }

  setSize(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.prefilterTarget.setSize(
      Math.max(1, Math.ceil(width / 2)),
      Math.max(1, Math.ceil(height / 2)),
    );
    this.blurTarget.setSize(this.prefilterTarget.width, this.prefilterTarget.height);
    const u = this.uniforms;
    u.resolution.value.set(this.prefilterTarget.width, this.prefilterTarget.height);
    u.blurTexel.value.set(1 / this.blurTarget.width, 1 / this.blurTarget.height);
    u.texel.value.set(1 / width, 1 / height);
  }

  /** Blur `color` by the lens into `output`, reading the scene depth. */
  render(
    renderer: THREE.WebGPURenderer,
    color: THREE.Texture,
    depth: THREE.Texture,
    output: THREE.RenderTarget,
  ) {
    this.color.value = color;
    this.depth.value = depth;
    for (const [material, target] of [
      [this.prefilterMaterial, this.prefilterTarget],
      [this.gatherMaterial, this.blurTarget],
      [this.compositeMaterial, output],
    ] as const) {
      this.quad.material = material;
      renderer.setRenderTarget(target);
      this.quad.render(renderer);
    }
  }

  dispose() {
    this.prefilterTarget.dispose();
    this.blurTarget.dispose();
    this.prefilterMaterial.dispose();
    this.gatherMaterial.dispose();
    this.compositeMaterial.dispose();
  }
}
