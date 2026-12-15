import { createAnthropic, type AnthropicProviderOptions } from "@ai-sdk/anthropic";
import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import { claudeCompactionTokens } from "../../src/shared/chat-threads.ts";
import {
  compactionSummaryEnd,
  compactionSummaryStart,
  unwrapCompactionSummary,
} from "../../src/shared/compaction-summary.ts";
import { limitedImages } from "./image-limits.ts";
import { savedProviderSettings } from "./provider-settings.ts";
import { portableToolSchemas } from "./tool-schema.ts";

export function anthropicKey(): string {
  const key = savedProviderSettings().anthropicKey;
  if (key) return key;
  throw new Error("Connect Anthropic in CatKit’s settings under Connections to use Claude models.");
}

type Metadata = { anthropic?: { type?: unknown; contextManagement?: unknown } } | undefined;
const isCompaction = (metadata: unknown) =>
  (metadata as Metadata)?.anthropic?.type === "compaction";

/**
 * Marks compaction summaries so the chat shows a divider instead of the summary,
 * and sends them back exactly as the API wrote them. Context edits are logged,
 * since they only show in the bill otherwise.
 */
export const compactionSummaries: LanguageModelMiddleware = {
  transformParams: async ({ params }) => ({
    ...params,
    prompt: params.prompt.map((message) =>
      message.role === "assistant"
        ? {
            ...message,
            content: message.content.map((part) =>
              part.type === "text" && isCompaction(part.providerOptions)
                ? { ...part, text: unwrapCompactionSummary(part.text) }
                : part,
            ),
          }
        : message,
    ),
  }),
  wrapStream: async ({ doStream }) => {
    const result = await doStream();
    const summaries = new Set<string>();
    return {
      ...result,
      stream: result.stream.pipeThrough(
        new TransformStream({
          transform(part, controller) {
            if (part.type === "text-start" && isCompaction(part.providerMetadata)) {
              summaries.add(part.id);
              controller.enqueue(part);
              controller.enqueue({
                type: "text-delta",
                id: part.id,
                delta: compactionSummaryStart,
              });
              return;
            }
            if (part.type === "text-end" && summaries.has(part.id))
              controller.enqueue({ type: "text-delta", id: part.id, delta: compactionSummaryEnd });
            if (part.type === "finish") {
              const edits = (part.providerMetadata as Metadata)?.anthropic?.contextManagement as
                | { appliedEdits?: unknown[] }
                | undefined;
              if (edits?.appliedEdits?.length || summaries.size)
                console.info(
                  `[catkit] Claude context edits: ${JSON.stringify([...(edits?.appliedEdits ?? []), ...(summaries.size ? [{ type: "compaction" }] : [])])}`,
                );
            }
            controller.enqueue(part);
          },
        }),
      ),
    };
  },
  wrapGenerate: async ({ doGenerate }) => {
    const result = await doGenerate();
    return {
      ...result,
      content: result.content.map((part) =>
        part.type === "text" && isCompaction(part.providerMetadata)
          ? { ...part, text: `${compactionSummaryStart}${part.text}${compactionSummaryEnd}` }
          : part,
      ),
    };
  },
};

/**
 * A Claude model on the saved Anthropic API key. The key is passed explicitly so
 * a Claude subscription login is never used. Eve adds the prompt-cache
 * breakpoints for Anthropic models itself.
 */
export function claude(model: string): Exclude<LanguageModel, string> {
  const provider = createAnthropic({
    apiKey: anthropicKey(),
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.status === 401)
        throw new Error(
          "Anthropic rejected the saved API key. Update it in CatKit’s settings under Connections.",
        );
      return response;
    },
  });
  return wrapLanguageModel({
    model: provider(model),
    middleware: [portableToolSchemas, limitedImages, compactionSummaries],
  });
}

export const claudeProviderOptions = {
  anthropic: {
    // Summaries let the chat show what Claude is working through.
    thinking: { type: "adaptive", display: "summarized" },
    // A safeguard refusal continues on the recommended fallback model.
    fallbacks: "default",
  },
} satisfies { anthropic: AnthropicProviderOptions };

/**
 * The building agent's options, following Anthropic's guidance for long tool
 * loops: earlier thinking stays (clearing it rewrites the prompt cache from that
 * point on every step), and server-side compaction replaces older turns with a
 * summary once the prompt reaches the trigger. Everything happens on the server,
 * so the history CatKit sends is never edited and preserved thinking stays valid.
 * https://platform.claude.com/docs/en/build-with-claude/compaction-threshold
 */
export function claudeAgentOptions(model: string) {
  // Where each model compacts is in claudeCompactionTokens. Haiku also clears old
  // tool results before then, in batches big enough that each cache rewrite pays
  // for itself; scripts and modules can be reread with pack_context.
  const haiku = model.includes("haiku");
  return {
    anthropic: {
      ...claudeProviderOptions.anthropic,
      contextManagement: {
        edits: [
          ...(haiku
            ? [
                {
                  type: "clear_tool_uses_20250919" as const,
                  trigger: { type: "input_tokens" as const, value: 50_000 },
                  keep: { type: "tool_uses" as const, value: 4 },
                  clearAtLeast: { type: "input_tokens" as const, value: 15_000 },
                  clearToolInputs: true,
                  excludeTools: ["todo"],
                },
              ]
            : []),
          {
            type: "compact_20260112" as const,
            trigger: { type: "input_tokens" as const, value: claudeCompactionTokens(model) },
          },
        ],
      },
    },
  } satisfies { anthropic: AnthropicProviderOptions };
}
