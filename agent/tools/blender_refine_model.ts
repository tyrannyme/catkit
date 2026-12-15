import { defineTool } from "../lib/define-tool.ts";
import { mergePolyHavenUses } from "../../src/shared/polyhaven.ts";
import { z } from "zod";
import {
  addRevision,
  readModelBytes,
  readRevisionBlendBytes,
  readRevisionScript,
  readRevisionVoxBytes,
  readPackModules,
  getPack,
} from "../../src/main/store.ts";
import {
  selectedRevision,
  type ModelRevision,
  type PackModel,
  type ScriptBase,
} from "../../src/shared/pack.ts";
import { CatkitError } from "../../src/shared/errors.ts";
import { blenderReferences } from "../lib/blender-references.ts";
import { previewSavedBlenderRevision, blenderRevisionOutput } from "../lib/blender-preview.ts";
import { buildPalette } from "../lib/build-palette.ts";
import { requireWorld } from "../lib/world-picture.ts";
import { runBlenderJob } from "../lib/blender-job.ts";
import { BlenderTimeoutError } from "../lib/blender.ts";
import { importedModules, moduleVersions } from "../lib/pack-modules.ts";
import { applyScriptEdits, scriptEditSchema, type ScriptEdit } from "../lib/script-edits.ts";
import { currentThreadId, writablePack } from "../lib/pack-access.ts";

interface RefineJob {
  script: string;
  base: ScriptBase;
  /** The revision whose saved scene the script runs on; none for an empty scene. */
  scene?: ModelRevision;
  parent: ModelRevision;
}

/**
 * Patches the selected revision's script, or reruns it unchanged after the pack
 * modules it imported changed, where it first ran, so the result is reproducible.
 */
function editJob(
  packId: string,
  model: PackModel,
  selected: ModelRevision,
  edits: ScriptEdit[],
  modules: Record<string, { path: string }>,
): RefineJob {
  const base = selected.scriptBase;
  if (!base)
    throw new Error(
      "The selected revision has no editable script: it was imported or saved without a script. Send code to change its scene, or code with rebuild: true to replace it with a complete script that later edits can change.",
    );
  const imported = Object.entries(selected.modules ?? {});
  if (!edits.length && imported.every(([name, path]) => modules[name]?.path === path))
    throw new Error(
      imported.length
        ? `edits: [] reruns the script unchanged, but the pack modules it imported (${imported.map(([name]) => name).join(", ")}) have not changed since. Send edits or code.`
        : "edits: [] reruns the script unchanged, but it imports no pack modules, so nothing would change. Send edits or code.",
    );
  const saved = readRevisionScript(packId, model.id, selected.id);
  const script = edits.length ? applyScriptEdits(saved, edits) : saved;
  if (base === "empty") return { script, base, parent: selected };
  const parent = model.revisions.find((item) => item.id === selected.parentRevisionId);
  if (!parent)
    throw new Error(
      "The selected revision's script edited a parent revision that no longer exists, so it cannot be rerun. Send code instead.",
    );
  return { script, base, scene: parent, parent };
}

export default defineTool({
  description:
    "Change a model that already has revisions (never blender_create_model for it) in an isolated Blender scene and save a new in-progress revision with editable Blender source, an exported GLB and a preview; the selected revision stays available for branching. Send exactly one of edits or code. edits (the default) are exact replacements in the selected revision's saved script, the last sourceScripts entry in pack_context model details: send only the lines that change, including added parts; edits: [] reruns it unchanged to pick up changed pack modules. The patched script reruns where the original ran (an empty scene for base \"empty\", the parent's saved scene for base \"parent\") and is saved whole. code runs new Python on the selected revision's saved scene, whose catkit_scene holds its editable objects, modifiers, material nodes and images (GLB-only revisions are imported): use it for a new build stage on top of the saved scene or for a revision without an editable script. A saved scene with voxels (an imported .vox or catkit_voxels) also gets its MagicaVoxel file as the path catkit_source_vox. code with rebuild: true runs from an empty scene as the model's new complete script; use it only when most of the script changes. Scripts import pack modules (see pack_module) at their current versions; the revision records the versions used. paletteId and referenceIds default to the ones the selected revision was built with. Edit catkit_scene only, without manipulating other scenes or existing bpy.data. Returns a geometry summary, anything the code prints (geometry.printed), and a GLB preview by default; a pack with a world also returns the model in it, at the game's size. To read object names, dimensions or vertex data first, use pack_context model details or blender_query_model rather than saving a revision or raising an exception to print them.",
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
    edits: z
      .array(scriptEditSchema)
      .max(40)
      .nullish()
      .describe(
        "Replacements applied in order to the selected revision's saved script, each to the result of the ones before. [] reruns the script unchanged with the current versions of the pack modules it imports. Null when sending code.",
      ),
    code: z
      .string()
      .min(1)
      .max(20_000)
      .nullish()
      .describe(
        "Python run on the selected revision's saved scene, or from an empty scene with rebuild: true. Null when sending edits. Blender Python uses Z-UP: location=(X,Y,Z), dimensions=(width,depth,height). Build upright along +Z, with ground contact at Z=0 for standing props. GLB export automatically converts to the playground's Y-up; do not pre-rotate or author Y-up geometry. Work only inside catkit_scene. Helpers catkit_soften(obj, radius), catkit_detail_uvs(obj), catkit_detail_material(name, color, kind) and catkit_apply_modifiers(obj) round edges and add tiling surface detail for polished assets; load polished-stylized for usage. catkit_polyhaven_material(asset_id, tile) puts a texture downloaded with polyhaven_download (CC0 photo-scanned PBR) on a mesh that has catkit_detail_uvs; load polyhaven. catkit_sweep(name, points, width) builds tapered tubes and ribbons for limbs, tails and straps; catkit_hair(name, center, radius, length) builds layered stylized hair; catkit_paint_surface(obj) paints a model by place on it - decals from one side, lines, boxes, colours, cavities, edges, noise - in colour, roughness, metallic and relief, on its own texture (imported, Tripo) or a new one, padding seams, and the preview adds close-ups of what it painted; load surface-painting for faces, emblems, dirt, wear, moss, recolours and gloss. catkit_paint_image(name, shapes) paints flat artwork into an image; load polished-character for characters. catkit_cutout_material(name, image) with catkit_card_tuft, catkit_card_canopy and catkit_card_strip build grass, plants, leafy crowns, vines, ivy and hair from cutout cards painted with catkit_paint_image(..., background=None); load foliage. catkit_voxels(size) is a voxel grid (box, ellipsoid, cylinder, text layers, voxelize(obj)) that build() turns into one merged mesh, and catkit_read_vox(path) reads MagicaVoxel files; load voxel-art for voxel models. catkit_pixel_canvas(size) paints small dithered pixel textures, with catkit_psx_material, catkit_psx_uvs, catkit_psx_fit_uvs and catkit_psx_shade for point-sampled PS1-style surfaces; load ps1-style for PS1 or PSX looks. catkit_views(image, sides, height) measures a model sheet, catkit_loft(name, rings) builds low-poly parts from fitted rings, and catkit_atlas_uvs, catkit_project_views and catkit_fit_check paint an atlas from the sheet and compare silhouettes; load painted-low-poly for #256fes-style models. catkit_add_bone_chain(rig, parent_bone, points, mesh) adds bones for a tail, ears or hair to an imported rig and weights the mesh to them, and catkit_mesh_part(mesh, seed) picks such a part as a connected piece; load imported-rig-animation.",
      ),
    expectedSelectedRevisionId: z
      .string()
      .uuid()
      .nullish()
      .describe(
        "The revision you based this on. If another was selected since, the call fails instead of replacing it. Defaults to the one selected when the call arrives.",
      ),
    rebuild: z
      .boolean()
      .nullish()
      .describe(
        "With code: run it from an empty scene as the model's new complete script, like blender_create_model, so later edits apply to it.",
      ),
  }),
  async execute(
    {
      packId,
      modelId,
      note,
      code,
      edits,
      rebuild,
      userPrompt,
      referenceIds,
      preview,
      world,
      paletteId,
      expectedSelectedRevisionId,
    },
    ctx,
  ) {
    writablePack(packId);
    if (world) requireWorld(packId);
    const pack = getPack(packId);
    const model = pack.models.find((item) => item.id === modelId);
    const previous = model && selectedRevision(model);
    if (!model || !previous)
      throw new Error(
        "This model has no selected revision to refine. If its first creation failed, correct the reported issue and use blender_create_model for the same planned model. Otherwise select an existing revision first.",
      );
    const expected = expectedSelectedRevisionId ?? previous.id;
    if (previous.id !== expected)
      throw new CatkitError(
        "conflict",
        `${model.name} changed since: revision ${previous.id} is selected, not ${expected}. Nothing ran.`,
        "Read the model again with pack_context and repeat the change on its current revision.",
        { selectedRevisionId: previous.id, expected },
      );
    // Without new ones, a refine runs with the palette and references the revision was built with.
    const palette = buildPalette(pack, paletteId, previous.paletteId);
    const existing = new Set(
      [...pack.references, ...pack.models.flatMap((item) => item.references)].map(({ id }) => id),
    );
    const references = referenceIds.length
      ? referenceIds
      : (previous.referenceIds ?? []).filter((id) => existing.has(id));
    if ((code == null) === (edits == null))
      throw new Error(
        "Send exactly one of edits or code: edits change the selected revision's saved script, code runs new Python on its scene.",
      );
    if (rebuild && !code)
      throw new Error("rebuild applies to code; edits already rerun the script.");
    const modules = readPackModules(packId);
    const job: RefineJob = code
      ? rebuild
        ? { script: code, base: "empty", parent: previous }
        : { script: code, base: "parent", scene: previous, parent: previous }
      : editJob(packId, model, previous, edits!, modules);
    const sourceVox = job.scene && readRevisionVoxBytes(packId, modelId, job.scene.id);
    const started = performance.now();
    const result = await runBlenderJob({
      ...(job.scene &&
        (job.scene.blendPath
          ? { sourceBlend: readRevisionBlendBytes(packId, modelId, job.scene.id) }
          : { input: readModelBytes(packId, modelId, job.scene.id) })),
      ...(sourceVox && { sourceVox }),
      code: job.script,
      userPrompt,
      subject: `${model.name} refinement`,
      ...(palette ? { palette } : {}),
      modules: Object.fromEntries(Object.entries(modules).map(([name, { code }]) => [name, code])),
      references: blenderReferences(packId, references),
      abortSignal: ctx.abortSignal,
    }).catch((cause: unknown) => {
      // A slow script isn't a broken one: its own message says what to do.
      if (code || cause instanceof BlenderTimeoutError) throw cause;
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new Error(
        edits!.length
          ? `The edited script failed; no revision was saved, so the selected revision's script is unchanged. Send corrected edits against it, or fix the pack module that raised. ${detail}`
          : `The rerun with the changed pack modules failed; no revision was saved. Fix the module with pack_module edits, then rerun. ${detail}`,
        { cause },
      );
    });
    if (!result.model) throw new Error("Blender did not return a GLB.");
    const blender = Math.round(performance.now() - started);
    const used = importedModules(modules, result.report.modules);
    const updated = addRevision(packId, modelId, result.model, "blender", note, {
      script: job.script,
      scriptBase: job.base,
      parentRevisionId: job.parent.id,
      modules: used,
      ...(palette ? { paletteId: palette.id } : {}),
      referenceIds: references,
      ...(result.sourceBlend ? { blend: result.sourceBlend } : {}),
      ...(result.vox ? { vox: result.vox } : {}),
      polyhaven: mergePolyHavenUses(
        job.base === "parent" ? job.parent.polyhaven : undefined,
        result.report.polyhaven,
      ),
      threadId: currentThreadId(),
      expectedSelectedRevisionId: expected,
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
      parentRevisionId: job.parent.id,
      ...(code ? {} : { editedRevisionId: previous.id }),
      inputFormat: job.scene ? (job.scene.blendPath ? "blend" : "glb") : "empty",
      scriptBase: job.base,
      ...(moduleVersions(used) && { modules: moduleVersions(used) }),
      note,
      status: saved.status,
      revisionCount: saved.revisions.length,
      ...inspection,
      ...(result.fitCheck ? { fitCheckBase64: result.fitCheck.toString("base64") } : {}),
      timingMs: { blender, ...inspection.timingMs },
    };
  },
  toModelOutput: blenderRevisionOutput,
});
