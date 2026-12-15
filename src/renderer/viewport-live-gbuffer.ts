import * as THREE from "three/webgpu";
import { tsl, type ShaderNode } from "./tsl.ts";

const {
  abs,
  attenuationDistance,
  cameraWorldMatrix,
  diffuseColor,
  float,
  frontFacing,
  hash,
  ior,
  materialEmissive,
  materialMetalness,
  materialRoughness,
  mrt,
  normalWorld,
  positionView,
  screenCoordinate,
  select,
  thickness,
  transmission,
  uint,
  uniform,
  vec2,
  vec3,
  vec4,
} = tsl;

type Node = ShaderNode;

/**
 * The G-buffer the live trace starts from: what the camera sees, drawn by raster with
 * the scene's own materials, so primary visibility costs one scene pass instead of a
 * ray per pixel. WebGPU's default limit is 32 bytes of colour attachments per pixel,
 * and rgba8 costs as much as rgba16f there, so it packs into exactly 32. Each texture's
 * channels (the kernel and the resolve decode them):
 *
 * - `gNormal` rgba16f: xy = octahedral shading normal (normal maps applied, on the side
 *   facing the camera), zw = octahedral face normal, facing the camera.
 * - `gAlbedo` rgba16f: rgb = base colour (linear, map and vertex colours applied),
 *   a = transmission.
 * - `gMaterial` rgba16f: r = roughness, g = metalness (both before raster's geometric
 *   roughness), b = flags + 4 × round((ior - 1) × 100) (flag bit 0 thin-walled glass,
 *   bit 1 back face), a = emissive red.
 * - `viewZ` r32f: view-space z (negative in front of the camera), 0 where nothing is.
 * - `gEmissive` rg16f: emissive green and blue (emissive × intensity × map).
 * - depth: Depth32F, copied into the frame's own depth for the overlays, fog and effects.
 */
export const GBUFFER_NAMES = ["gNormal", "gAlbedo", "gMaterial", "viewZ", "gEmissive"] as const;
export type GBufferName = (typeof GBUFFER_NAMES)[number];

/** Octahedral encoding of a unit vector into [-1, 1]². */
export function octEncode(normal: Node): Node {
  const n = normal as Node;
  const l1 = abs(n.x).add(abs(n.y)).add(abs(n.z));
  const p = n.xy.div(l1) as Node;
  const signs = vec2(
    select(p.x.greaterThanEqual(0), 1, -1),
    select(p.y.greaterThanEqual(0), 1, -1),
  );
  const folded = float(1).sub(abs(p.yx)).mul(signs);
  return select(n.z.lessThan(0), folded, p);
}

export type LiveGBuffer = ReturnType<typeof createLiveGBuffer>;

type MeshMaterial = THREE.Material | THREE.Material[];

export function createLiveGBuffer() {
  const target = new THREE.RenderTarget(1, 1, {
    count: GBUFFER_NAMES.length,
    type: THREE.HalfFloatType,
    depthBuffer: true,
    depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType),
  });
  const textures = {} as Record<GBufferName, THREE.Texture>;
  target.textures.forEach((texture, index) => {
    const name = GBUFFER_NAMES[index]!;
    texture.name = name;
    texture.minFilter = texture.magFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    if (name === "viewZ") {
      texture.type = THREE.FloatType;
      texture.format = THREE.RedFormat;
    }
    if (name === "gEmissive") texture.format = THREE.RGFormat;
    textures[name] = texture;
  });

  /** 1 for an orthographic camera, which faces every pixel the same way. */
  const orthographic = uniform(0) as Node;
  // The face normal from screen-space derivatives, turned to face the camera.
  const toViewer = select(
    orthographic.greaterThan(0.5),
    vec3(0, 0, 1),
    (positionView as Node).negate(),
  ) as Node;
  const flatView = (positionView as Node)
    .dFdx()
    .cross((positionView as Node).dFdy())
    .normalize();
  const facing = select(flatView.dot(toViewer).lessThan(0), flatView.negate(), flatView);
  const faceWorld = (cameraWorldMatrix as Node).mul(vec4(facing, 0)).xyz.normalize();
  // Glass with no thickness and no attenuation is thin walled, as the tracer's materials say.
  const solid = (thickness as Node)
    .greaterThan(0)
    .or(
      (attenuationDistance as Node)
        .greaterThan(0)
        .and((attenuationDistance as Node).lessThan(1e30)),
    );
  const thin = (transmission as Node).greaterThan(0).and(solid.not());
  const flags = float(select(thin, 1, 0)).add(select(frontFacing as Node, 0, 2));
  // Standard materials never set the IOR, and three leaves it at zero: glTF's 1.5.
  const iorHundredths = select(
    (ior as Node).greaterThanEqual(1),
    (ior as Node).sub(1).mul(100).round().clamp(0, 400),
    50,
  );
  const emission = materialEmissive as Node;

  const node = mrt({
    gNormal: vec4(octEncode((normalWorld as Node).normalize()), octEncode(faceWorld)),
    gAlbedo: vec4((diffuseColor as Node).rgb.max(0), (transmission as Node).clamp(0, 1)),
    gMaterial: vec4(
      (materialRoughness as Node).clamp(0, 1),
      (materialMetalness as Node).clamp(0, 1),
      flags.add(iorHundredths.mul(4)),
      emission.r,
    ),
    viewZ: vec4((positionView as Node).z, 0, 0, 0),
    gEmissive: vec4(emission.g, emission.b, 0, 0),
  }) as Node & { setClearColor(name: string, color: THREE.Color | number, alpha?: number): void };
  for (const name of GBUFFER_NAMES) node.setClearColor(name, 0, 0);

  // Alpha-blended materials would blend every G-buffer channel with what lies behind them.
  // The G-buffer draws them opaque instead, each pixel kept with the chance of its alpha,
  // freshly drawn every frame: the tracer's own stochastic opacity, so the still mean
  // converges to the blend.
  const sampleIndex = uniform(0, "uint") as Node;
  const pixelIndex = (screenCoordinate as Node).x
    .toUint()
    .add((screenCoordinate as Node).y.toUint().mul(8192));
  const alphaThreshold = hash(pixelIndex.add(sampleIndex.mul(uint(16777259))));
  /** Made once per material until `forgetCopies`, which a scene rebuild calls. */
  const opaqueCopies = new Map<THREE.Material, THREE.Material>();
  const opaqueCopy = (material: THREE.Material) => {
    let copy = opaqueCopies.get(material);
    if (!copy) {
      copy = material.clone();
      copy.transparent = false;
      copy.depthWrite = true;
      copy.blending = THREE.NormalBlending;
      Object.assign(copy, { alphaTestNode: alphaThreshold });
      opaqueCopies.set(material, copy);
    }
    return copy;
  };
  const forgetCopies = () => {
    for (const copy of opaqueCopies.values()) copy.dispose();
    opaqueCopies.clear();
  };

  return {
    target,
    textures,
    depth: target.depthTexture!,
    width: () => target.width,
    height: () => target.height,
    setSize(width: number, height: number) {
      if (target.width === width && target.height === height) return;
      target.setSize(width, height);
    },
    /**
     * Draw the scene's traced meshes into the G-buffer: `draw` renders the world with
     * the camera's layers already set to them, and no background.
     */
    render(
      renderer: THREE.WebGPURenderer,
      camera: THREE.Camera,
      draw: () => void,
      /** Meshes with alpha-blended materials, and the sample index that dithers them. */
      blended: Iterable<THREE.Mesh> = [],
      sample = 0,
    ) {
      orthographic.value = (camera as THREE.OrthographicCamera).isOrthographicCamera ? 1 : 0;
      sampleIndex.value = sample >>> 0;
      const swapped: Array<[THREE.Mesh, MeshMaterial]> = [];
      for (const mesh of blended) {
        swapped.push([mesh, mesh.material]);
        mesh.material = Array.isArray(mesh.material)
          ? mesh.material.map((item) => (item.transparent ? opaqueCopy(item) : item))
          : opaqueCopy(mesh.material);
      }
      const previousTarget = renderer.getRenderTarget();
      const previousMRT = renderer.getMRT();
      const autoClear = renderer.autoClear;
      renderer.setRenderTarget(target);
      renderer.setMRT(node);
      renderer.autoClear = true;
      try {
        draw();
      } finally {
        for (const [mesh, material] of swapped) mesh.material = material;
        renderer.setMRT(previousMRT);
        renderer.setRenderTarget(previousTarget);
        renderer.autoClear = autoClear;
      }
    },
    /** The scene changed: blended materials get fresh opaque copies on their next frame. */
    forgetCopies,
    dispose() {
      forgetCopies();
      target.dispose();
    },
  };
}
