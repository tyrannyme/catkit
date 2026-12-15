import { generateText, type LanguageModel, type ModelMessage } from "ai";

const eve = await import(new URL("harness/compaction/engine.js", import.meta.resolve("eve")).href);

/** Eve's compaction with the summary written by `model`, as an Eve session does. */
export async function compactMessages(
  messages: ModelMessage[],
  model: LanguageModel,
  config: { threshold: number; recentWindowSize: number },
  forceSummary = false,
): Promise<ModelMessage[]> {
  const result: { messages: ModelMessage[] } = await eve.compactMessages(
    messages,
    config,
    async (prompt: { messages: ModelMessage[]; system: string }) =>
      (await generateText({ model, ...prompt })).text,
    forceSummary,
  );
  return result.messages;
}

export const shouldCompact: (
  messages: ModelMessage[],
  config: { threshold: number; recentWindowSize: number },
) => boolean = eve.shouldCompact;
