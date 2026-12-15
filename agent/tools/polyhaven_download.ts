import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import {
  downloadPolyHavenHdri,
  downloadPolyHavenModel,
  downloadPolyHavenTexture,
  POLYHAVEN_LICENSE,
} from "../lib/polyhaven.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Download a Poly Haven (CC0) texture, HDRI or model into CatKit's local cache. It is fetched once; asking again returns the cached files. A texture gets colour, an OpenGL normal map and an AO/roughness/metal map at the chosen resolution, ready for catkit_polyhaven_material(id) in Blender code (blender_create_model / blender_refine_model); the Blender job reads the cache, so download first. An HDRI returns the path of its equirectangular .hdr file (.exr when only that exists). A model downloads its glTF with the .bin and textures into the cache and returns the .gltf path; to use it, call polyhaven_import_model, which downloads and imports in one step. Default 1k; use 2k for a hero surface seen up close and never more than 4k, since the maps are embedded in the GLB. Models that use a Poly Haven texture record its id, URL, authors and licence on their revision.",
  inputSchema: z.object({
    type: z.enum(["textures", "hdris", "models"]),
    id: z.string().describe("The asset id from polyhaven_search, such as wood_planks."),
    resolution: z
      .enum(["1k", "2k", "4k"])
      .default("1k")
      .describe('"1k", "2k" or "4k". Keep 1k unless the surface fills the screen.'),
  }),
  async execute({ type, id, resolution }, ctx) {
    if (type === "hdris") {
      const hdri = await downloadPolyHavenHdri(id, resolution, ctx.abortSignal);
      return {
        ...hdri,
        license: POLYHAVEN_LICENSE,
        source: `Poly Haven (${hdri.url}), CC0. Name Poly Haven as the source when showing it.`,
      };
    }
    if (type === "models") {
      const model = await downloadPolyHavenModel(id, resolution, ctx.abortSignal);
      return {
        ...model,
        next: `Call polyhaven_import_model with id "${id}" and resolution "${resolution}" to add it to a pack.`,
        source: `Poly Haven (${model.url}), CC0. Name Poly Haven as the source when showing it.`,
      };
    }
    const texture = await downloadPolyHavenTexture(id, resolution, ctx.abortSignal);
    return {
      ...texture,
      next: `In Blender code: catkit_detail_uvs(obj); obj.data.materials.append(catkit_polyhaven_material("${id}", resolution="${resolution}")). One repeat covers ${texture.sizeMeters ? `${texture.sizeMeters[0]} m` : "an unknown size, so pass tile="}; pass tile= (metres per repeat) to scale it.`,
      source: `Poly Haven (${texture.url}), CC0. Name Poly Haven as the source when showing it.`,
    };
  },
});
