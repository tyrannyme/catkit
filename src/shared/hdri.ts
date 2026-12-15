import { zlibSync } from "fflate";

/**
 * HDRI environment maps: decoding, the sun taken out of the sky, and a small preview.
 *
 * A scene lit by an HDRI keeps CatKit's sun, because only a directional light casts
 * raster shadows. The HDRI's own sun is clipped out of the map and its energy
 * measured, so the scene's sun can take its place: the directional light (and the
 * path tracer's sun disc) carries the sunlight, the map everything else. The map, sun included, is
 * scaled to light the ground as CatKit's default lighting does, so any HDRI starts at the
 * default exposure.
 */

/** HDRI files are kept under the pack, so backups and releases carry them. */
export const hdriFolder = "environments";
export const hdriPathPattern = /^environments\/[a-z0-9][a-z0-9-]{0,95}\.(hdr|exr)$/;
/** Larger files are refused. A 4K HDR is about 25 MB; 8K maps add size without sharper light. */
export const maxHdriBytes = 64 * 1024 * 1024;
/** Above this a file still imports, with a note that releases and backups grow by it. */
export const largeHdriBytes = 24 * 1024 * 1024;
/** Maps wider than this are averaged down when loaded; 4K is enough for a soft backdrop. */
export const hdriMaxWidth = 4096;
export const maxDecodedPixels = 8192 * 4096;

/** Linear RGBA, rows from straight down (row 0) to straight up, as an equirect DataTexture with flipY off. */
export type HdriImage = { width: number; height: number; data: Float32Array };

/** The HDRI's sun, before any rotation. Angles follow the scene sun: azimuth 0 lights from +Z, 90 from +X. */
export type HdriSun = {
  azimuth: number;
  elevation: number;
  color: string;
  /** Irradiance in CatKit's units, as the scene's sun strength at HDRI strength 1. */
  intensity: number;
};

export type PreparedHdri = HdriImage & {
  sun?: HdriSun;
  /** What the file's radiance was multiplied by to reach CatKit's brightness. */
  scale: number;
};

export function hdriKind(bytes: Uint8Array): "hdr" | "exr" | null {
  if (bytes[0] === 0x76 && bytes[1] === 0x2f && bytes[2] === 0x31 && bytes[3] === 0x01)
    return "exr";
  if (bytes[0] === 0x23 && bytes[1] === 0x3f) return "hdr";
  return null;
}

/** Averages whole blocks of pixels so the map is at most `maxWidth` wide. */
export function fitHdri(image: HdriImage, maxWidth: number): HdriImage {
  const factor = Math.ceil(image.width / maxWidth);
  if (factor <= 1) return image;
  const width = Math.floor(image.width / factor);
  const height = Math.max(1, Math.floor(image.height / factor));
  const data = new Float32Array(width * height * 4);
  const weight = 1 / (factor * factor);
  for (let y = 0; y < height; y++)
    for (let dy = 0; dy < factor; dy++) {
      const row = Math.min(image.height - 1, y * factor + dy) * image.width;
      for (let x = 0; x < width; x++) {
        const target = (y * width + x) * 4;
        for (let dx = 0; dx < factor; dx++) {
          const source = (row + x * factor + dx) * 4;
          data[target] += image.data[source]! * weight;
          data[target + 1] += image.data[source + 1]! * weight;
          data[target + 2] += image.data[source + 2]! * weight;
        }
      }
    }
  for (let pixel = 0; pixel < width * height; pixel++) data[pixel * 4 + 3] = 1;
  return { width, height, data };
}

/** A pixel centre's direction, as three-gpu-pathtracer's `equirectUvToDirection` and three's equirect lookup. */
export function hdriDirection(x: number, y: number, width: number, height: number) {
  const theta = ((x + 0.5) / width - 0.5) * Math.PI * 2;
  const phi = (1 - (y + 0.5) / height) * Math.PI;
  return [Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)] as const;
}

const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
/**
 * What CatKit's default lighting puts on an upward-facing surface: the ambient fill
 * (1.3) and the sun (2) from its default 51° elevation. Every HDRI is scaled to
 * match, counting its sun, so a scene keeps its brightness when it switches.
 */
export const defaultUpIrradiance = 1.3 + 2 * Math.sin(Math.atan2(9, Math.hypot(4, 6)));
/** A sun is a region this many times brighter than the median sky. */
const sunContrast = 24;
const sunConeCos = Math.cos((12 * Math.PI) / 180);
/** The most a map is brightened; a darker one stays dark rather than turning to noise. */
const maxHdriScale = 1e4;
/** The brightest radiance kept, just under half float's largest value. */
const maxRadiance = 65000;

/** A linear channel as two sRGB hex digits, as a scene colour is written. */
const hex = (linear: number) => {
  const value = Math.min(1, Math.max(0, linear));
  const encoded = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255)
    .toString(16)
    .padStart(2, "0");
};

/**
 * Clips the HDRI's sun out of the map and measures it, then scales the map to
 * CatKit's default brightness. Overcast maps have no sun and are only scaled.
 */
export function prepareHdri(source: HdriImage): PreparedHdri {
  const image = fitHdri(source, hdriMaxWidth);
  const { width, height } = image;
  const data = new Float32Array(image.data);
  const solidAngle = (y: number) =>
    ((2 * Math.PI) / width) * (Math.PI / height) * Math.sin((1 - (y + 0.5) / height) * Math.PI);
  // The median sky from a sparse sample, which a small bright sun hardly moves.
  const stride = Math.max(1, Math.floor((width * height) / 65536));
  const sample: number[] = [];
  let brightest = -1;
  let brightestLevel = 0;
  // A sun is in the sky: a bright reflection on water or a street lamp below the horizon is not.
  const skyStart = Math.ceil(height / 2 - 0.5);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const level = luminance(data[pixel * 4]!, data[pixel * 4 + 1]!, data[pixel * 4 + 2]!);
    if (pixel % stride === 0) sample.push(level);
    if (pixel >= skyStart * width && level > brightestLevel) {
      brightestLevel = level;
      brightest = pixel;
    }
  }
  sample.sort((a, b) => a - b);
  const median = sample[Math.floor(sample.length / 2)] ?? 0;
  const threshold = Math.max(median * sunContrast, 1e-6);
  const sunEnergy = [0, 0, 0];
  const sunDirection = [0, 0, 0];
  if (brightest >= 0 && brightestLevel > threshold) {
    const peak = hdriDirection(brightest % width, Math.floor(brightest / width), width, height);
    for (let y = skyStart; y < height; y++) {
      const area = solidAngle(y);
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const level = luminance(data[index]!, data[index + 1]!, data[index + 2]!);
        if (level <= threshold) continue;
        const direction = hdriDirection(x, y, width, height);
        if (direction[0] * peak[0] + direction[1] * peak[1] + direction[2] * peak[2] < sunConeCos)
          continue;
        const keep = threshold / level;
        for (let channel = 0; channel < 3; channel++) {
          const excess = data[index + channel]! * (1 - keep);
          sunEnergy[channel] += excess * area;
          data[index + channel] = data[index + channel]! * keep;
        }
        const weight = level * (1 - keep) * area;
        for (let axis = 0; axis < 3; axis++) sunDirection[axis] += direction[axis]! * weight;
      }
    }
  }
  // Sky light on an upward-facing surface, cosine weighted, then the sun's share. A map
  // whose upper half is nearly black (night, a studio's dark ceiling) is measured by the
  // light of its whole sphere instead, so it isn't scaled up a millionfold.
  let upward = 0;
  let sphere = luminance(sunEnergy[0]!, sunEnergy[1]!, sunEnergy[2]!);
  for (let y = 0; y < height; y++) {
    const cosine = Math.cos((1 - (y + 0.5) / height) * Math.PI);
    const area = solidAngle(y);
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const level = luminance(data[index]!, data[index + 1]!, data[index + 2]!) * area;
      sphere += level;
      if (cosine > 0) upward += level * cosine;
    }
  }
  const sunLength = Math.hypot(...sunDirection);
  if (sunLength > 0)
    upward +=
      luminance(sunEnergy[0]!, sunEnergy[1]!, sunEnergy[2]!) *
      Math.max(0, sunDirection[1]! / sunLength);
  // A uniform sky gives an upward surface a quarter of the sphere's total light. The floor is a
  // quarter of that, so an upper half up to 4× darker than uniform is measured as it is.
  const measured = Math.max(upward, sphere / 16);
  const scale =
    measured > 0 && Number.isFinite(measured)
      ? Math.min(maxHdriScale, defaultUpIrradiance / measured)
      : 1;
  // Finite and within half float, so neither the backdrop nor the tracer's sampling sees Infinity.
  for (let pixel = 0; pixel < width * height; pixel++)
    for (let channel = 0; channel < 3; channel++) {
      const value = data[pixel * 4 + channel]! * scale;
      data[pixel * 4 + channel] = value < maxRadiance ? value : maxRadiance;
    }
  const prepared: PreparedHdri = { width, height, data, scale: Number(scale.toPrecision(4)) };
  const energy = luminance(sunEnergy[0]!, sunEnergy[1]!, sunEnergy[2]!) * scale;
  if (energy > 0 && sunLength > 0) {
    const [x, y, z] = sunDirection.map((value) => value / sunLength) as [number, number, number];
    const peak = Math.max(...sunEnergy);
    prepared.sun = {
      azimuth: round((Math.atan2(x, z) * 180) / Math.PI, 1),
      elevation: round((Math.asin(Math.min(1, Math.max(-1, y))) * 180) / Math.PI, 1),
      color: `#${sunEnergy.map((value) => hex(value / peak)).join("")}`,
      intensity: round(Math.min(energy, 1e6), 2),
    };
  }
  return prepared;
}

const round = (value: number, digits: number) => Number(value.toFixed(digits)) + 0;

/** The scene sun that stands in for the HDRI's own at the given rotation and strength. */
export function hdriSunSettings(sun: HdriSun, rotation = 0, intensity = 1) {
  const azimuth = ((((sun.azimuth + rotation + 180) % 360) + 360) % 360) - 180;
  return {
    sunAzimuth: round(azimuth, 1),
    sunElevation: round(Math.min(90, Math.max(5, sun.elevation)), 1),
    sunColor: sun.color,
    sunIntensity: round(Math.min(8, sun.intensity * intensity), 2),
  };
}

/** A small tone-mapped PNG of the map for the inspector, top row first. */
export function hdriPreviewPng(image: HdriImage, width = 128): Uint8Array {
  const small = fitHdri(image, width);
  const pixels = new Uint8Array(small.width * small.height * 3);
  for (let y = 0; y < small.height; y++)
    for (let x = 0; x < small.width; x++) {
      const source = ((small.height - 1 - y) * small.width + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        // Reinhard on the map scaled to CatKit's brightness, with a little lift to read as a sky.
        const value = small.data[source + channel]! * 2.2;
        pixels[(y * small.width + x) * 3 + channel] = Math.round(
          (value / (1 + value)) ** (1 / 2.2) * 255,
        );
      }
    }
  return encodePng(small.width, small.height, pixels);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** An 8-bit RGB PNG. */
function encodePng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  const chunk = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(body.length + 12);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    view.setUint32(body.length + 8, crc32(out.subarray(4, body.length + 8)));
    return out;
  };
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", zlibSync(raw)),
    chunk("IEND", new Uint8Array()),
  ];
  const png = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}
