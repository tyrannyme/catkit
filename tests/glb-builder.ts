import { crc32, deflateSync } from "node:zlib";
import { parseGlb } from "../src/shared/glb.ts";

export function glb(document: unknown, binary: Uint8Array = new Uint8Array()): Uint8Array {
  const json = Buffer.from(JSON.stringify(document));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const binaryLength = Math.ceil(binary.length / 4) * 4;
  const total = 12 + 8 + jsonLength + (binary.length ? 8 + binaryLength : 0);
  const bytes = Buffer.alloc(total);
  bytes.write("glTF", 0);
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(total, 8);
  bytes.writeUInt32LE(jsonLength, 12);
  bytes.write("JSON", 16);
  json.copy(bytes, 20);
  bytes.fill(0x20, 20 + json.length, 20 + jsonLength);
  if (binary.length) {
    bytes.writeUInt32LE(binaryLength, 20 + jsonLength);
    bytes.write("BIN\0", 24 + jsonLength);
    Buffer.from(binary).copy(bytes, 28 + jsonLength);
  }
  return bytes;
}

/** The GLB with its scene's root nodes moved by `offset`, as a pivot fix exports it. */
export function moveGlb(bytes: Uint8Array, offset: number[]): Buffer {
  const { document, binary } = parseGlb(bytes);
  const manifest = document as {
    scene?: number;
    scenes: { nodes: number[] }[];
    nodes: { translation?: number[] }[];
  };
  for (const index of manifest.scenes[manifest.scene ?? 0]!.nodes) {
    const node = manifest.nodes[index]!;
    node.translation = (node.translation ?? [0, 0, 0]).map((value, axis) => value + offset[axis]!);
  }
  return Buffer.from(glb(manifest, binary));
}

/** An 8-bit RGBA PNG of `width` × `height` texels, from RGBA bytes row by row. */
export function png(width: number, height: number, rgba: Uint8Array): Buffer {
  const chunk = (kind: string, body: Buffer) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(kind, 4, "ascii");
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let row = 0; row < height; row++)
    Buffer.from(rgba.subarray(row * width * 4, (row + 1) * width * 4)).copy(
      rows,
      row * (width * 4 + 1) + 1,
    );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * A GLB holding only materials, each with an RGBA texture of four texels whose
 * alphas are given, or none: enough for what reads materials and their textures.
 */
export function texturedGlb(
  materials: Array<Record<string, unknown> & { alphas?: number[] }>,
): Uint8Array {
  const images: Buffer[] = [];
  const document = {
    asset: { version: "2.0" },
    materials: materials.map(({ alphas, ...material }) => {
      if (!alphas) return material;
      const rgba = new Uint8Array(alphas.flatMap((alpha) => [60, 140, 50, alpha]));
      images.push(png(alphas.length, 1, rgba));
      return {
        ...material,
        pbrMetallicRoughness: { baseColorTexture: { index: images.length - 1 } },
      };
    }),
    textures: images.map((_, source) => ({ source })),
    images: images.map((_, index) => ({ bufferView: index, mimeType: "image/png" })),
    bufferViews: [] as Array<{ buffer: number; byteOffset: number; byteLength: number }>,
    buffers: [] as Array<{ byteLength: number }>,
  };
  let offset = 0;
  const parts: Buffer[] = [];
  for (const image of images) {
    document.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: image.length });
    const padded = Buffer.alloc(Math.ceil(image.length / 4) * 4);
    image.copy(padded);
    parts.push(padded);
    offset += padded.length;
  }
  const binary = Buffer.concat(parts);
  if (binary.length) document.buffers.push({ byteLength: binary.length });
  return glb(document, binary);
}
