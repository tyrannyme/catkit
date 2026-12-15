import * as THREE from "three";
import type { HdriImage } from "../shared/hdri.ts";

export type TraceLighting = {
  /** An HDRI, sun clipped and scaled, which replaces the ambient gradient. */
  hdri?: {
    key: string;
    image: HdriImage;
    /** Degrees around +Y, as `scene.environmentRotation.y`. */
    rotation: number;
    intensity: number;
  };
  /** The ambient fill's sky and ground colours, and its intensity. */
  sky: THREE.Color;
  ground: THREE.Color;
  ambientIntensity: number;
  sunColor: THREE.Color;
  /** Irradiance on a surface facing the sun, as for a DirectionalLight. */
  sunIntensity: number;
  /** Towards the sun. */
  sunDirection: THREE.Vector3;
  /** The sun's angular radius in radians. A wider sun casts softer shadows. */
  sunRadius: number;
};

/** The sun's angular radius for the World inspector's shadow softness (0–4, default 1). */
export function sunRadiusForSoftness(softness: number): number {
  return THREE.MathUtils.degToRad(0.6 + 1.4 * Math.max(0, softness));
}

/**
 * The raster lights as one equirect sky for the path tracer: the ambient fill's
 * gradient at the radiance `createAmbientEnvironment` gives it (or the HDRI, turned
 * and scaled as raster shows it), and the sun as a disc whose pixels add up to the
 * sun's irradiance. Importance sampling finds the disc, so its size gives real
 * penumbras. Rows run from straight down to straight up, matching
 * three-gpu-pathtracer's `equirectUvToDirection`.
 */
export function traceEnvironmentData(
  lighting: TraceLighting,
  width = 1024,
  height = 512,
  /** The live trace samples the sun on its own, so its sky leaves the disc out. */
  includeSun = true,
): Float32Array {
  const data = new Float32Array(width * height * 4);
  const scale = lighting.ambientIntensity / Math.PI;
  const sun = lighting.sunDirection.clone().normalize();
  const edge = Math.cos(lighting.sunRadius);
  const weights = new Float32Array(width * height);
  let sunSolidAngle = 0;
  const direction = new THREE.Vector3();
  const hdri = lighting.hdri;
  // Turning the map by r moves what was at azimuth a to a + r, which is theta - r:
  // this pixel shows the map's pixel `turn` of a revolution further along.
  const turn = hdri ? (((hdri.rotation / 360) % 1) + 1) % 1 : 0;
  for (let y = 0; y < height; y++) {
    const phi = (1 - (y + 0.5) / height) * Math.PI;
    // Each pixel's solid angle; it shrinks towards the poles.
    const pixelSolidAngle = ((2 * Math.PI) / width) * (Math.PI / height) * Math.sin(phi);
    for (let x = 0; x < width; x++) {
      const theta = ((x + 0.5) / width - 0.5) * Math.PI * 2;
      direction.set(
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      );
      const index = (y * width + x) * 4;
      if (hdri) {
        const { image } = hdri;
        const row = Math.min(image.height - 1, Math.floor(((y + 0.5) / height) * image.height));
        const column = (((x + 0.5) / width + turn) * image.width - 0.5 + image.width) % image.width;
        const left = Math.floor(column);
        const mix = column - left;
        const a = (row * image.width + left) * 4;
        const b = (row * image.width + ((left + 1) % image.width)) * 4;
        for (let channel = 0; channel < 3; channel++)
          data[index + channel] =
            (image.data[a + channel]! * (1 - mix) + image.data[b + channel]! * mix) *
            hdri.intensity;
      } else {
        const blend = THREE.MathUtils.clamp(0.5 + 0.75 * direction.y, 0, 1);
        data[index] = THREE.MathUtils.lerp(lighting.ground.r, lighting.sky.r, blend) * scale;
        data[index + 1] = THREE.MathUtils.lerp(lighting.ground.g, lighting.sky.g, blend) * scale;
        data[index + 2] = THREE.MathUtils.lerp(lighting.ground.b, lighting.sky.b, blend) * scale;
      }
      data[index + 3] = 1;
      if (direction.dot(sun) >= edge) {
        weights[y * width + x] = pixelSolidAngle;
        sunSolidAngle += pixelSolidAngle;
      }
    }
  }
  if (!includeSun) return data;
  // A sun smaller than a pixel still lands on the nearest one.
  if (sunSolidAngle === 0) {
    const u = Math.atan2(sun.z, sun.x) / (Math.PI * 2) + 0.5;
    const v = 1 - Math.acos(THREE.MathUtils.clamp(sun.y, -1, 1)) / Math.PI;
    const x = Math.min(width - 1, Math.floor(u * width));
    const y = Math.min(height - 1, Math.floor(v * height));
    const phi = (1 - (y + 0.5) / height) * Math.PI;
    weights[y * width + x] = sunSolidAngle =
      ((2 * Math.PI) / width) * (Math.PI / height) * Math.sin(phi);
  }
  const radiance = lighting.sunIntensity / sunSolidAngle;
  for (let pixel = 0; pixel < weights.length; pixel++) {
    if (!weights[pixel]) continue;
    data[pixel * 4] += lighting.sunColor.r * radiance;
    data[pixel * 4 + 1] += lighting.sunColor.g * radiance;
    data[pixel * 4 + 2] += lighting.sunColor.b * radiance;
  }
  return data;
}

export function createTraceEnvironmentTexture(
  lighting: TraceLighting,
  { includeSun = true } = {},
): THREE.DataTexture {
  // An HDRI keeps its own detail, up to the 2048 × 1024 the viewport hands the tracer.
  const width = lighting.hdri?.image.width ?? 1024;
  const height = lighting.hdri?.image.height ?? 512;
  const texture = new THREE.DataTexture(
    traceEnvironmentData(lighting, width, height, includeSun),
    width,
    height,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  // The WebGPU tracer samples it with a filtering sampler, which nearest textures don't get.
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
