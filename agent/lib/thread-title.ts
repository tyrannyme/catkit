import { streamText } from "ai";
import {
  getPack,
  recordThreadBackgroundCall,
  saveGeneratedThreadTitle,
} from "../../src/main/store.ts";
import { autoTitleAllowed } from "../../src/shared/chat-threads.ts";
import type { PredictionTurn } from "../../src/shared/composer-prediction.ts";
import { backgroundModel, type ConductorModelId } from "../../src/shared/models.ts";
import {
  threadTitleInstructions,
  threadTitlePrompt,
  threadTitleText,
} from "../../src/shared/thread-title.ts";
import { roleModel, streamErrors } from "./agent-roles.ts";
import { callUsage } from "./call-usage.ts";

/** The title model; tests replace it. */
export const threadTitler = { model: roleModel };

/**
 * Name a conversation with the builder's cheap model and save the title. Without
 * `regenerate` it only replaces the default "New chat", and skips the call when the
 * thread already has another title. Returns the saved title, or null.
 */
export async function titleThread({
  packId,
  threadId,
  builder,
  turns,
  regenerate = false,
  signal,
}: {
  packId: string;
  threadId: string;
  builder: ConductorModelId;
  turns: readonly PredictionTurn[];
  regenerate?: boolean;
  signal?: AbortSignal;
}): Promise<string | null> {
  const thread = getPack(packId).threads?.find((item) => item.id === threadId);
  if (!thread) throw new Error("Chat thread not found.");
  if (!turns.length || (!regenerate && !autoTitleAllowed(thread))) return null;
  const model = backgroundModel(builder);
  const errors = streamErrors();
  const started = Date.now();
  const timeout = AbortSignal.timeout(60_000);
  const result = streamText({
    ...threadTitler.model({ model, reasoning: "low" }),
    system: threadTitleInstructions,
    prompt: threadTitlePrompt(turns),
    abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    onError: errors.onError,
  });
  const reply = await errors.read(result.text);
  // Counted in the thread's spend and call log, so run reports include it.
  try {
    recordThreadBackgroundCall(packId, threadId, {
      ...callUsage(model, await result.usage),
      source: "title",
      startedAt: new Date(started).toISOString(),
      ms: Date.now() - started,
    });
  } catch (cause) {
    console.warn("[catkit] Could not record the conversation title's usage:", cause);
  }
  const title = threadTitleText(reply);
  return title && saveGeneratedThreadTitle(packId, threadId, title, regenerate) ? title : null;
}
