import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { polyHavenThumbnail, searchPolyHaven, type PolyHavenResult } from "../lib/polyhaven.ts";

type Preview = { id: string; base64: string; mediaType: string };

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Search Poly Haven (polyhaven.com, CC0) for photo-scanned PBR textures, HDRI skies or 3D models. Returns names, categories, tags, authors, the real-world size of one texture repeat in metres (models: triangle count and x, y, z extent in metres), and a preview image per result (the first `previews`). Use it for realistic surfaces (ground, bricks, planks, rock, metal, fabric) and realistic skies, and ready-made realistic props (furniture, crates, barrels, plants, rocks); not for palette low-poly, PS1, voxel or painted styles unless asked. Then call polyhaven_download with an id, and use the texture in Blender code with catkit_polyhaven_material, or bring a model into a pack with polyhaven_import_model. Results come from Poly Haven: say so when you show them to the user.",
  inputSchema: z.object({
    type: z.enum(["textures", "hdris", "models"]),
    query: z
      .string()
      .default("")
      .describe(
        'Keywords such as "mossy cobblestone" or "overcast sky". Empty lists the most downloaded.',
      ),
    category: z
      .string()
      .optional()
      .describe(
        'Keeps assets whose category contains it, such as "wood", "rock", "floor" or "outdoor".',
      ),
    limit: z.number().int().min(1).max(20).default(8),
    previews: z
      .number()
      .int()
      .min(0)
      .max(8)
      .default(6)
      .describe("How many results get a preview image. Look at them before choosing."),
  }),
  async execute({ type, query, category, limit, previews }, ctx) {
    const { total, results } = await searchPolyHaven({
      type,
      query,
      ...(category ? { category } : {}),
      limit,
      signal: ctx.abortSignal,
    });
    const shown: Preview[] = [];
    for (const result of results.slice(0, previews)) {
      const thumbnail = await polyHavenThumbnail(result, ctx.abortSignal).catch(() => null);
      if (thumbnail) shown.push({ id: result.id, ...thumbnail });
    }
    return { total, results: results as PolyHavenResult[], previews: shown };
  },
  toModelOutput({ previews, ...rest }) {
    return toolOutput.content([
      toolOutputPart.text(
        JSON.stringify({
          ...rest,
          previewOrder: previews.map((preview) => preview.id),
          next: "Pick one and call polyhaven_download (or polyhaven_import_model for a model). Previews follow in previewOrder.",
        }),
      ),
      ...previews.map((preview) =>
        toolOutputPart.file(preview.base64, { mediaType: preview.mediaType as "image/png" }),
      ),
    ]);
  },
});
