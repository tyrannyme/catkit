import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { updatePack } from "../../src/main/store.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Save the shared style direction in a CatKit pack. Write concrete visual guidance that can apply to every model. Set noTextures when the brief rules out textures, so checks allow one material per flat colour.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    styleNotes: z.string().min(1),
    noTextures: z.boolean().optional(),
  }),
  execute({ packId, styleNotes, noTextures }) {
    writablePack(packId);
    const pack = updatePack(packId, {
      styleNotes,
      ...(noTextures !== undefined && { noTextures }),
    });
    return { styleNotes: pack.styleNotes, ...(pack.noTextures && { noTextures: true }) };
  },
});
