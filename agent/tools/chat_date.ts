import { defineChatTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { requestChatMemory } from "../lib/chat-memory.ts";
import { withChatMemory } from "../lib/chat-memory-store.ts";

export default defineChatTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description: "Read the original date and time of one message in this thread's chat memory.",
  inputSchema: z.object({ id: z.number().int().nonnegative() }),
  execute({ id }, ctx) {
    return withChatMemory(requestChatMemory(ctx), (store) => {
      const entry = store.entries[id];
      if (!entry) throw new Error("That chat message does not exist.");
      return { id, date: entry.date };
    });
  },
});
