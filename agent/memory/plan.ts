import { defineMemory, defineMemoryProvider, type MemoryTurnStartedContext } from "eve/memory";
import { chatMemoryScope } from "../lib/chat-memory.ts";
import { noPlanRecall, plannedRecall } from "../lib/work-plan.ts";

/** The text of the message that started this turn. */
const incomingText = (ctx: MemoryTurnStartedContext) =>
  ctx.turn.input
    .flatMap((message) =>
      typeof message.content === "string"
        ? [message.content]
        : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
    )
    .at(-1);

// One stable ID, so each recall replaces the last. The tool's description stays
// static: a changing tool definition would rewrite the prompt cache every update.
const message = (content: string) => ({ messages: [{ id: "work-plan", content }] });

export default defineMemory({
  description: "This conversation's saved plan, kept by the todo tool.",
  provider: defineMemoryProvider({
    recall: {
      // Nothing to recall means nothing to say on a session's first turn. A later
      // turn of the session replaces its earlier record, so it must not keep an old plan.
      "turn.started": (ctx) => {
        const content = plannedRecall(
          ctx.memory.scope.value as string,
          incomingText(ctx),
          `${ctx.session.id}:${ctx.turn.id}`,
        );
        if (content) return message(content);
        return ctx.messages.length ? message(noPlanRecall) : null;
      },
    },
  }),
  scope: chatMemoryScope,
});
