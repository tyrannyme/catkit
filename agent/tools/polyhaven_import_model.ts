import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { writablePack } from "../lib/pack-access.ts";
import { importPolyHavenModel } from "../lib/polyhaven-model.ts";
import { tripoRevisionOutput } from "../lib/tripo-model.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Import a Poly Haven (CC0) model into a pack as a new selected revision of a model. It downloads the glTF with its .bin and textures at the chosen texture resolution (once; the cache is shared), has Blender convert it to one GLB with the textures embedded, and records the asset's id, URL, authors and licence on the revision. Poly Haven models are realistic photo-scanned props with PBR textures and often thousands of triangles: use one when the brief is realistic or the user names one, not for palette low-poly, PS1, voxel or painted packs. Returns the exported size, the automatic checks and a render. Fix scale, pivot, orientation, triangle count or restyle with blender_refine_model code; the revision's Poly Haven provenance carries over to refinements. Say the model comes from Poly Haven when you show it.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    modelId: z
      .string()
      .uuid()
      .nullish()
      .describe(
        "The pack model that receives it as a new selected revision. Null creates a new model named `name`. Never fabricate an ID.",
      ),
    name: z
      .string()
      .min(1)
      .max(120)
      .nullish()
      .describe("Name for the new model when modelId is null; defaults to Poly Haven's name."),
    id: z.string().describe("The model id from polyhaven_search type models, such as Barrel_01."),
    resolution: z
      .enum(["1k", "2k", "4k"])
      .default("1k")
      .describe(
        "Texture resolution, embedded in the GLB. Keep 1k unless the model fills the screen.",
      ),
    userPrompt: z.string().min(1).describe("The user's request, verbatim."),
    preview: z
      .boolean()
      .nullish()
      .describe("Run the Blender checks and render after saving (default true)."),
  }),
  async execute(input, ctx) {
    writablePack(input.packId);
    return importPolyHavenModel({
      ...input,
      preview: input.preview ?? true,
      signal: ctx.abortSignal,
    });
  },
  toModelOutput: tripoRevisionOutput,
});
