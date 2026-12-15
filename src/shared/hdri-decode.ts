import { FloatType } from "three";
import { EXRLoader } from "three/examples/jsm/loaders/EXRLoader.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { hdriKind, maxDecodedPixels, type HdriImage } from "./hdri.ts";

/** Decodes a Radiance .hdr or OpenEXR file into linear RGBA rows, bottom row first. */
export function decodeHdri(bytes: Uint8Array): HdriImage {
  const kind = hdriKind(bytes);
  if (!kind) throw new Error("Use a Radiance .hdr or OpenEXR .exr file.");
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  let decoded: {
    width?: number | undefined;
    height?: number | undefined;
    data?: ArrayLike<number> | undefined;
  };
  try {
    decoded =
      kind === "hdr"
        ? new HDRLoader().setDataType(FloatType).parse(buffer as ArrayBuffer)
        : new EXRLoader().setDataType(FloatType).parse(buffer as ArrayBuffer);
  } catch (cause) {
    throw new Error(
      `CatKit couldn't read this ${kind.toUpperCase()} file: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  const { width = 0, height = 0, data: pixels } = decoded;
  if (!(width > 0 && height > 0 && width * height <= maxDecodedPixels))
    throw new Error("Use an HDRI of at most 8192 × 4096 pixels.");
  if (pixels?.length !== width * height * 4) throw new Error("Use an RGB or RGBA HDRI.");
  const data = new Float32Array(width * height * 4);
  // Radiance files list the top row first; EXRLoader already returns the bottom row first.
  for (let y = 0; y < height; y++) {
    const source = (kind === "hdr" ? height - 1 - y : y) * width * 4;
    for (let x = 0; x < width * 4; x++) {
      const value = pixels[source + x]!;
      data[y * width * 4 + x] = Number.isFinite(value) && value > 0 ? value : 0;
    }
    for (let x = 0; x < width; x++) data[(y * width + x) * 4 + 3] = 1;
  }
  return { width, height, data };
}
