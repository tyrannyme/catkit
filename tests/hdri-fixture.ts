import { hdriDirection } from "../src/shared/hdri.ts";

/** One RGBE pixel; three's HDRLoader decodes it back to `rgb`. */
function rgbe([r, g, b]: [number, number, number]): number[] {
  const peak = Math.max(r, g, b);
  if (peak < 1e-32) return [0, 0, 0, 0];
  const exponent = Math.floor(Math.log2(peak)) + 1;
  const scale = 256 / 2 ** exponent;
  return [r * scale, g * scale, b * scale, exponent + 128].map(Math.floor);
}

/**
 * A tiny Radiance .hdr: a blue sky over a dark ground, and a one-pixel sun at
 * column `sun[0]`, row `sun[1]` counted from the bottom. Rows are written top first,
 * uncompressed, which HDRLoader reads as flat scanlines.
 */
export function tinyHdr({
  width = 64,
  height = 32,
  sun = [40, 24] as [number, number] | null,
  sunRadiance = 5000,
} = {}): Uint8Array {
  const header = new TextEncoder().encode(
    `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`,
  );
  const pixels: number[] = [];
  for (let row = 0; row < height; row++) {
    const y = height - 1 - row;
    for (let x = 0; x < width; x++) {
      const up = hdriDirection(x, y, width, height)[1];
      const color: [number, number, number] =
        sun && x === sun[0] && y === sun[1]
          ? [sunRadiance, sunRadiance * 0.9, sunRadiance * 0.7]
          : up > 0
            ? [0.4 + 0.3 * up, 0.6 + 0.3 * up, 1]
            : [0.25, 0.2, 0.15];
      pixels.push(...rgbe(color));
    }
  }
  const bytes = new Uint8Array(header.length + pixels.length);
  bytes.set(header);
  bytes.set(pixels, header.length);
  return bytes;
}

/** The sun pixel's direction as scene sun angles (azimuth 0 from +Z, 90 from +X). */
export function pixelAngles(x: number, y: number, width = 64, height = 32) {
  const [dx, dy, dz] = hdriDirection(x, y, width, height);
  return {
    azimuth: (Math.atan2(dx, dz) * 180) / Math.PI,
    elevation: (Math.asin(dy) * 180) / Math.PI,
  };
}
