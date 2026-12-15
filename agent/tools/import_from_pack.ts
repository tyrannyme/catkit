import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { copyFromPack, getPack } from "../../src/main/store.ts";
import { packModuleName } from "../../src/shared/pack.ts";
import { currentThreadId, readablePack, writablePack } from "../lib/pack-access.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Copy pack modules, palettes or models from a pack the user mentioned (mentionedPacks in <catkit-context>) into this thread's pack, the only pack you may change. A module keeps its code and version, so this pack's scripts import it by the same name, e.g. `import chess_pieces`. A model brings its selected version (GLB, script and Blender source), brief, tags, status and references, plus the palette and pack modules that version was built with, unless this pack has its own of that name. Each copy records where it came from. Read the source with pack_context first and copy only what the request needs; the source pack never changes.",
  inputSchema: z.object({
    packId: z.string().uuid().describe("This thread's pack, which receives the copies."),
    fromPackId: z.string().uuid().describe("The mentioned pack to copy from."),
    modules: z
      .array(z.string().regex(packModuleName))
      .max(24)
      .nullish()
      .describe("Names of pack modules to copy; null for none."),
    paletteIds: z
      .array(z.string().uuid())
      .max(16)
      .nullish()
      .describe("Palette IDs to copy; null for none."),
    modelIds: z
      .array(z.string().uuid())
      .max(48)
      .nullish()
      .describe("Model IDs to copy; null for none."),
  }),
  execute({ packId, fromPackId, modules, paletteIds, modelIds }) {
    writablePack(packId);
    readablePack(fromPackId);
    if (!modules?.length && !paletteIds?.length && !modelIds?.length)
      throw new Error("Name at least one module, palette or model to copy.");
    const copied = copyFromPack(packId, fromPackId, {
      ...(modules && { modules }),
      ...(paletteIds && { paletteIds }),
      ...(modelIds && { modelIds }),
      threadId: currentThreadId(),
    });
    return {
      from: { packId: fromPackId, name: getPack(fromPackId).name },
      ...copied,
      ...(copied.models.length && {
        next: "The copies belong to this pack now: change them with blender_refine_model, which runs their scripts on this pack's modules.",
      }),
    };
  },
});
