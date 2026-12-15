import type * as THREE from "three/webgpu";
import { tsl, type ShaderNode } from "./tsl.ts";

const {
  Fn,
  add,
  interleavedGradientNoise,
  reference,
  renderGroup,
  screenCoordinate,
  texture,
  vogelDiskSample,
} = tsl;

const TAPS = 16;

/**
 * Soft shadows: sixteen comparison taps on a rotated Vogel disk, each one a
 * hardware-filtered 2×2 lookup, spread over `shadow.radius` texels. Three's
 * default takes five, which leaves visible grain at the softness the World
 * inspector allows.
 */
const softShadowFilter = Fn(
  ({
    depthTexture,
    shadowCoord,
    shadow,
    depthLayer,
  }: {
    depthTexture: THREE.DepthTexture;
    shadowCoord: ShaderNode;
    shadow: THREE.LightShadow;
    depthLayer: ShaderNode;
  }) => {
    const mapSize = reference("mapSize", "vec2", shadow).setGroup(renderGroup);
    const radius = reference("radius", "float", shadow).setGroup(renderGroup);
    const spread = radius.max(0.5).div(mapSize.x);
    const phi = interleavedGradientNoise(screenCoordinate.xy).mul(6.28318530718);
    const taps = Array.from({ length: TAPS }, (_, index) => {
      let depth = texture(
        depthTexture,
        shadowCoord.xy.add(vogelDiskSample(index, TAPS, phi).mul(spread)),
      );
      if ((depthTexture as { isArrayTexture?: boolean }).isArrayTexture)
        depth = depth.depth(depthLayer);
      return depth.compare(shadowCoord.z);
    });
    return add(...taps).mul(1 / TAPS);
  },
);

/** Use the soft filter for a light's shadow. Point lights keep three's cube filter. */
export function softenShadow(shadow: THREE.LightShadow): void {
  (shadow as THREE.LightShadow & { filterNode: unknown }).filterNode = softShadowFilter;
  castFromEveryLayer(shadow);
}

/**
 * A shadow camera on the default layer borrows the layers of whichever camera draws
 * when the map redraws. The path tracer draws its base pass on a layer of its own,
 * so a map redrawn then would leave out every caster the tracer skips. Every layer
 * casts but 31, where batching parks the meshes it replaced.
 */
export function castFromEveryLayer(shadow: THREE.LightShadow): void {
  shadow.camera.layers.mask = 0x7fffffff;
}
