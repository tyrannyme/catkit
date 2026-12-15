import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { addRevision, getPack, readPackModules } from "../../src/main/store.ts";
import { blenderReferences } from "../lib/blender-references.ts";
import { previewSavedBlenderRevision, blenderRevisionOutput } from "../lib/blender-preview.ts";
import { buildPalette } from "../lib/build-palette.ts";
import { requireWorld } from "../lib/world-picture.ts";
import { runBlenderJob } from "../lib/blender-job.ts";
import { BlenderTimeoutError } from "../lib/blender.ts";
import { importedModules, moduleVersions } from "../lib/pack-modules.ts";
import { currentThreadId, writablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Create the first GLB for a planned model with no revisions using Blender Python; never call it for a model that already has revisions, even to restart it: use blender_refine_model (code with rebuild: true replaces the whole script). Runs in an empty temporary scene with meter units; build with bpy in catkit_scene. For a snap mount use catkit_spot('lamp', at=(0,0,2)), exported as socket_lamp. Save a new in-progress revision and return evaluated geometry, materials, UVs, and dimensions for review. Leave other scenes and existing bpy.data alone. Returns a compact geometry summary and exported-GLB preview by default; a pack with a world also returns the model in it, at the game's size. The script is saved whole: change the model afterwards with blender_refine_model edits to it rather than resending it. For a set, kit or family of variants, put the shared construction in a pack module (pack_module) and keep each model's script a few lines that import it.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    modelId: z.string().uuid(),
    note: z.string().min(1),
    paletteId: z
      .string()
      .uuid()
      .nullish()
      .describe(
        "Saved project palette to expose as catkit_palette; the pack's only one if left out. Helpers catkit_make_palette() and catkit_assign_palette() create an embedded atlas and gradient UVs; load stylized-low-poly for usage.",
      ),
    userPrompt: z.string().min(1).describe("The user's request, verbatim."),
    referenceIds: z
      .array(z.string().uuid())
      .max(4)
      .default([])
      .describe(
        "Pack/model reference images to expose as catkit_references[id] file paths for textures.",
      ),
    preview: z
      .boolean()
      .default(true)
      .describe(
        "Return a perspective image of the saved exported GLB for review. Disable only when deliberately deferring visual review.",
      ),
    world: z
      .boolean()
      .nullish()
      .describe(
        "Also draw it in the pack's world, if the pack has one. Follows preview unless set.",
      ),
    code: z
      .string()
      .min(1)
      .max(20_000)
      .describe(
        "Blender Python uses Z-UP: location=(X,Y,Z), dimensions=(width,depth,height). Build upright along +Z, with ground contact at Z=0 for standing props. GLB export automatically converts to the playground's Y-up; do not pre-rotate or author Y-up geometry. Work only inside catkit_scene. Helpers catkit_soften(obj, radius), catkit_detail_uvs(obj), catkit_detail_material(name, color, kind) and catkit_apply_modifiers(obj) round edges and add tiling surface detail for polished assets; load polished-stylized for usage. catkit_polyhaven_material(asset_id, tile) puts a texture downloaded with polyhaven_download (CC0 photo-scanned PBR) on a mesh that has catkit_detail_uvs; load polyhaven. catkit_sweep(name, points, width) builds tapered tubes and ribbons for limbs, tails and straps; catkit_hair(name, center, radius, length) builds layered stylized hair; catkit_paint_surface(obj) paints a model by place on it - decals from one side, lines, boxes, colours, cavities, edges, noise - in colour, roughness, metallic and relief, on its own texture (imported, Tripo) or a new one, padding seams, and the preview adds close-ups of what it painted; load surface-painting for faces, emblems, dirt, wear, moss, recolours and gloss. catkit_paint_image(name, shapes) paints flat artwork into an image; load polished-character for characters. catkit_cutout_material(name, image) with catkit_card_tuft, catkit_card_canopy and catkit_card_strip build grass, plants, leafy crowns, vines, ivy and hair from cutout cards painted with catkit_paint_image(..., background=None); load foliage. catkit_voxels(size) is a voxel grid (box, ellipsoid, cylinder, text layers, voxelize(obj)) that build() turns into one merged mesh, and catkit_read_vox(path) reads MagicaVoxel files; load voxel-art for voxel models. catkit_pixel_canvas(size) paints small dithered pixel textures, with catkit_psx_material, catkit_psx_uvs, catkit_psx_fit_uvs and catkit_psx_shade for point-sampled PS1-style surfaces; load ps1-style for PS1 or PSX looks. catkit_views(image, sides, height) measures a model sheet, catkit_loft(name, rings) builds low-poly parts from fitted rings, and catkit_atlas_uvs, catkit_project_views and catkit_fit_check paint an atlas from the sheet and compare silhouettes; load painted-low-poly for #256fes-style models. catkit_add_bone_chain(rig, parent_bone, points, mesh) adds bones for a tail, ears or hair to an imported rig and weights the mesh to them, and catkit_mesh_part(mesh, seed) picks such a part as a connected piece; load imported-rig-animation.",
      ),
  }),
  async execute(
    { packId, modelId, note, code, userPrompt, referenceIds, preview, world, paletteId },
    ctx,
  ) {
    writablePack(packId);
    if (world) requireWorld(packId);
    const pack = getPack(packId);
    const palette = buildPalette(pack, paletteId);
    const model = pack.models.find((item) => item.id === modelId);
    if (!model) throw new Error("Model not found. Create a planned model with plan_model first.");
    if (model.revisions.length) {
      throw new Error(
        "This model already has revisions. Use blender_refine_model: edits to change its script, or code with rebuild: true to replace it.",
      );
    }
    const modules = readPackModules(packId);
    const started = performance.now();
    const result = await runBlenderJob({
      code,
      userPrompt,
      subject: `${model.name} build`,
      ...(palette ? { palette } : {}),
      modules: Object.fromEntries(Object.entries(modules).map(([name, { code }]) => [name, code])),
      references: blenderReferences(packId, referenceIds),
      abortSignal: ctx.abortSignal,
    }).catch((cause: unknown) => {
      // A slow script isn't a broken one: its own message says what to do.
      if (cause instanceof BlenderTimeoutError) throw cause;
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new Error(
        `Creation failed; no revision was saved. Correct the reported issue, then retry blender_create_model for this planned model. ${detail}`,
        { cause },
      );
    });
    if (!result.model) throw new Error("Blender did not return a GLB.");
    const blender = Math.round(performance.now() - started);
    const used = importedModules(modules, result.report.modules);
    const updated = addRevision(packId, modelId, result.model, "blender", note, {
      script: code,
      scriptBase: "empty",
      modules: used,
      ...(palette ? { paletteId: palette.id } : {}),
      referenceIds,
      ...(result.sourceBlend ? { blend: result.sourceBlend } : {}),
      ...(result.vox ? { vox: result.vox } : {}),
      ...(result.report.polyhaven ? { polyhaven: result.report.polyhaven } : {}),
      threadId: currentThreadId(),
      expectedSelectedRevisionId: null,
    });
    const saved = updated.models.find((item) => item.id === modelId)!;
    const inspection = await previewSavedBlenderRevision({
      packId,
      modelId,
      model: result.model,
      report: result.report,
      userPrompt,
      enabled: preview,
      world: world ?? preview,
      paintViews: result.paintViews,
      abortSignal: ctx.abortSignal,
    });
    return {
      modelId,
      revisionId: saved.selectedRevisionId,
      note,
      status: saved.status,
      revisionCount: saved.revisions.length,
      ...(moduleVersions(used) && { modules: moduleVersions(used) }),
      ...inspection,
      ...(result.fitCheck ? { fitCheckBase64: result.fitCheck.toString("base64") } : {}),
      timingMs: { blender, ...inspection.timingMs },
    };
  },
  toModelOutput: blenderRevisionOutput,
});
