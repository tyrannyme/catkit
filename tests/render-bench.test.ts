import assert from "node:assert/strict";
import { test } from "node:test";
import zlib from "node:zlib";
import {
  decodePng,
  encodePng,
  linearToLab,
  luminanceRatio,
  meanDeltaE76,
  montage,
  srgbToLinear,
  ssim,
  type Image,
} from "../scripts/render-bench-lib.ts";

const near = (actual: number, expected: number, tolerance: number) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} is not within ${tolerance} of ${expected}`,
  );

/** A width × height sRGB 8-bit image, each pixel from `color(x, y)`. */
function bytes(width: number, height: number, color: (x: number, y: number) => number[]): Image {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set([...color(x, y), 255], (y * width + x) * 4);
  return { width, height, data };
}

/** The same, linear float. */
function floats(width: number, height: number, color: (x: number, y: number) => number[]): Image {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set([...color(x, y), 1], (y * width + x) * 4);
  return { width, height, data };
}

/** Deterministic noise in 0..1. */
function noise(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

test("Lab matches published sRGB values", () => {
  const lab = (r: number, g: number, b: number) =>
    linearToLab([srgbToLinear(r / 255), srgbToLinear(g / 255), srgbToLinear(b / 255)]);
  const [L, a, b] = lab(255, 0, 0);
  near(L, 53.24, 0.01);
  near(a, 80.09, 0.02);
  near(b, 67.2, 0.02);
  near(lab(255, 255, 255)[0], 100, 1e-3);
  near(lab(255, 255, 255)[1], 0, 1e-2);
  near(lab(119, 119, 119)[0], 50, 0.1);
});

test("ΔE76 of known pairs", () => {
  const black = bytes(4, 4, () => [0, 0, 0]);
  const white = bytes(4, 4, () => [255, 255, 255]);
  const red = bytes(4, 4, () => [255, 0, 0]);
  near(meanDeltaE76(white, white), 0, 1e-9);
  near(meanDeltaE76(white, black), 100, 0.01);
  near(meanDeltaE76(red, black), 117.33, 0.03);
  // Half the pixels differ by 100, so the mean is 50.
  const half = bytes(4, 4, (x) => (x < 2 ? [255, 255, 255] : [0, 0, 0]));
  near(meanDeltaE76(half, black), 50, 0.01);
});

test("linear float input scores as its sRGB encoding", () => {
  const gray = bytes(16, 16, () => [119, 119, 119]);
  const linear = floats(16, 16, () => [
    srgbToLinear(119 / 255),
    srgbToLinear(119 / 255),
    srgbToLinear(119 / 255),
  ]);
  near(meanDeltaE76(gray, linear), 0, 1e-4);
  near(ssim(gray, linear), 1, 1e-6);
  near(luminanceRatio(gray, linear), 1, 1e-6);
});

test("luminance ratio is linear", () => {
  const bright = floats(4, 4, () => [0.2, 0.2, 0.2]);
  const dim = floats(4, 4, () => [0.1, 0.1, 0.1]);
  near(luminanceRatio(bright, dim), 2, 1e-6);
  // sRGB 188 is about linear 0.5, white is 1.
  near(
    luminanceRatio(
      bytes(4, 4, () => [188, 188, 188]),
      bytes(4, 4, () => [255, 255, 255]),
    ),
    0.5,
    0.005,
  );
  // Only green: its luminance weight.
  near(
    luminanceRatio(
      floats(4, 4, () => [0, 1, 0]),
      floats(4, 4, () => [1, 1, 1]),
    ),
    0.7152,
    1e-4,
  );
});

test("SSIM of known cases", () => {
  const random = noise(7);
  const texture = bytes(64, 48, () => {
    const value = Math.round(random() * 255);
    return [value, value, value];
  });
  near(ssim(texture, texture), 1, 1e-9);
  // Flat images reduce SSIM to its luminance term: (2ab + C1) / (a² + b² + C1).
  const a = 0.5;
  const b = 0.25;
  const flatA = floats(32, 32, () => [srgbToLinear(a), srgbToLinear(a), srgbToLinear(a)]);
  const flatB = floats(32, 32, () => [srgbToLinear(b), srgbToLinear(b), srgbToLinear(b)]);
  near(ssim(flatA, flatB), (2 * a * b + 1e-4) / (a * a + b * b + 1e-4), 1e-5);
  // Inverting the texture's contrast makes the structure term negative.
  const inverted: Image = {
    ...texture,
    data: (texture.data as Uint8Array).map((value, index) => (index % 4 === 3 ? 255 : 255 - value)),
  };
  assert.ok(ssim(texture, inverted) < -0.5);
  // Added noise lowers it, more noise more; and it is symmetric.
  const noisy = (amount: number) => {
    const jitter = noise(11);
    return {
      ...texture,
      data: (texture.data as Uint8Array).map((value, index) =>
        index % 4 === 3 ? 255 : Math.max(0, Math.min(255, value + (jitter() - 0.5) * amount)),
      ),
    };
  };
  const slight = ssim(texture, noisy(20));
  const heavy = ssim(texture, noisy(120));
  assert.ok(slight < 1 && slight > heavy, `${slight} then ${heavy}`);
  near(ssim(noisy(60), texture), ssim(texture, noisy(60)), 1e-9);
});

test("sizes must match and SSIM needs room for its window", () => {
  assert.throws(() =>
    meanDeltaE76(
      bytes(4, 4, () => [0, 0, 0]),
      bytes(4, 5, () => [0, 0, 0]),
    ),
  );
  assert.throws(() =>
    ssim(
      bytes(8, 8, () => [0, 0, 0]),
      bytes(8, 8, () => [0, 0, 0]),
    ),
  );
});

test("PNG holds the pixels and montages lay tiles out", () => {
  const image = bytes(3, 2, (x, y) => [x * 80, y * 200, 7]);
  const png = encodePng(image);
  assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47]);
  // IDAT starts after the signature (8), IHDR (25) and its own length and type (8).
  const length = png.readUInt32BE(33);
  const raw = zlib.inflateSync(png.subarray(41, 41 + length));
  assert.deepEqual([...raw.subarray(1, 13)], [...(image.data as Uint8Array).subarray(0, 12)]);
  const sheet = montage([
    [
      { label: "ref", image },
      { label: "a1", image },
    ],
  ]);
  assert.equal(sheet.width, 8 + (3 + 8) * 2);
  assert.equal(sheet.height, 8 + 28 + 2 + 8);
});

test("PNGs read back as written", () => {
  const image = bytes(5, 3, (x, y) => [x * 50, y * 100, (x * y * 37) % 256]);
  const decoded = decodePng(encodePng(image));
  assert.equal(decoded.width, 5);
  assert.equal(decoded.height, 3);
  assert.deepEqual([...decoded.data], [...image.data]);
});
