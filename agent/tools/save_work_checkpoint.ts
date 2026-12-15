import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { saveWorkCheckpoint } from "../../src/main/store.ts";
import { workCheckpointSchema } from "../../src/shared/work-checkpoint.ts";
import { currentThreadId, writablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Replace this conversation's durable work checkpoint at a meaningful milestone or before a pause. Other conversations in the pack keep their own. Preserve the user's objective, verified progress with asset/scene IDs, concrete next steps, and unresolved visual or technical issues. This survives a new chat session; it is working memory, not proof that an asset passed review. Keep it concise and current.",
  inputSchema: workCheckpointSchema.extend({ packId: z.string().uuid() }),
  execute({ packId, ...checkpoint }) {
    writablePack(packId);
    return saveWorkCheckpoint(packId, checkpoint, currentThreadId());
  },
});
