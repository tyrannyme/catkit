import assert from "node:assert/strict";
import { test } from "node:test";
import { generateText, type ModelMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { shouldCompact, compactMessages } from "./eve-compaction.ts";

const { estimateTokens } = await import(
  new URL("harness/token-estimate.js", import.meta.resolve("eve")).href
);

function image(width: number, height: number, bytes = 1024) {
  const png = Buffer.alloc(bytes, 123);
  Buffer.from("89504e470d0a1a0a", "hex").copy(png);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12, "ascii");
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return {
    type: "file" as const,
    mediaType: "image/png",
    data: { type: "data" as const, data: png.toString("base64") },
  };
}

test("image transport size does not determine token count, but dimensions do", () => {
  assert.equal(
    estimateTokens([image(768, 768, 1024)]),
    estimateTokens([image(768, 768, 2_000_000)]),
  );
  assert.ok(estimateTokens([image(4096, 4096)]) > estimateTokens([image(768, 768)]));
  assert.ok(estimateTokens([image(100_000, 100_000)]) < 17_000);
  const unknown = {
    type: "file",
    mediaType: "image/jpeg",
    data: { type: "data", data: "unknown dimensions" },
  };
  assert.ok(estimateTokens([unknown]) >= estimateTokens([image(4096, 4096)]));
});

test("text content retains the original estimator", () => {
  const text = [{ role: "user", content: "A".repeat(100_000) }];
  assert.equal(estimateTokens(text), Math.ceil(JSON.stringify(text).length / 4));
});

test("three large previews remain real image parts at the next model boundary", async () => {
  const parts = [
    image(768, 768, 2_000_000),
    image(768, 768, 2_000_000),
    image(768, 768, 2_000_000),
  ];
  const messages: ModelMessage[] = [
    { role: "user", content: "Build and inspect a market" },
    {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "create", toolName: "blender_create_model", input: {} },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "create",
          toolName: "blender_create_model",
          output: { type: "content", value: parts },
        },
      ],
    },
  ];
  const config = { threshold: 180_000, recentWindowSize: 8 };
  assert.ok(
    JSON.stringify(messages).length / 4 > config.threshold,
    "Old estimator prematurely compacted these previews",
  );
  assert.equal(shouldCompact(messages, config), false);
  const providerReached = new Error("Provider boundary reached");
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      throw providerReached;
    },
  });
  await assert.rejects(
    generateText({ model, messages, maxRetries: 0 }),
    (error: unknown) => error === providerReached,
  );
  const output = model.doGenerateCalls[0]!.prompt.find((message) => message.role === "tool")!
    .content[0]!;
  assert.equal(output.type, "tool-result");
  if (output.type !== "tool-result" || output.output.type !== "content")
    throw new Error("Image output was replaced");
  assert.equal(output.output.value.length, 3);
  for (const part of output.output.value) {
    assert.equal(
      part.type,
      "file",
      "Compaction must not replace pixels with attachment text stubs",
    );
    if (part.type !== "file") throw new Error("Missing image part");
    assert.equal(part.mediaType, "image/png");
    assert.equal(part.data.type, "data");
    if (part.data.type !== "data") throw new Error("Missing inline pixel data");
    assert.ok(part.data.data.length > 1_000_000);
  }
});

test("oversized text tool results still trigger and complete heuristic compaction", async () => {
  const messages: ModelMessage[] = [
    { role: "user", content: "Read the document" },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "read", toolName: "read_file", input: {} }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "read",
          toolName: "read_file",
          output: { type: "text", value: "Long document. ".repeat(10_000) },
        },
      ],
    },
  ];
  const config = { threshold: 10_000, recentWindowSize: 1 };
  assert.equal(shouldCompact(messages, config), true);
  // Since Eve 1.0.0-rc.9, compaction summarizes at once instead of first capping tool results.
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: "Read the document; it repeats one sentence." }],
      finishReason: { unified: "stop", raw: "completed" },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 2, text: 2, reasoning: 0 },
      },
      warnings: [],
    }),
  });
  const compacted = await compactMessages(messages, model, config);
  assert.equal(shouldCompact(compacted, config), false);
  assert.equal(model.doGenerateCalls.length, 1);
});
