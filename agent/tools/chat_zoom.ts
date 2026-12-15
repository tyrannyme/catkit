import { toolOutput, toolOutputPart } from "eve/tools";
import { defineChatTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { requestChatMemory } from "../lib/chat-memory.ts";
import { withChatMemory } from "../lib/chat-memory-store.ts";
import { zoomLines } from "../lib/chat-memory-summary.ts";

export default defineChatTool({
  description:
    "Open a chat memory line id+n into its two children. With n=1, retrieve the original message and its images; long messages have numbered pages. Zoom to the original before relying on a summarized detail. Reads only this thread.",
  inputSchema: z.object({
    id: z.number().int().nonnegative(),
    n: z.number().int().positive(),
    page: z.number().int().nonnegative().default(0),
  }),
  execute({ id, n, page }, ctx) {
    return withChatMemory(requestChatMemory(ctx), (store) => store.zoom(id, n, page));
  },
  toModelOutput(result) {
    if ("lines" in result) return toolOutput.text(zoomLines(result.lines));
    const { images, ...message } = result;
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify(message)),
      ...images.map((image) => toolOutputPart.file(image.base64, { mediaType: image.mediaType })),
    ]);
  },
});
