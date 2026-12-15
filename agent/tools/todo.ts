import { defineChatTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { requestChatMemory } from "../lib/chat-memory.ts";
import { readPlan, savePlan, todoItem } from "../lib/work-plan.ts";

// Eve 0.65 removed its built-in todo tool; this keeps the same contract for CatKit's guidance.
export default defineChatTool({
  description: [
    "Create and manage a structured task list for this conversation.",
    "Use it for work with several deliverables or a long run, such as a set of models, a kit or several tasks from the user, not for one prop or one change to a model. Update it in the same step as your next real tool call, never as a call on its own.",
    "Call with `todos` to replace the entire list; call without `todos` to read it. Both return the full list with status counts.",
    "Give each task an end you can check. Mark it in_progress when you start it and completed when it is done. Keep only one task in_progress.",
    "The list is saved with the conversation. An unfinished plan is shown to you again on automatic follow-ups and after compaction, and on the next user message only if you updated it in the turn before, labelled with its request; update it each turn you keep working on it. Read the full list before replacing a shortened one.",
  ].join("\n"),
  inputSchema: z.strictObject({
    todos: z
      .array(todoItem)
      .max(100)
      .optional()
      .describe("The updated todo list. Omit to read the current list without modifying it."),
  }),
  execute({ todos }, ctx) {
    const directory = requestChatMemory(ctx);
    if (todos) savePlan(directory, todos);
    const items = todos ?? readPlan(directory);
    const counts = { pending: 0, in_progress: 0, completed: 0, cancelled: 0, total: items.length };
    for (const item of items) counts[item.status] += 1;
    return { counts, todos: items };
  },
});
