import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { deletePackNote } from "../../src/main/store.ts";
import { requestPack } from "../lib/pack-notes.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description: "Delete a pack note that is wrong, outdated or no longer useful.",
  inputSchema: z.object({ id: z.string().uuid() }),
  execute: ({ id }, ctx) => {
    deletePackNote(requestPack(ctx), id);
    return { removed: id };
  },
});
