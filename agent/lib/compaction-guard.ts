import type { LanguageModelMiddleware } from "ai";

/**
 * A conversation that summarises its context again within this many model calls of
 * starting or of its last summary is chain compacting: something keeps flooding the
 * context (a tool returning a whole pack, a run of large images), and every summary
 * costs a full read of it. That is a bug, never a way to work, so the conversation
 * stops instead of spending on. Over the build of a 362-model pack, compactions came 47 or
 * more calls apart except where a tool flooded the context.
 */
export const minCallsBetweenCompactions = 10;

/** Eve's summary follows a user message with this text (compaction/prompt.js). */
const eveCheckpointMarker = "Summary of our conversation so far:";

type Prompt = Parameters<
  NonNullable<LanguageModelMiddleware["transformParams"]>
>[0]["params"]["prompt"];
type Message = Prompt[number];

const textOf = (message: Message | undefined): string =>
  !message || typeof message.content === "string"
    ? ((message?.content as string | undefined) ?? "")
    : message.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("")
        .trim();

const isClaudeCompaction = (part: { providerOptions?: unknown }) =>
  (part.providerOptions as { anthropic?: { type?: unknown } } | undefined)?.anthropic?.type ===
  "compaction";

/**
 * The latest context summary in a prompt, Eve's or Claude's server-side one, and how
 * many model calls (assistant messages) came after it, or after the start without one.
 */
export function latestSummary(prompt: Prompt): { summary?: string; callsSince: number } {
  for (let index = prompt.length - 1; index >= 0; index--) {
    const message = prompt[index]!;
    // Eve's summary is the assistant message after its marker; Claude's is the message itself.
    const eve = message.role === "user" && textOf(message) === eveCheckpointMarker;
    const claude =
      message.role === "assistant" &&
      typeof message.content !== "string" &&
      message.content.some((part) => part.type === "text" && isClaudeCompaction(part));
    if (eve || claude)
      return {
        summary: textOf(eve ? prompt[index + 1] : message),
        callsSince: prompt.slice(index + (eve ? 2 : 1)).filter((item) => item.role === "assistant")
          .length,
      };
  }
  return { callsSince: prompt.filter((item) => item.role === "assistant").length };
}

export class ChainCompactionError extends Error {
  override name = "ChainCompactionError";
  readonly isRetryable = false;
}

/** Per session: the summary its prompts last carried and the calls made since. */
const sessions = new Map<
  string,
  { summary: string | undefined; calls: number; stopped?: string }
>();

/**
 * Stops a conversation the moment it chain compacts: the call after a new summary
 * throws, the turn fails and stays failed, and every later call of the session fails
 * the same way until CatKit restarts. A session first seen mid-conversation, as after
 * a restart, counts the calls already in its history.
 */
export function compactionGuard(sessionId: string): LanguageModelMiddleware {
  return {
    transformParams: async ({ params }) => {
      const state = sessions.get(sessionId);
      if (state?.stopped) throw new ChainCompactionError(state.stopped);
      const { summary, callsSince } = latestSummary(params.prompt);
      if (!state) {
        sessions.set(sessionId, { summary, calls: callsSince + 1 });
        return params;
      }
      if (summary !== undefined && summary !== state.summary) {
        const calls = state.calls;
        if (calls < minCallsBetweenCompactions) {
          state.stopped = `Chain compaction: this conversation summarised its context again after only ${calls} model call${calls === 1 ? "" : "s"} (the minimum is ${minCallsBetweenCompactions}). Something is flooding its context, such as a tool returning far too much, and each summary costs a full read of it. CatKit stopped the conversation so it can't keep spending. This is a CatKit bug: report it, and start a new conversation to carry on.`;
          throw new ChainCompactionError(state.stopped);
        }
        state.summary = summary;
        state.calls = 0;
      }
      state.calls += 1;
      return params;
    },
  };
}

/** For tests: forget every session's state. */
export function resetCompactionGuard(): void {
  sessions.clear();
}
