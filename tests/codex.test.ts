import assert from "node:assert/strict";
import { test } from "node:test";
import { APICallError, generateText, wrapLanguageModel, type ModelMessage } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { streamedGenerate } from "../agent/lib/codex.ts";
import { compactMessages } from "./eve-compaction.ts";

const { createCodexSubscriptionModel } = await import(
  new URL("public/models/openai/chatgpt/model.js", import.meta.resolve("eve")).href
);
const { resolveModelProfile } = await import(
  new URL("harness/model-profile.js", import.meta.resolve("eve")).href
);

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 20, text: 10, reasoning: 10 },
};

/** Behaves like the ChatGPT Codex backend: streamed requests only. */
function codexBackend(summary: string) {
  return new MockLanguageModelV4({
    provider: "codex.responses",
    modelId: "gpt-6-luna",
    doGenerate: async () => {
      throw new APICallError({
        message: "Bad Request",
        url: "https://chatgpt.com/backend-api/codex/responses",
        requestBodyValues: {},
        statusCode: 400,
        responseBody: '{"detail":"Stream must be set to true"}',
      });
    },
    doStream: async () => ({
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "response-metadata", id: "resp_1", modelId: "gpt-6-luna" },
        { type: "reasoning-start", id: "rs_1", providerMetadata: { openai: { itemId: "rs_1" } } },
        { type: "reasoning-delta", id: "rs_1", delta: "**Summarising**" },
        {
          type: "reasoning-end",
          id: "rs_1",
          providerMetadata: { openai: { itemId: "rs_1", reasoningEncryptedContent: "gAAAA" } },
        },
        { type: "text-start", id: "msg_1" },
        { type: "text-delta", id: "msg_1", delta: summary.slice(0, 8) },
        { type: "text-delta", id: "msg_1", delta: summary.slice(8) },
        { type: "text-end", id: "msg_1" },
        {
          type: "tool-call",
          toolCallId: "call_1",
          toolName: "todo",
          input: "{}",
        },
        { type: "finish", finishReason: { unified: "stop", raw: "completed" }, usage },
      ]),
    }),
  });
}

/**
 * The shape of the Knight benchmark's Luna history when compaction fired: a long
 * run of reasoning + tool-call turns whose encrypted reasoning survives Eve's
 * tool-result cap, so Eve has to ask the model for a summary.
 */
function lunaHistory(turns: number): ModelMessage[] {
  const messages: ModelMessage[] = [{ role: "user", content: "Model the Knight chess piece." }];
  for (let turn = 0; turn < turns; turn++) {
    const id = `call_${turn}`;
    messages.push(
      {
        role: "assistant",
        content: [
          {
            type: "reasoning",
            text: "**Refining the muzzle**",
            providerOptions: {
              openai: { itemId: `rs_${turn}`, reasoningEncryptedContent: "g".repeat(4000) },
            },
          },
          {
            type: "tool-call",
            toolCallId: id,
            toolName: "blender_refine_model",
            input: { note: "Extend the muzzle." },
            providerOptions: { openai: { itemId: `fc_${turn}` } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: id,
            toolName: "blender_refine_model",
            output: {
              type: "content",
              value: [
                { type: "text", text: JSON.stringify({ revisionCount: turn, triangles: 412 }) },
                {
                  type: "file",
                  data: { type: "data", data: "iVBORw0KGgo=" },
                  mediaType: "image/png",
                },
              ],
            },
            providerOptions: { openai: { itemId: `fc_${turn}` } },
          },
        ],
      },
    );
  }
  return messages;
}

// 75% of a 200K window, less the request envelope, as in the failing runs.
const config = { threshold: 126_000, recentWindowSize: 10 };

test("Codex compaction summaries fail without streaming", async () => {
  await assert.rejects(
    compactMessages(lunaHistory(150), codexBackend("unused"), config),
    (error: APICallError) => error.responseBody === '{"detail":"Stream must be set to true"}',
  );
});

test("Codex compaction summaries stream, and the request and kept tool turns stay paired", async () => {
  const summary = "## Handoff summary\nThe knight is at revision 149.";
  const model = wrapLanguageModel({ model: codexBackend(summary), middleware: streamedGenerate });
  const compacted: ModelMessage[] = await compactMessages(lunaHistory(150), model, config);
  assert.deepEqual(compacted[1], { role: "assistant", content: summary });
  const tail = compacted.slice(2);
  // Eve 1.0 replays the request being worked on after the summary.
  assert.deepEqual(tail[0], { role: "user", content: "Model the Knight chess piece." });
  const calls = tail.flatMap((m) =>
    m.role === "assistant" && Array.isArray(m.content)
      ? m.content.flatMap((p) => (p.type === "tool-call" ? [p.toolCallId] : []))
      : [],
  );
  const results = tail.flatMap((m) =>
    m.role === "tool"
      ? m.content.flatMap((p) => (p.type === "tool-result" ? [p.toolCallId] : []))
      : [],
  );
  assert.deepEqual(results, calls);
});

test("generate calls keep reasoning metadata, text, tool calls and usage from the stream", async () => {
  const model = wrapLanguageModel({
    model: codexBackend("Hello, knight."),
    middleware: streamedGenerate,
  });
  const result = await generateText({ model, prompt: "Hi" });
  assert.equal(result.text, "Hello, knight.");
  assert.equal(result.reasoningText, "**Summarising**");
  assert.deepEqual(result.reasoning[0]!.providerMetadata, {
    openai: { itemId: "rs_1", reasoningEncryptedContent: "gAAAA" },
  });
  assert.deepEqual(
    result.toolCalls.map((call) => call.toolName),
    ["todo"],
  );
  assert.equal(result.finishReason, "stop");
  assert.equal(result.usage.inputTokens, 100);
  assert.equal(result.response.id, "resp_1");
});

test("Codex requests carry Eve's prompt cache key as the session ID header", async () => {
  const sent: Headers[] = [];
  const model = wrapLanguageModel({
    model: createCodexSubscriptionModel(
      { model: "gpt-6-astra" },
      {
        broker: { getToken: async () => ({ token: "token", accountId: "account" }) },
        fetch: async (_url: string, init: RequestInit) => {
          sent.push(new Headers(init.headers));
          return new Response('{"detail":"stop here"}', { status: 400 });
        },
      },
    ),
    middleware: streamedGenerate,
  });
  // Eve adds the key to the providers it lists as "codex", which wrapping keeps.
  assert.equal(resolveModelProfile(model).provider, "codex");
  await assert.rejects(
    generateText({
      model,
      prompt: "Build a crate.",
      maxRetries: 0,
      providerOptions: { openai: { promptCacheKey: "session-key" } },
    }),
  );
  assert.equal(sent[0]!.get("session-id"), "session-key");
  assert.equal(sent[0]!.get("authorization"), "Bearer token");
});
