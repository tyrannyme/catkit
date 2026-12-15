import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, savePalette } from "../../src/main/store.ts";
import { projectPaletteSchema } from "../../src/shared/project-palette.ts";
import { readablePack, writablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Read the project's reusable named color/gradient palettes, or save one. Palette edits guide future modeling; existing GLBs keep their embedded textures. Use the palette ID when creating or refining a Blender model. Set palette to null to list current resources.",
  inputSchema: z.object({ packId: z.string().uuid(), palette: projectPaletteSchema.nullish() }),
  execute({ packId, palette }) {
    if (palette) writablePack(packId);
    else readablePack(packId);
    const pack = palette ? savePalette(packId, palette) : getPack(packId);
    return { palettes: pack.palettes ?? [] };
  },
});
