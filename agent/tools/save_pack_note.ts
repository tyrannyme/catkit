import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { savePackNote } from "../../src/main/store.ts";
import { packNoteInputSchema } from "../../src/shared/pack-notes.ts";
import { requestPack } from "../lib/pack-notes.ts";

export default defineTool({
  description:
    "Save a note for future work on this pack: research findings with their source URLs, technical guidance that worked, or decisions to keep. Pass the ID of an existing note to replace it rather than adding a duplicate; null adds a note. Keep each note specific and current; omit secrets and step-by-step task progress, which belongs in the work checkpoint.",
  inputSchema: packNoteInputSchema.extend({
    id: z.string().uuid().nullish().describe("Existing note ID to replace; null to add."),
  }),
  execute: ({ id, ...note }, ctx) => savePackNote(requestPack(ctx), note, id),
});
