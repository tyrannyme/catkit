import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { LanguageModel } from "ai";
import jpeg from "jpeg-js";
import { decodePng } from "../agent/lib/glb-palette.ts";
import { claude } from "../agent/lib/anthropic.ts";
import {
  encodePng,
  imageSize,
  limitedImages,
  limitImage,
  maxImageEdge,
} from "../agent/lib/image-limits.ts";

/** A picture whose left half is red and right half blue, so a resize shows what it kept. */
function split(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rgba.set(x < width / 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * width + x) * 4);
  return rgba;
}
const png = (width: number, height: number) => encodePng(split(width, height), { width, height });
const photo = (width: number, height: number) =>
  jpeg.encode({ data: split(width, height), width, height }, 90).data;

test("image sizes come from the header of each format", () => {
  assert.deepEqual(imageSize(png(40, 30)), { format: "png", width: 40, height: 30 });
  assert.deepEqual(imageSize(photo(40, 30)), { format: "jpeg", width: 40, height: 30 });
  const gif = Buffer.from("GIF89a\x28\x00\x1e\x00\x00\x00\x00", "latin1");
  assert.deepEqual(imageSize(gif), { format: "gif", width: 40, height: 30 });
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0, "ascii");
  webp.write("WEBP", 8, "ascii");
  webp.write("VP8X", 12, "ascii");
  webp.writeUIntLE(3999, 24, 3);
  webp.writeUIntLE(1999, 27, 3);
  assert.deepEqual(imageSize(webp), { format: "webp", width: 4000, height: 2000 });
  assert.equal(imageSize(Buffer.from("not an image")), undefined);
});

test("a tall PNG shrinks to the limit with its aspect ratio and colours", () => {
  const result = limitImage(png(1000, 3600), { format: "png", width: 1000, height: 3600 });
  assert.ok(!("omitted" in result));
  const size = imageSize(result.bytes)!;
  assert.equal(size.height, maxImageEdge);
  assert.equal(size.width, Math.floor((1000 * maxImageEdge) / 3600));
  assert.equal(result.mediaType, "image/png");
  const { rgba, width, height } = decodePng(result.bytes);
  assert.deepEqual([...rgba.subarray(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...rgba.subarray(((height - 1) * width + width - 1) * 4)], [0, 0, 255, 255]);
});

test("a wide JPEG stays a JPEG within the limit", () => {
  const result = limitImage(photo(3400, 200), { format: "jpeg", width: 3400, height: 200 });
  assert.ok(!("omitted" in result));
  assert.equal(result.mediaType, "image/jpeg");
  assert.equal(imageSize(result.bytes)!.width, maxImageEdge);
});

test("Claude requests carry no image over the limit, new or from an old history", async () => {
  const big = png(800, 3100);
  const small = png(64, 64);
  const wide = photo(3300, 100);
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0, "ascii");
  webp.write("WEBP", 8, "ascii");
  webp.write("VP8X", 12, "ascii");
  webp.writeUIntLE(3999, 24, 3);
  webp.writeUIntLE(999, 27, 3);
  const file = (data: Uint8Array | string, mediaType: string) => ({
    type: "file" as const,
    mediaType,
    data: { type: "data" as const, data },
  });
  const run = limitedImages.transformParams!;
  const { prompt } = await run({
    type: "stream",
    model: {} as never,
    params: {
      prompt: [
        // Twenty-odd earlier results, one of them too big, as in a long conversation.
        ...Array.from({ length: 24 }, (_, index) => ({
          role: "tool" as const,
          content: [
            {
              type: "tool-result" as const,
              toolCallId: `call-${index}`,
              toolName: "review",
              output: {
                type: "content" as const,
                value: [
                  { type: "text" as const, text: "sheet" },
                  file(index === 3 ? Buffer.from(big).toString("base64") : small, "image/png"),
                ],
              },
            },
          ],
        })),
        { role: "user", content: [file(wide, "image/jpeg"), file(webp, "image/webp")] },
      ],
    },
  } as never);
  const results = prompt
    .slice(0, 24)
    .map(
      (message) =>
        (message as { content: Array<{ output: { value: Array<Record<string, any>> } }> })
          .content[0]!.output.value[1]!,
    );
  const sized = results.map((part) =>
    imageSize(
      typeof part.data.data === "string" ? Buffer.from(part.data.data, "base64") : part.data.data,
    )!,
  );
  assert.equal(sized[3]!.height, maxImageEdge);
  // Base64 stays base64, and images that fit are not touched.
  assert.equal(typeof results[3]!.data.data, "string");
  assert.equal(results[0]!.data.data, small);
  assert.ok(sized.every((size) => Math.max(size.width, size.height) <= maxImageEdge));
  const user = (prompt[24] as { content: Array<Record<string, any>> }).content;
  assert.equal(imageSize(user[0]!.data.data)!.width, maxImageEdge);
  // A format that cannot be resized here becomes a note instead of a rejected request.
  assert.equal(user[1]!.type, "text");
  assert.match(user[1]!.text, /4000×1000 px was left out/);
});

test("the Claude model resizes images before they reach Anthropic", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-images-"));
  const previousData = process.env.CATKIT_DATA_DIR;
  const previousFetch = globalThis.fetch;
  let body = "";
  try {
    process.env.CATKIT_DATA_DIR = path.join(directory, "packs-data");
    fs.writeFileSync(
      path.join(directory, "providers.json"),
      JSON.stringify({ anthropicKey: "sk-ant-test-value" }),
    );
    globalThis.fetch = async (_input, init) => {
      body = String(init?.body);
      return new Response("{}", { status: 401 });
    };
    const model = claude("claude-opus-5-5") as Extract<LanguageModel, { doStream: unknown }>;
    await assert.rejects(
      async () =>
        model.doStream({
          prompt: [
            {
              role: "user",
              content: [
                {
                  type: "file",
                  mediaType: "image/png",
                  data: { type: "data", data: png(900, 3200) },
                },
              ],
            },
          ] as never,
        }),
      /Anthropic rejected the saved API key/,
    );
    const image = JSON.stringify(JSON.parse(body).messages).match(/"data":"([^"]+)"/)![1]!;
    const size = imageSize(Buffer.from(image, "base64"))!;
    assert.equal(size.height, maxImageEdge);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousData === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previousData;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
