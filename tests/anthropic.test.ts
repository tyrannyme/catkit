import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { LanguageModel } from "ai";
import agent from "../agent/agent.ts";
import { claude, claudeAgentOptions, compactionSummaries } from "../agent/lib/anthropic.ts";
import { compactionSummaryEnd, compactionSummaryStart } from "../src/shared/compaction-summary.ts";
import { activeConductorModel } from "../agent/lib/model-selection.ts";
import { resolveDynamic } from "./eve-events.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

function withSavedKeys<T>(keys: Record<string, string> | null, run: () => T): T {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-anthropic-"));
  const previousData = process.env.CATKIT_DATA_DIR;
  try {
    process.env.CATKIT_DATA_DIR = path.join(directory, "packs-data");
    if (keys) fs.writeFileSync(path.join(directory, "providers.json"), JSON.stringify(keys));
    return run();
  } finally {
    if (previousData === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previousData;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("Claude models need the saved Anthropic key", () => {
  withSavedKeys(null, () => {
    assert.throws(() => claude("claude-opus-5-5"), /settings under Connections/);
  });
  withSavedKeys({ anthropicKey: "sk-ant-test-value" }, () => {
    const model = claude("claude-opus-5-5") as { modelId: string; provider: string };
    assert.equal(model.modelId, "claude-opus-5-5");
    // Eve adds prompt-cache breakpoints only for providers it recognizes as Anthropic.
    assert.match(model.provider, /anthropic/);
  });
});

test("a Claude selection runs on the Anthropic provider at the recommended effort", () => {
  withSavedKeys({ anthropicKey: "sk-ant-test-value" }, () => {
    contextStorage.run(new ContextContainer(), () => {
      activeConductorModel.update(() => "claude-sonnet-5-5");
      const selection = resolveDynamic<{
        model: { modelId: string; provider: string };
        reasoning?: string;
        modelContextWindowTokens?: number;
      }>(agent.model, { session: { id: "session" } });
      assert.equal(selection.model.modelId, "claude-sonnet-5-5");
      assert.match(selection.model.provider, /anthropic/);
      assert.equal(selection.reasoning, "high");
      // Claude's real window keeps Eve's client-side trimming from editing its history.
      assert.equal(selection.modelContextWindowTokens, 1_000_000);
    });
  });
});

test("Claude requests send tool schemas in the form Anthropic accepts", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-anthropic-"));
  const previousData = process.env.CATKIT_DATA_DIR;
  const previousFetch = globalThis.fetch;
  let body = "";
  let beta = "";
  try {
    process.env.CATKIT_DATA_DIR = path.join(directory, "packs-data");
    fs.writeFileSync(
      path.join(directory, "providers.json"),
      JSON.stringify({ anthropicKey: "sk-ant-test-value" }),
    );
    globalThis.fetch = async (_input, init) => {
      body = String(init?.body);
      beta = new Headers(init?.headers).get("anthropic-beta") ?? "";
      return new Response("{}", { status: 401 });
    };
    const model = claude("claude-haiku-5-5") as Extract<LanguageModel, { doStream: unknown }>;
    await assert.rejects(
      async () =>
        model.doStream({
          prompt: [{ role: "user", content: [{ type: "text", text: "Move it" }] }],
          providerOptions: claudeAgentOptions("claude-haiku-5-5"),
          tools: [
            {
              type: "function",
              name: "arrange_playground",
              inputSchema: {
                type: "object",
                properties: {
                  position: {
                    type: "array",
                    items: [{ type: "number" }, { type: "number" }, { type: "number" }],
                    additionalItems: false,
                    minItems: 3,
                    maxItems: 3,
                  },
                },
              },
            },
            {
              type: "function",
              name: "manage_playground_scene",
              inputSchema: {
                oneOf: [
                  {
                    type: "object",
                    properties: {
                      action: { type: "string", const: "create" },
                      name: { type: "string" },
                    },
                    required: ["action", "name"],
                  },
                  {
                    type: "object",
                    properties: {
                      action: { type: "string", const: "rename" },
                      sceneId: { type: "string" },
                      name: { type: "string" },
                    },
                    required: ["action", "sceneId", "name"],
                  },
                ],
              },
            },
          ],
        }),
      /Anthropic rejected the saved API key/,
    );
    const request = JSON.parse(body);
    // Server-side edits, never client-side ones. Haiku clears old tool results and
    // compacts below its 100K price step; earlier thinking is never cleared.
    assert.deepEqual(
      request.context_management.edits.map(
        (edit: { type: string; trigger?: { value: number } }) => [edit.type, edit.trigger?.value],
      ),
      [
        ["clear_tool_uses_20250919", 50_000],
        ["compact_20260112", 80_000],
      ],
    );
    assert.match(beta, /compact-2026-01-12/);
    const [arrange, manage] = request.tools;
    assert.deepEqual(arrange.input_schema.properties.position, {
      type: "array",
      items: { type: "number" },
      minItems: 3,
      maxItems: 3,
    });
    // Anthropic requires an object at the root, so unions merge into one object.
    assert.equal(manage.input_schema.type, "object");
    assert.deepEqual(manage.input_schema.properties.action, {
      type: "string",
      enum: ["create", "rename"],
    });
    assert.deepEqual(manage.input_schema.required, ["action", "name"]);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousData === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previousData;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("Sonnet, Opus and Fable keep their thinking and compact at 400K of their 1M window", () => {
  for (const model of ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1"])
    assert.deepEqual(claudeAgentOptions(model).anthropic.contextManagement.edits, [
      { type: "compact_20260112", trigger: { type: "input_tokens", value: 400_000 } },
    ]);
});

test("a compaction summary is marked for the chat and sent back as the API wrote it", async () => {
  const stream = new ReadableStream({
    start(controller) {
      for (const part of [
        { type: "text-start", id: "0", providerMetadata: { anthropic: { type: "compaction" } } },
        { type: "text-delta", id: "0", delta: "Summary" },
        { type: "text-end", id: "0" },
        { type: "text-start", id: "1" },
        { type: "text-delta", id: "1", delta: "Done." },
        { type: "text-end", id: "1" },
      ])
        controller.enqueue(part);
      controller.close();
    },
  });
  const wrapped = await compactionSummaries.wrapStream!({
    doStream: async () => ({ stream }) as never,
  } as never);
  const text: Record<string, string> = {};
  for await (const part of wrapped.stream as unknown as AsyncIterable<{
    type: string;
    id: string;
    delta?: string;
  }>)
    if (part.type === "text-delta") text[part.id] = (text[part.id] ?? "") + part.delta;
  assert.deepEqual(text, {
    "0": `${compactionSummaryStart}Summary${compactionSummaryEnd}`,
    "1": "Done.",
  });
  const params = await compactionSummaries.transformParams!({
    params: {
      prompt: [
        {
          role: "assistant",
          content: [
            {
              type: "text",
              text: text["0"]!,
              providerOptions: { anthropic: { type: "compaction" } },
            },
            { type: "text", text: "Done." },
          ],
        },
      ],
    },
  } as never);
  assert.deepEqual(
    (params.prompt[0]!.content as Array<{ text: string }>).map((part) => part.text),
    ["Summary", "Done."],
  );
});
