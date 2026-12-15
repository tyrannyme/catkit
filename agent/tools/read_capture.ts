import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, readAsset } from "../../src/main/store.ts";
import { readablePack } from "../lib/pack-access.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "View a previously saved playground capture, a user's annotated view or an image the user pasted in chat as vision input. Use a capture path from pack_context or capture_playground, an annotated view's `annotation.image` or a path from `pastedImages`; this reads the saved image without changing the live scene.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    path: z
      .string()
      .min(1)
      .describe("Exact relative path of a capture, annotated view or pasted image in this pack."),
  }),
  execute({ packId, path }) {
    readablePack(packId);
    const pack = getPack(packId);
    if (![...pack.captures, ...(pack.annotations ?? []), ...(pack.chatImages ?? [])].includes(path))
      throw new Error("Capture not found in this pack.");
    const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s.exec(readAsset(packId, path));
    if (!match) throw new Error("Capture is not a PNG, JPEG or WebP image.");
    return { packId, path, mediaType: match[1]!, base64: match[2]! };
  },
  toModelOutput({ base64, mediaType, ...capture }) {
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify(capture)),
      toolOutputPart.file(base64, { mediaType }),
    ]);
  },
});
