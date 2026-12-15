import type { LanguageModelUsage } from "ai";

import type { CallUsage } from "../../src/shared/chat-threads.ts";

export type { CallUsage };

export function callUsage(modelId: string, usage: LanguageModelUsage): CallUsage {
  return {
    modelId,
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens ?? 0,
    cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens ?? 0,
    reasoningTokens: usage.outputTokenDetails?.reasoningTokens ?? 0,
  };
}
