import assert from "node:assert/strict";
import { test } from "node:test";
import { generateText, type ModelMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eveMessageBody, visibleChatText } from "../src/shared/chat-message.ts";
import { modelFromMessageText } from "../src/shared/models.ts";

test("pack context travels inside the user message and stays out of displayed chat", () => {
  const text = "Build a market stall.\nKeep the canopy red.";
  const context = { catkitPackId: "pack", styleNotes: "Includes </catkit-context>\nand <markup>" };
  const attachment = {
    type: "file" as const,
    data: "pixels",
    mediaType: "image/png",
    filename: "reference.png",
  };
  const body = eveMessageBody("gpt-6.1-sol", text, [attachment], context);
  assert.equal("clientContext" in body, false);
  assert.equal(body.message[1], attachment);
  const content = body.message[0]!;
  assert.equal(content.type, "text");
  if (content.type !== "text") throw new Error("Missing user text");
  assert.equal(modelFromMessageText(content.text), "gpt-6.1-sol");
  assert.equal(visibleChatText(content.text), text);
  const json = content.text.split("\n")[2]!;
  const { catkitMessageId, ...sentContext } = JSON.parse(json);
  assert.match(catkitMessageId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(sentContext, context);
});

test("older messages display normally without removing literal tags from user prose", () => {
  assert.equal(visibleChatText("<catkit-model>gpt-6-luna</catkit-model>\nHello"), "Hello");
  assert.equal(
    visibleChatText("Explain <catkit-model>gpt-6.1-sol</catkit-model>"),
    "Explain <catkit-model>gpt-6.1-sol</catkit-model>",
  );
});

test("Eve's attachment placeholders stay out of displayed chat", () => {
  assert.equal(
    visibleChatText(
      "Fix this.\n\n[Annotated view](annotations/a.png)\n[file: annotated-view.png (image/png)]",
    ),
    "Fix this.\n\n[Annotated view](annotations/a.png)",
  );
  assert.equal(
    visibleChatText("Keep [file: notes (draft)] here."),
    "Keep [file: notes (draft)] here.",
  );
});

test("durable context keeps tool pairs valid across repeated Eve image compactions", async () => {
  // Exercise the installed Eve compaction and the SDK validator. The mock writes each
  // summary; any other request is the next model call, which stops at the provider.
  const { compactMessages } = await import("./eve-compaction.ts");
  const modelReached = new Error("Provider boundary reached");
  let summaries = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      if (options.prompt[0]?.role !== "system" || !/CHECKPOINT/.test(options.prompt[0].content))
        throw modelReached;
      summaries += 1;
      return {
        content: [{ type: "text", text: `Summary ${summaries}: the scene is in progress.` }],
        finishReason: { unified: "stop", raw: "completed" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 2, text: 2, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  const body = eveMessageBody("gpt-6-luna", "Build the scene", [], { catkitPackId: "pack" });
  let messages: ModelMessage[] = [
    { role: "user", content: body.message },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "initial-todo", toolName: "todo", input: {} }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "initial-todo",
          toolName: "todo",
          output: { type: "json", value: { todos: [] } },
        },
      ],
    },
  ];
  // A context message inserted beside the user's own would split a tool call from its result.
  const broken = [...messages];
  broken.splice(2, 0, { role: "user", content: "Client context: pack" });
  await assert.rejects(
    generateText({ model, messages: broken, maxRetries: 0 }),
    /Tool result is missing for tool call initial-todo/,
  );
  for (let index = 0; index < 2; index++) {
    const callId = `preview-${index}`;
    messages.push(
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: callId, toolName: "inspect", input: {} }],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: callId,
            toolName: "inspect",
            output: {
              type: "content",
              value: [
                {
                  type: "file",
                  mediaType: "image/png",
                  data: { type: "data", data: "A".repeat(100_000) },
                },
              ],
            },
          },
        ],
      },
    );
    messages = await compactMessages(messages, model, { threshold: 10_000, recentWindowSize: 1 });
    assert.equal(summaries, index + 1);
  }
  // The request, context and all, is still the user's message after both summaries.
  assert.ok(messages.some((message) => message.content === body.message));
  await assert.rejects(
    generateText({ model, messages, maxRetries: 0 }),
    (error: unknown) => error === modelReached,
  );
});
