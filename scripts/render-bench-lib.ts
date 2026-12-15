/**
 * Image scores, PNG files and montages for the render bench (scripts/render-bench.ts).
 *
 * Images are RGBA, row by row from the top. Bytes (`Uint8Array`, `Uint8ClampedArray`) are
 * sRGB-encoded 8-bit, as a screenshot or a PNG holds them; a `Float32Array` is linear
 * radiance, as the path tracer's target holds it, and may exceed 1. Alpha is ignored.
 */
import zlib from "node:zlib";

export type Pixels = Uint8Array | Uint8ClampedArray | Float32Array;
export type Image = { width: number; height: number; data: Pixels };

/** sRGB-encoded value in 0..1 to linear. */
export function srgbToLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** Linear value to sRGB-encoded, clamped to 0..1. */
export function linearToSrgb(value: number): number {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

const decode8 = Array.from({ length: 256 }, (_, value) => srgbToLinear(value / 255));

/** The pixel's linear RGB. */
function linearRgb(image: Image, pixel: number, out: [number, number, number]) {
  const { data } = image;
  const at = pixel * 4;
  if (data instanceof Float32Array) {
    out[0] = data[at]!;
    out[1] = data[at + 1]!;
    out[2] = data[at + 2]!;
  } else {
    out[0] = decode8[data[at]!]!;
    out[1] = decode8[data[at + 1]!]!;
    out[2] = decode8[data[at + 2]!]!;
  }
  return out;
}

/** Relative luminance of linear sRGB primaries (Rec. 709 weights). */
const luminance = (rgb: readonly number[]) =>
  0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;

// D65 white, for XYZ to Lab.
const WHITE = [0.95047, 1, 1.08883] as const;
const labF = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 16 / 116);

/** CIE Lab (D65) of linear sRGB. */
export function linearToLab(rgb: readonly number[]): [number, number, number] {
  const [r, g, b] = rgb as [number, number, number];
  const x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = 0.0193339 * r + 0.119192 * g + 0.9503041 * b;
  const fx = labF(x / WHITE[0]);
  const fy = labF(y / WHITE[1]);
  const fz = labF(z / WHITE[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function sameSize(a: Image, b: Image) {
  if (a.width !== b.width || a.height !== b.height)
    throw new Error(`Images differ in size: ${a.width}×${a.height} and ${b.width}×${b.height}.`);
}

/** Mean CIE76 colour difference (ΔE*ab, Euclidean in Lab, D65) over all pixels. */
export function meanDeltaE76(a: Image, b: Image): number {
  sameSize(a, b);
  const pa: [number, number, number] = [0, 0, 0];
  const pb: [number, number, number] = [0, 0, 0];
  const count = a.width * a.height;
  let sum = 0;
  for (let pixel = 0; pixel < count; pixel++) {
    const la = linearToLab(linearRgb(a, pixel, pa));
    const lb = linearToLab(linearRgb(b, pixel, pb));
    sum += Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
  }
  return sum / count;
}

/** Per-pixel ΔE76, for heat maps. */
export function deltaE76Map(a: Image, b: Image): Float32Array {
  sameSize(a, b);
  const pa: [number, number, number] = [0, 0, 0];
  const pb: [number, number, number] = [0, 0, 0];
  const map = new Float32Array(a.width * a.height);
  for (let pixel = 0; pixel < map.length; pixel++) {
    const la = linearToLab(linearRgb(a, pixel, pa));
    const lb = linearToLab(linearRgb(b, pixel, pb));
    map[pixel] = Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
  }
  return map;
}

/** Mean relative luminance (linear), for exposure comparisons. */
export function meanLuminance(image: Image): number {
  const rgb: [number, number, number] = [0, 0, 0];
  const count = image.width * image.height;
  let sum = 0;
  for (let pixel = 0; pixel < count; pixel++) sum += luminance(linearRgb(image, pixel, rgb));
  return sum / count;
}

/** Mean luminance of `test` over that of `reference`: above 1 is brighter. */
export function luminanceRatio(test: Image, reference: Image): number {
  sameSize(test, reference);
  return meanLuminance(test) / meanLuminance(reference);
}

/**
 * Display luma in 0..1: Rec. 709 weights over the sRGB-encoded channels. Linear input is
 * encoded (and clamped to 1) first, so both kinds score as they would look.
 */
export function luma(image: Image): Float32Array {
  const { data } = image;
  const out = new Float32Array(image.width * image.height);
  for (let pixel = 0; pixel < out.length; pixel++) {
    const at = pixel * 4;
    const [r, g, b] =
      data instanceof Float32Array
        ? [linearToSrgb(data[at]!), linearToSrgb(data[at + 1]!), linearToSrgb(data[at + 2]!)]
        : [data[at]! / 255, data[at + 1]! / 255, data[at + 2]! / 255];
    out[pixel] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  return out;
}

const SSIM_RADIUS = 5;
const SSIM_SIGMA = 1.5;
const gaussian = (() => {
  const weights = Array.from({ length: SSIM_RADIUS * 2 + 1 }, (_, index) =>
    Math.exp(-((index - SSIM_RADIUS) ** 2) / (2 * SSIM_SIGMA ** 2)),
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => weight / total);
})();

/** Separable 11-tap Gaussian blur, keeping only windows that fit inside the image. */
function blurValid(values: Float32Array, width: number, height: number) {
  const outWidth = width - 2 * SSIM_RADIUS;
  const outHeight = height - 2 * SSIM_RADIUS;
  const rows = new Float32Array(outWidth * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < outWidth; x++) {
      let sum = 0;
      for (let tap = 0; tap < gaussian.length; tap++)
        sum += gaussian[tap]! * values[y * width + x + tap]!;
      rows[y * outWidth + x] = sum;
    }
  const out = new Float32Array(outWidth * outHeight);
  for (let y = 0; y < outHeight; y++)
    for (let x = 0; x < outWidth; x++) {
      let sum = 0;
      for (let tap = 0; tap < gaussian.length; tap++)
        sum += gaussian[tap]! * rows[(y + tap) * outWidth + x]!;
      out[y * outWidth + x] = sum;
    }
  return out;
}

/**
 * Mean SSIM (Wang et al. 2004) on display luma (see `luma`), with the standard 11×11
 * Gaussian window (σ 1.5), K1 0.01, K2 0.03 and a dynamic range of 1, over every window
 * that fits inside the image.
 */
export function ssim(a: Image, b: Image): number {
  sameSize(a, b);
  const { width, height } = a;
  if (width <= 2 * SSIM_RADIUS || height <= 2 * SSIM_RADIUS)
    throw new Error("SSIM needs images larger than its 11×11 window.");
  const x = luma(a);
  const y = luma(b);
  const product = (p: Float32Array, q: Float32Array) => p.map((value, index) => value * q[index]!);
  const muX = blurValid(x, width, height);
  const muY = blurValid(y, width, height);
  const xx = blurValid(product(x, x), width, height);
  const yy = blurValid(product(y, y), width, height);
  const xy = blurValid(product(x, y), width, height);
  const c1 = 0.01 ** 2;
  const c2 = 0.03 ** 2;
  let sum = 0;
  for (let index = 0; index < muX.length; index++) {
    const mx = muX[index]!;
    const my = muY[index]!;
    const vx = xx[index]! - mx * mx;
    const vy = yy[index]! - my * my;
    const cov = xy[index]! - mx * my;
    sum += ((2 * mx * my + c1) * (2 * cov + c2)) / ((mx * mx + my * my + c1) * (vx + vy + c2));
  }
  return sum / muX.length;
}

export type Score = { deltaE: number; ssim: number; luminanceRatio: number };

export function score(test: Image, reference: Image): Score {
  return {
    deltaE: meanDeltaE76(test, reference),
    ssim: ssim(test, reference),
    luminanceRatio: luminanceRatio(test, reference),
  };
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** An 8-bit RGBA PNG; linear input is sRGB-encoded first. */
export function encodePng(image: Image): Buffer {
  const { width, height } = image;
  const bytes = toBytes(image);
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    raw.set(bytes.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ]);
}

/** An 8-bit RGBA PNG, as encodePng writes them (any of the five row filters). */
export function decodePng(file: Uint8Array): Image {
  const view = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  const data: Buffer[] = [];
  while (offset < view.length) {
    const length = view.readUInt32BE(offset);
    const type = view.toString("latin1", offset + 4, offset + 8);
    const body = view.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[9] !== 6) throw new Error("Only 8-bit RGBA PNGs are read.");
    } else if (type === "IDAT") data.push(body);
    offset += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const row = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? out[y * stride + x - 4]! : 0;
      const up = y > 0 ? out[(y - 1) * stride + x]! : 0;
      const corner = y > 0 && x >= 4 ? out[(y - 1) * stride + x - 4]! : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - corner);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
      }
      out[y * stride + x] = (raw[row + x]! + predictor) & 0xff;
    }
  }
  return { width, height, data: out };
}

/** sRGB 8-bit RGBA bytes of any image. */
export function toBytes(image: Image): Uint8Array {
  const { data } = image;
  if (!(data instanceof Float32Array))
    return new Uint8Array(data.buffer, data.byteOffset, data.length);
  const out = new Uint8Array(data.length);
  for (let index = 0; index < data.length; index++)
    out[index] = index % 4 === 3 ? 255 : Math.round(linearToSrgb(data[index]!) * 255);
  return out;
}

/** ΔE map as an image: black at 0, through red and yellow to white at `max` and above. */
export function heatMap(map: Float32Array, width: number, height: number, max = 20): Image {
  const data = new Uint8Array(width * height * 4);
  for (let pixel = 0; pixel < map.length; pixel++) {
    const t = Math.min(1, map[pixel]! / max) * 3;
    data[pixel * 4] = Math.round(Math.min(1, t) * 255);
    data[pixel * 4 + 1] = Math.round(Math.min(1, Math.max(0, t - 1)) * 255);
    data[pixel * 4 + 2] = Math.round(Math.min(1, Math.max(0, t - 2)) * 255);
    data[pixel * 4 + 3] = 255;
  }
  return { width, height, data };
}

// A 3×5 pixel font for montage labels: each glyph is five rows of three bits.
const FONT: Record<string, number[]> = {
  A: [2, 5, 7, 5, 5],
  B: [6, 5, 6, 5, 6],
  C: [3, 4, 4, 4, 3],
  D: [6, 5, 5, 5, 6],
  E: [7, 4, 6, 4, 7],
  F: [7, 4, 6, 4, 4],
  G: [3, 4, 5, 5, 3],
  H: [5, 5, 7, 5, 5],
  I: [7, 2, 2, 2, 7],
  J: [1, 1, 1, 5, 2],
  K: [5, 5, 6, 5, 5],
  L: [4, 4, 4, 4, 7],
  M: [5, 7, 7, 5, 5],
  N: [6, 5, 5, 5, 5],
  O: [2, 5, 5, 5, 2],
  P: [6, 5, 6, 4, 4],
  Q: [2, 5, 5, 6, 3],
  R: [6, 5, 6, 5, 5],
  S: [3, 4, 2, 1, 6],
  T: [7, 2, 2, 2, 2],
  U: [5, 5, 5, 5, 7],
  V: [5, 5, 5, 5, 2],
  W: [5, 5, 7, 7, 5],
  X: [5, 5, 2, 5, 5],
  Y: [5, 5, 2, 2, 2],
  Z: [7, 1, 2, 4, 7],
  "0": [7, 5, 5, 5, 7],
  "1": [2, 6, 2, 2, 7],
  "2": [6, 1, 2, 4, 7],
  "3": [6, 1, 2, 1, 6],
  "4": [5, 5, 7, 1, 1],
  "5": [7, 4, 6, 1, 6],
  "6": [3, 4, 7, 5, 7],
  "7": [7, 1, 2, 2, 2],
  "8": [7, 5, 7, 5, 7],
  "9": [7, 5, 7, 1, 6],
  ".": [0, 0, 0, 0, 2],
  "-": [0, 0, 7, 0, 0],
  ":": [0, 2, 0, 2, 0],
  "/": [1, 1, 2, 4, 4],
  " ": [0, 0, 0, 0, 0],
};

function drawText(target: Image, text: string, left: number, top: number, scale: number) {
  const data = target.data as Uint8Array;
  let x = left;
  for (const character of text.toUpperCase()) {
    const rows = FONT[character] ?? FONT[" "]!;
    rows.forEach((bits, row) => {
      for (let column = 0; column < 3; column++) {
        if (!(bits & (4 >> column))) continue;
        for (let dy = 0; dy < scale; dy++)
          for (let dx = 0; dx < scale; dx++) {
            const px = x + column * scale + dx;
            const py = top + row * scale + dy;
            if (px < 0 || py < 0 || px >= target.width || py >= target.height) continue;
            data.fill(255, (py * target.width + px) * 4, (py * target.width + px) * 4 + 4);
          }
      }
    });
    x += 4 * scale;
  }
}

/**
 * Tiles laid out in rows, each with a label above it, on a dark background. Each tile is
 * scaled down by `shrink` (nearest pixel) so a row of full-size frames stays viewable.
 */
export function montage(rows: Array<Array<{ label: string; image: Image }>>, shrink = 1): Image {
  const gap = 8;
  const labelHeight = 28;
  const scale = 4;
  const sized = rows.map((row) =>
    row.map(({ label, image }) => ({
      label,
      image,
      width: Math.ceil(image.width / shrink),
      height: Math.ceil(image.height / shrink),
    })),
  );
  const width =
    Math.max(...sized.map((row) => row.reduce((sum, tile) => sum + tile.width + gap, gap))) || 1;
  const height =
    sized.reduce(
      (sum, row) => sum + labelHeight + Math.max(0, ...row.map((tile) => tile.height)) + gap,
      gap,
    ) || 1;
  const out: Image = { width, height, data: new Uint8Array(width * height * 4) };
  const data = out.data as Uint8Array;
  for (let index = 0; index < width * height; index++) data.set([24, 26, 30, 255], index * 4);
  let top = gap;
  for (const row of sized) {
    let left = gap;
    for (const tile of row) {
      const fit = Math.floor(tile.width / (4 * Math.max(1, tile.label.length)));
      drawText(out, tile.label, left, top + 4, Math.max(1, Math.min(scale, fit)));
      const bytes = toBytes(tile.image);
      for (let y = 0; y < tile.height; y++)
        for (let x = 0; x < tile.width; x++) {
          const source =
            (Math.min(tile.image.height - 1, y * shrink) * tile.image.width +
              Math.min(tile.image.width - 1, x * shrink)) *
            4;
          const target = ((top + labelHeight + y) * width + left + x) * 4;
          data.set(bytes.subarray(source, source + 3), target);
          data[target + 3] = 255;
        }
      left += tile.width + gap;
    }
    top += labelHeight + Math.max(0, ...row.map((tile) => tile.height)) + gap;
  }
  return out;
}
