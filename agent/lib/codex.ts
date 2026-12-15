import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import { chatgpt } from "eve/models/openai";

type Generated = Awaited<ReturnType<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>>;
type Streamed = Awaited<
  ReturnType<Parameters<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>[0]["doStream"]>
>;
type Part = Streamed["stream"] extends ReadableStream<infer T> ? T : never;
type Finish = Extract<Part, { type: "finish" }>;
type Block = {
  type: "text" | "reasoning";
  text: string;
  providerMetadata?: NonNullable<Finish["providerMetadata"]>;
};

/**
 * The ChatGPT Codex backend only serves streamed responses: a plain request fails
 * with 400 `{"detail":"Stream must be set to true"}`. Eve's compaction summary
 * calls `generateText`, so serve generate calls from the model's stream.
 */
export const streamedGenerate: LanguageModelMiddleware = {
  wrapGenerate: async ({ doStream }) => {
    const { stream, request, response } = await doStream();
    const content: Generated["content"] = [];
    const open = new Map<string, Block>();
    let warnings: Generated["warnings"] = [];
    let metadata = {};
    let finish: Finish | undefined;
    for await (const part of stream as AsyncIterable<Part>) {
      switch (part.type) {
        case "text-start":
        case "reasoning-start": {
          const block: Block = {
            type: part.type === "text-start" ? "text" : "reasoning",
            text: "",
          };
          if (part.providerMetadata) block.providerMetadata = part.providerMetadata;
          open.set(part.id, block);
          content.push(block as Generated["content"][number]);
          break;
        }
        case "text-delta":
        case "reasoning-delta":
          open.get(part.id)!.text += part.delta;
          break;
        case "text-end":
        case "reasoning-end":
          if (part.providerMetadata) open.get(part.id)!.providerMetadata = part.providerMetadata;
          break;
        case "stream-start":
          warnings = part.warnings;
          break;
        case "response-metadata": {
          const { type: _, ...rest } = part;
          metadata = rest;
          break;
        }
        case "finish":
          finish = part;
          break;
        case "error":
          throw part.error;
        case "tool-input-start":
        case "tool-input-delta":
        case "tool-input-end":
        case "raw":
          break;
        default:
          content.push(part);
      }
    }
    if (!finish) throw new Error("The model stream ended without finishing.");
    const { finishReason, usage, providerMetadata } = finish;
    return {
      content,
      finishReason,
      usage,
      warnings,
      response: { ...metadata, ...response },
      ...(providerMetadata && { providerMetadata }),
      ...(request && { request }),
    };
  },
};

/** A Codex model through the local ChatGPT login that also serves `generateText`. */
export const codex = (model: string) =>
  wrapLanguageModel({
    model: chatgpt(model) as Exclude<LanguageModel, string>,
    middleware: streamedGenerate,
  });
