/** Read GLB chunks without loading geometry, fetching URLs, or allocating a renderer. */
export function parseGlb(bytes: Uint8Array): { document: unknown; binary?: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2)
    throw new Error("This file is not a glTF 2 GLB.");
  if (view.getUint32(8, true) !== bytes.length) throw new Error("The GLB file is incomplete.");
  let document: unknown;
  let binary: Uint8Array | undefined;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new Error("The GLB chunk header is incomplete.");
    const length = view.getUint32(offset, true);
    const kind = view.getUint32(offset + 4, true);
    offset += 8;
    if (length % 4 !== 0 || length > bytes.length - offset)
      throw new Error("Invalid GLB chunk size.");
    const chunk = bytes.subarray(offset, offset + length);
    if (kind === 0x4e4f534a && !document) document = JSON.parse(new TextDecoder().decode(chunk));
    if (kind === 0x004e4942 && !binary) binary = chunk;
    offset += length;
  }
  if (!document || typeof document !== "object" || Array.isArray(document))
    throw new Error("The GLB has no valid JSON manifest.");
  return { document, ...(binary ? { binary } : {}) };
}

/** A GLB holding this manifest and binary chunk. */
export function writeGlb(document: unknown, binary?: Uint8Array): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(document));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const binaryLength = binary ? Math.ceil(binary.length / 4) * 4 : 0;
  const total = 12 + 8 + jsonLength + (binary ? 8 + binaryLength : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  out.fill(0x20, 20 + json.length, 20 + jsonLength);
  if (binary) {
    view.setUint32(20 + jsonLength, binaryLength, true);
    view.setUint32(24 + jsonLength, 0x004e4942, true);
    out.set(binary, 28 + jsonLength);
  }
  return out;
}
