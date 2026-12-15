import test from "node:test";
import assert from "node:assert/strict";
import { inspectGlbTextures } from "../src/shared/glb-textures.ts";

function glb(document: object, binary = new Uint8Array([1, 2, 3, 4])): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(document));
  const padded = new Uint8Array(Math.ceil(json.length / 4) * 4).fill(32);
  padded.set(json);
  const bytes = new Uint8Array(12 + 8 + padded.length + 8 + binary.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.length, true);
  view.setUint32(12, padded.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(padded, 20);
  view.setUint32(20 + padded.length, binary.length, true);
  view.setUint32(24 + padded.length, 0x004e4942, true);
  bytes.set(binary, 28 + padded.length);
  return bytes;
}

test("reads embedded images and deduplicates material uses without loading geometry", () => {
  const bytes = glb({
    images: [{ name: "Painted timber", mimeType: "image/png", bufferView: 0 }],
    bufferViews: [{ buffer: 0, byteOffset: 1, byteLength: 2 }],
    textures: [{ source: 0 }],
    materials: [
      { pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, emissiveTexture: { index: 0 } },
      { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
    ],
  });
  const container = new Uint8Array(bytes.length + 8);
  container.set(bytes, 4);
  const result = inspectGlbTextures(container.subarray(4, 4 + bytes.length));
  assert.equal(result.unsupportedImages, 0);
  assert.equal(result.textures[0]?.name, "Painted timber");
  assert.deepEqual(result.textures[0]?.bytes, new Uint8Array([2, 3]));
  assert.deepEqual(result.textures[0]?.usages, ["Color", "Emission"]);
});

test("handles data images, unsupported compressed images and untextured models", () => {
  assert.deepEqual(inspectGlbTextures(glb({})), { textures: [], unsupportedImages: 0 });
  const result = inspectGlbTextures(
    glb({
      images: [
        { uri: "data:image/png;base64,AQIDBA==" },
        { mimeType: "image/ktx2", bufferView: 0 },
        { uri: "https://example.com/external.png" },
      ],
      bufferViews: [{ byteLength: 4 }],
    }),
  );
  assert.equal(result.textures.length, 1);
  assert.equal(result.unsupportedImages, 2);
  assert.deepEqual(result.textures[0]?.bytes, new Uint8Array([1, 2, 3, 4]));
});

test("rejects truncated and out-of-bounds image payloads", () => {
  const bytes = glb({});
  assert.throws(() => inspectGlbTextures(bytes.subarray(0, bytes.length - 1)), /incomplete/);
  assert.throws(
    () =>
      inspectGlbTextures(
        glb({
          images: [{ mimeType: "image/png", bufferView: 0 }],
          bufferViews: [{ byteOffset: 3, byteLength: 4 }],
        }),
      ),
    /beyond/,
  );
});
