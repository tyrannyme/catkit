import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { moveToolImagesToUserMessages, openCodeGo } from "../agent/lib/opencode-go.ts";
import { withoutTupleItems } from "../agent/lib/tool-schema.ts";
import { guidanceByModel, guidanceForModel } from "../agent/lib/instruction-guidance.ts";

type Prompt = Parameters<typeof moveToolImagesToUserMessages>[0];

const image = (data: string) => ({
  type: "file" as const,
  data: { type: "data" as const, data },
  mediaType: "image/png",
});

test("tool-returned images move into a user message after the tool results", () => {
  const prompt: Prompt = [
    { role: "user", content: [{ type: "text", text: "Build a barrel" }] },
    {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "a", toolName: "read_capture", input: {} },
        { type: "tool-call", toolCallId: "b", toolName: "pack_context", input: {} },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "a",
          toolName: "read_capture",
          output: {
            type: "content",
            value: [{ type: "text", text: '{"path":"hero.png"}' }, image("AAAA")],
          },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "b",
          toolName: "pack_context",
          output: { type: "json", value: { models: [] } },
        },
      ],
    },
  ];
  const result = moveToolImagesToUserMessages(prompt);

  assert.equal(result.length, 5);
  assert.deepEqual(result.slice(0, 2), prompt.slice(0, 2));
  assert.deepEqual(result[2], {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "a",
        toolName: "read_capture",
        output: {
          type: "text",
          value: '{"path":"hero.png"}\n[image shown in the next user message]',
        },
      },
    ],
  });
  // Tool messages must stay contiguous after the assistant's tool calls.
  assert.deepEqual(result[3], prompt[3]);
  assert.deepEqual(result[4], {
    role: "user",
    content: [{ type: "text", text: "Images returned by read_capture (a):" }, image("AAAA")],
  });
});

test("prompts without tool images are unchanged", () => {
  const prompt: Prompt = [
    { role: "system", content: "Instructions" },
    { role: "user", content: [{ type: "text", text: "Hello" }, image("BBBB")] },
  ];
  assert.deepEqual(moveToolImagesToUserMessages(prompt), prompt);
});

test("OpenCode Go models read the saved key", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-opencode-"));
  const previousData = process.env.CATKIT_DATA_DIR;
  try {
    process.env.CATKIT_DATA_DIR = path.join(directory, "packs-data");
    assert.throws(() => openCodeGo("kimi-k3", "session"), /settings under Connections/);
    fs.writeFileSync(
      path.join(directory, "providers.json"),
      JSON.stringify({ openrouterKey: "sk-or-v1-kept", opencodeGoKey: "sk-opencode-test-value" }),
    );
    const model = openCodeGo("kimi-k3", "session") as { modelId: string };
    assert.equal(model.modelId, "kimi-k3");
  } finally {
    if (previousData === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previousData;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("OpenCode Go models use Sol's guidance until they are evaluated", () => {
  assert.equal(guidanceForModel("opencode-go/qwen3.8-max"), guidanceByModel["gpt-6.1-sol"]);
  assert.equal(guidanceForModel("gpt-6.3-astra"), guidanceByModel["gpt-6.3-astra"]);
});

test("tuple item lists become one item schema with the same fixed length", () => {
  const vector = {
    type: "array",
    items: [{ type: "number" }, { type: "number" }, { type: "number" }],
    additionalItems: false,
    minItems: 3,
    maxItems: 3,
  };
  const pair = { type: "array", items: [{ type: "string" }, { type: "number" }], minItems: 2 };
  assert.deepEqual(
    withoutTupleItems({ type: "object", properties: { position: vector, entry: pair } }),
    {
      type: "object",
      properties: {
        position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        entry: {
          type: "array",
          items: { anyOf: [{ type: "string" }, { type: "number" }] },
          minItems: 2,
        },
      },
    },
  );
});
