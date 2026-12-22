import readEffects from "../../../agent/tools/read_effects.ts";
import previewEffects from "../../../agent/tools/preview_effects.ts";
import saveEffects from "../../../agent/tools/save_effects.ts";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import addSampleModel from "../../../agent/tools/add_sample_model.ts";
import arrangePlayground from "../../../agent/tools/arrange_playground.ts";
import blenderCreateModel from "../../../agent/tools/blender_create_model.ts";
import blenderInspectModel from "../../../agent/tools/blender_inspect_model.ts";
import blenderQueryModel from "../../../agent/tools/blender_query_model.ts";
import blenderRefineModel from "../../../agent/tools/blender_refine_model.ts";
import capturePlayground from "../../../agent/tools/capture_playground.ts";
import editModel from "../../../agent/tools/edit_model.ts";
import editModels from "../../../agent/tools/edit_models.ts";
import generate3dModel from "../../../agent/tools/generate_3d_model.ts";
import generateReferenceImage from "../../../agent/tools/generate_reference_image.ts";
import groundPlayground from "../../../agent/tools/ground_playground.ts";
import importFromPack from "../../../agent/tools/import_from_pack.ts";
import inspectGameCamera from "../../../agent/tools/inspect_game_camera.ts";
import listModels from "../../../agent/tools/list_models.ts";
import managePlaygroundScene from "../../../agent/tools/manage_playground_scene.ts";
import modelComplexity from "../../../agent/tools/model_complexity.ts";
import packContext from "../../../agent/tools/pack_context.ts";
import packModule from "../../../agent/tools/pack_module.ts";
import planModel from "../../../agent/tools/plan_model.ts";
import planModels from "../../../agent/tools/plan_models.ts";
import playModelClips from "../../../agent/tools/play_model_clips.ts";
import playgroundContext from "../../../agent/tools/playground_context.ts";
import polyhavenDownload from "../../../agent/tools/polyhaven_download.ts";
import polyhavenImportModel from "../../../agent/tools/polyhaven_import_model.ts";
import polyhavenSearch from "../../../agent/tools/polyhaven_search.ts";
import process3dModel from "../../../agent/tools/process_3d_model.ts";
import projectPalette from "../../../agent/tools/project_palette.ts";
import readAssetStudy from "../../../agent/tools/read_asset_study.ts";
import readCapture from "../../../agent/tools/read_capture.ts";
import readDocument from "../../../agent/tools/read_document.ts";
import readReferenceImage from "../../../agent/tools/read_reference_image.ts";
import saveAsReference from "../../../agent/tools/save_as_reference.ts";
import saveWorkCheckpoint from "../../../agent/tools/save_work_checkpoint.ts";
import searchReferenceLibrary from "../../../agent/tools/search_reference_library.ts";
import setPlaygroundCamera from "../../../agent/tools/set_playground_camera.ts";
import { getPack, readModelBytes, updateModelReviews } from "../../main/store.ts";
import { writeWhole } from "../../main/whole-file.ts";
import { imageSize } from "../../../agent/lib/image-limits.ts";
import { inspectGlbTextures } from "../../shared/glb-textures.ts";
import { releaseSlug } from "../../shared/project-exports.ts";
import { acceptanceSchema, cleanAcceptance } from "../../shared/model-review.ts";
import { CatkitError } from "../../shared/errors.ts";
import {
  agentTool,
  operation,
  refuseExisting,
  shortLength,
  type Operation,
  type Run,
} from "../operation.ts";

/** The agent's tools that mean nothing outside the studio's chat, or that outside agents get differently. */
export const studioOnly: Record<string, string> = {
  ask_question: "The calling agent asks its own user.",
  chat_date: "Reads a studio conversation.",
  chat_zoom: "Reads a studio conversation.",
  prepare_release: "Wrapped in release.ts, with the call that fixes each blocker.",
  remove_pack_note: "Takes its pack from the conversation; packs.ts has one that takes a pack.",
  review: "Wrapped in review.ts, which can leave the verdict to the calling agent.",
  save_pack_note: "Takes its pack from the conversation; packs.ts has one that takes a pack.",
  save_style: "update_pack sets the style.",
  todo: "The calling agent keeps its own list.",
  web_search: "The calling agent searches with its own tools.",
};

const adds = { destructiveHint: false };
const addsFromWeb = { destructiveHint: false, openWorldHint: true };

const modelIn = (input: Record<string, unknown>) =>
  getPack(input.packId as string).models.find((item) => item.id === input.modelId);

/** A build's result without what its numbers repeat or what is as it should be. */
function built(data: Record<string, unknown>) {
  const {
    geometry,
    exported,
    validation,
    verification: _verification,
    ...rest
  } = data as {
    geometry: Record<string, unknown>;
    exported: Record<string, unknown>;
    validation: { status: string; guidance: string };
    verification: string;
  };
  const { coordinateSystem: _coordinates, warnings, warningCount, bounds, ...measured } = geometry;
  const rounded = Object.entries(bounds as Record<string, number[]>).map(([key, values]) => [
    key,
    values.map(shortLength),
  ]);
  const { guidance: _guidance, ...validated } = validation;
  return {
    ...rest,
    geometry: {
      ...measured,
      bounds: Object.fromEntries(rounded),
      fileBytes: exported.fileBytes,
      ...(warningCount ? { warnings } : {}),
    },
    ...(validation.status !== "ok" && { validation: validated }),
  };
}

/** The studio's agent declares acceptance model by model; here a whole pack is planned at once. */
const plannedModels = planModels.inputSchema as z.ZodObject<{
  packId: z.ZodString;
  models: z.ZodArray<z.ZodObject<{ name: z.ZodString }>>;
}>;

interface ListedModel {
  id: string;
  name: string;
  folder?: string;
  status: string;
}

/** A long list as names by folder and status: hundreds of IDs cost more than they tell. */
function listed(data: Record<string, unknown>) {
  const { models, ...rest } = data as { models: ListedModel[] };
  if (models.length <= 100) return data;
  const folders = Map.groupBy(models, ({ folder }) => folder ?? "");
  return {
    ...rest,
    folders: [...folders].map(([folder, inside]) => ({
      folder,
      ...Object.fromEntries(
        [...Map.groupBy(inside, ({ status }) => status)].map(([status, items]) => [
          status,
          items.map(({ name }) => name),
        ]),
      ),
    })),
    note: "Names work wherever an ID does. Filter to 100 models or fewer for their IDs.",
  };
}

type Box = { min: number[]; max: number[] } | null;
const near = (value: number) => +value.toFixed(4);
const nearBox = (box: Box | undefined) => box && { min: box.min.map(near), max: box.max.map(near) };

const nearCamera = (camera: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(camera).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.map(near) : typeof value === "number" ? near(value) : value,
    ]),
  );

/** A picture's view, without the pack the caller named and what a person has selected. */
function viewShown(data: Record<string, unknown>) {
  const { packId: _pack, selectedObjectId: _one, selectedObjectIds: _all, ...view } = data;
  return {
    ...view,
    // A shot's result has its own camera in it, and a film's neither.
    ...("bounds" in view && {
      camera: nearCamera(view.camera as Record<string, unknown>),
      bounds: nearBox(view.bounds as Box),
    }),
  };
}

/** A scene without what only the studio's agent works with, and the rest where it is asked for. */
export function sceneShown(data: Record<string, unknown>, { include }: Record<string, unknown>) {
  const wanted = include as string[];
  const { scene, models, objects, objectsByModel, camera, bounds, modelColors, hdris } = data as {
    scene: Record<string, unknown>;
    models: { id: string; name: string }[];
    objects?: ({ modelId: string; bounds: Box } & Record<string, unknown>)[];
    objectsByModel?: ({ bounds: Box } & Record<string, unknown>)[];
    camera: Record<string, unknown>;
    bounds: Box;
    modelColors: Record<string, { name: string; color: string }[]>;
    hdris: unknown[];
  };
  const names = new Map(models.map(({ id, name }) => [id, name]));
  const {
    id: _id,
    name,
    groups,
    camera: _c,
    cameraTarget: _t,
    cameraProjection: _p,
    ...more
  } = scene;
  const { cameraFov: _f, cameraViewHeight: _v, ...settings } = more;
  const kept = Object.entries(data).filter(([key]) =>
    /^(objectCount|objectsOmitted|modelsOmitted|groupsOmitted|picture)$/.test(key),
  );
  const fit = data.fit as { count: number } | undefined;
  return {
    sceneId: data.sceneId,
    name,
    camera: nearCamera(camera),
    bounds: nearBox(bounds),
    ...Object.fromEntries(kept),
    ...(fit?.count && { fit }),
    ...(objectsByModel && {
      objectsByModel: objectsByModel.map((item) => ({ ...item, bounds: nearBox(item.bounds) })),
    }),
    ...(objects && {
      objects: objects.map(({ modelId, ...item }) => ({
        ...item,
        model: names.get(modelId),
        bounds: nearBox(item.bounds),
      })),
    }),
    ...(data.groups || groups ? { groups: data.groups ?? groups } : {}),
    ...(wanted.includes("scene") && { scene: settings }),
    ...(wanted.includes("modelColors") && {
      modelColors: Object.fromEntries(
        Object.entries(modelColors).map(([id, slots]) => [
          names.get(id),
          Object.fromEntries(slots.map(({ name, color }) => [name, color])),
        ]),
      ),
    }),
    ...(wanted.includes("hdris") && { hdris }),
  };
}

/** Lets a tool that returns one picture, or a film, also write it where the caller says. */
function savesPicture(
  tool: Operation,
  name: (input: Record<string, unknown>) => string,
  where = "Also write the picture here: a folder, or a file ending in .png.",
) {
  return {
    ...tool,
    input: (tool.input as z.ZodObject).extend({
      to: z.string().min(1).optional().describe(where),
      overwrite: z.boolean().default(false).describe("Replace the file if it is there."),
    }),
    async run({ to, overwrite, ...input }: Record<string, unknown>, run: Run) {
      if (typeof to !== "string") return tool.run(input as never, run);
      const ending = `.${typeof input.format === "string" ? input.format : "png"}`;
      const file = to.toLowerCase().endsWith(ending)
        ? run.path(to)
        : path.join(run.path(to), releaseSlug(name(input)) + ending);
      refuseExisting(file, overwrite as boolean);
      const output = await tool.run(input as never, run);
      const { film } = output.data as { film?: { file: string } };
      const image = film ? { path: film.file } : output.images?.[0];
      if (!image) return output;
      const bytes = "bytes" in image ? image.bytes : await fs.promises.readFile(image.path);
      writeWhole(file, bytes, { overwrite: overwrite as boolean });
      return { ...output, data: { ...(output.data as Record<string, unknown>), file } };
    },
  } satisfies Operation;
}

const sceneName = ({ packId, sceneId }: Record<string, unknown>) => {
  const { scenes } = getPack(packId as string);
  return (scenes.find(({ id }) => id === sceneId) ?? scenes[0])?.name ?? "scene";
};

const captureScene = savesPicture(
  agentTool(capturePlayground, {
    name: "capture_playground",
    summary: "Render a scene to a picture, or film a shot, saved in the pack and to a file",
    description:
      "Render a scene from its camera, with traced light, and save the PNG in the pack. shot looks through a saved shot; format webm or gif films it. to also writes the file there.",
    kind: "render",
    listed: true,
    cli: { path: "scene capture", positional: ["sceneId"] },
    shape: viewShown,
  }),
  (input) => [sceneName(input), input.shot].filter(Boolean).join(" "),
  "Also write it here: a folder, or a file with the format's ending.",
);

const blenderCode =
  "Blender Python, or @file with the path of a script. Z up, metres, standing on Z=0, front facing -Y. Add objects to catkit_scene only. The guide's `blender` page lists the catkit_* helpers.";
const acceptance = { size: { width: 0.6, depth: 0.6, height: 0.5 }, requiredParts: ["Lid"] };
const edits = [{ oldText: "radius=0.3", newText: "radius=0.35" }];
const provenance = { author: "Ada", license: "CC0-1.0", sourceUrl: "https://example.com" };
/** Objects in a scene have IDs alone, which its listing gives. */
const objectId = "5c1f3f0e-8f1b-4b7e-9d55-0b6f6a1f2c11";
const otherObjectId = "a3b1c9d2-47e0-4f3a-8c26-91d7e5f0b842";
const palette = "The palette for catkit_make_palette(), by name; the pack's only one if left out.";
const references = "Reference images to expose as catkit_references[id] paths.";

const buildModel = agentTool(blenderCreateModel, {
  name: "blender_create_model",
  summary: "Build a planned model's first version with Blender Python",
  description:
    "Build a planned model's first version from Blender Python in an empty scene. Saves the script, GLB and Blender file, and returns geometry, automatic checks and a preview. If it fails nothing is saved: correct the code and call again. To change a model that has a version, use blender_refine_model.",
  kind: "blender",
  listed: true,
  cli: { path: "model build", positional: ["modelId"] },
  shape: built,
  fields: {
    code: blenderCode,
    note: "What this version is, in a line.",
    paletteId: palette,
    referenceIds: references,
    preview: "False skips the picture; the checks still run.",
    world: "False skips the second picture, in the pack's world.",
  },
});

const refineModel = agentTool(blenderRefineModel, {
  name: "blender_refine_model",
  summary: "Change a model with edits to its script or new Blender Python",
  description:
    "Save a new version of a model. Send one of: edits, exact replacements in the selected version's script ([] reruns it on changed modules), or code, which runs on its saved scene, or from an empty one with rebuild: true. Fails with `conflict` if someone else changed the model since.",
  kind: "blender",
  listed: true,
  cli: { path: "model refine", positional: ["modelId"] },
  examples: { edits },
  shape: built,
  fields: {
    edits: "Applied in order to the script shown last in pack_context's sourceScripts.",
    code: blenderCode,
    note: "What changed, in a line.",
    rebuild: "Run code from an empty scene as the model's whole new script.",
    paletteId: palette,
    referenceIds: references,
    preview: "False skips the picture; the checks still run.",
    world: "False skips the second picture, in the pack's world.",
    expectedSelectedRevisionId: "The version you based this on; the one selected now if left out.",
  },
  // Waiting in line must not make a change to a newer version than its author saw.
  prepare: (input) => ({
    ...input,
    expectedSelectedRevisionId:
      input.expectedSelectedRevisionId ?? modelIn(input)?.selectedRevisionId,
  }),
});

/** The agent's tools, each with its place in the command line and a description for outside agents. */
export const toolOperations: Operation[] = [
  agentTool(saveEffects, {
    name: "save_effects",
    summary: "Save particle effect tables",
    examples: {
      kinds: {
        dot: { shape: "glow", colors: ["FFFFFF", "888888"], radius: [60, 0], life: [12, 24] },
      },
      effects: { flash: { emit: [{ kind: "dot" }] } },
      remove: { effects: ["flash"] },
    },
    kind: "write",
    cli: { path: "effects save", positional: ["set"] },
  }),
  agentTool(previewEffects, {
    name: "preview_effects",
    summary: "Preview particle effect tables",
    kind: "render",
    cli: { path: "effects preview", positional: ["set"] },
  }),
  agentTool(readEffects, {
    name: "read_effects",
    summary: "Read particle effect tables",
    kind: "read",
    cli: { path: "effects read", positional: ["set"] },
  }),
  agentTool(packContext, {
    name: "pack_context",
    summary: "Read a pack's index, or one model, scene or module in full",
    description:
      "Read a pack: style, models, modules, palettes, references and scenes, in short. Pass modelId, sceneId or module for that item alone and in full: a model's details include the scripts that built it, which edits must quote exactly.",
    kind: "read",
    listed: true,
    cli: { path: "pack show", positional: ["packId"] },
    fields: {
      modelId: "One model in full, with its scripts.",
      sceneId: "One scene in full.",
      query: "Part of a name, to filter the index.",
      includeFullStyle: "The style notes whole instead of their first 1,200 characters.",
      module: "One module in full, with its code and the models using it.",
    },
  }),
  agentTool(listModels, {
    name: "list_models",
    summary: "List a pack's models with ID, folder and status",
    description:
      "List models with ID, folder and status, filtered by folder, status or part of the name. Past 100, only names by folder. pack_context has their details.",
    kind: "read",
    listed: true,
    cli: { path: "model list" },
    fields: { query: "Part of the name." },
    shape: listed,
  }),
  operation({
    name: "plan_models",
    summary: "Add planned models with briefs, up to 100 at a time",
    description:
      "Add up to 100 planned models, each with a brief a reviewer can later hold it to. Builds nothing. All or none are added.",
    kind: "write",
    listed: true,
    annotations: adds,
    cli: { path: "model plan" },
    targets: () => [],
    fields: {
      folder: "Such as Props/Market.",
      triangleBudget: "Only if it differs from the pack's.",
      acceptance: "What every build is checked against. Sizes are in metres on Blender's axes.",
      mustTouch: "Pairs of parts.",
      separateParts: "Parts meant to float.",
      voxelSize: "Voxel models: metres per voxel.",
      edges: "Ground tiles: sides of one name must match.",
      grid: "Kit pieces, ground tiles: the cell size on each axis that must tile.",
      skeleton: "For a character rigged with catkit_add_humanoid.",
      pivot: "Only when the origin isn't the bottom centre: the point of the bounds it sits on.",
    },
    examples: {
      models: [
        {
          name: "Crate",
          brief: "A wooden crate, 0.6 m wide, with iron bands",
          acceptance,
        },
      ],
    },
    input: plannedModels.extend({
      models: z
        .array(
          plannedModels.shape.models.element.extend({ acceptance: acceptanceSchema.nullish() }),
        )
        .min(1)
        .max(100),
    }),
    async run({ packId, models }) {
      const added = (await planModels.execute({ packId, models }, {} as never)) as {
        planned: { id: string; name: string }[];
      };
      for (const [index, { acceptance }] of models.entries())
        if (acceptance)
          updateModelReviews(packId, added.planned[index]!.id, {
            acceptance: cleanAcceptance(acceptance),
          });
      return { data: added };
    },
  }),
  agentTool(planModel, {
    name: "plan_model",
    summary: "Add one planned model with acceptance criteria",
    kind: "write",
    annotations: adds,
    cli: { path: "model plan-one", positional: ["name"] },
    examples: { acceptance },
  }),
  buildModel,
  {
    ...refineModel,
    run(input: Record<string, unknown>, run) {
      // A complete script needs no earlier scene. Use the first build's guard even if
      // another job has finished a version while this one waited.
      const first =
        input.rebuild &&
        input.code &&
        input.edits == null &&
        input.expectedSelectedRevisionId == null;
      return (first ? buildModel : refineModel).run(input as never, run);
    },
  },
  savesPicture(
    agentTool(blenderInspectModel, {
      name: "blender_inspect_model",
      summary: "Render a model from one view, or as a review or close-up sheet",
      description:
        "Render a model's selected GLB. review is a sheet of five views; contacts are close-ups where parts meet; wireframe shows where the triangles go; portrait is a character's head; world is the pack's world.",
      kind: "blender",
      listed: true,
      cli: { path: "model inspect", positional: ["modelId"] },
    }),
    (input) => `${modelIn(input)?.name ?? "model"}-${input.view}`,
  ),
  savesPicture(
    agentTool(inspectGameCamera, {
      name: "inspect_game_camera",
      summary: "Inspect models at game resolution and several camera distances",
      kind: "render",
      cli: { path: "model game-camera", positional: ["modelIds"] },
    }),
    () => "game-camera",
  ),
  agentTool(blenderQueryModel, {
    name: "blender_query_model",
    summary: "Run Python on a model's scene and read what it prints, saving nothing",
    kind: "blender",
    // It runs whatever Python it is given.
    annotations: { openWorldHint: true },
    cli: { path: "model query", positional: ["modelId"] },
  }),
  agentTool(modelComplexity, {
    name: "model_complexity",
    summary: "Count a model's triangles, materials and textures, against its last version",
    kind: "read",
    cli: { path: "model complexity", positional: ["modelId"] },
  }),
  operation({
    name: "read_textures",
    summary: "Look at a model's textures by themselves, and save them",
    description:
      "Look at the textures inside a model's GLB, flat, as an engine loads them: colour, normal, roughness and metal. Gives each one's use, size in pixels and bytes.",
    kind: "read",
    // It writes files only where the caller says, and replaces none.
    annotations: { readOnlyHint: false, destructiveHint: false },
    cli: { path: "model textures", positional: ["modelId"] },
    input: z.object({
      packId: z.string().uuid(),
      modelId: z.string().uuid(),
      texture: z
        .string()
        .optional()
        .describe("One of them, by its name. All, up to 8, without it."),
      to: z.string().min(1).optional().describe("Also write them here, a folder."),
    }),
    async run({ packId, modelId, texture, to }, run) {
      const { textures, unsupportedImages } = inspectGlbTextures(readModelBytes(packId, modelId));
      const asked = textures.filter(({ name }) => !texture || name === texture);
      if (texture && !asked.length)
        throw new CatkitError(
          "not_found",
          `The model has no texture ${JSON.stringify(texture)}.`,
          `It has ${textures.map(({ name }) => name).join(", ") || "none"}.`,
        );
      const shown = asked.slice(0, 8);
      const files = shown.map(({ name, mimeType }, index) => {
        const ending = mimeType.slice("image/".length).replace("jpeg", "jpg");
        // Two textures of a model can share a name.
        const twice = shown.findIndex((item) => item.name === name) < index;
        return (
          to && path.join(run.path(to), `${releaseSlug(name)}${twice ? `-${index}` : ""}.${ending}`)
        );
      });
      for (const file of files) if (file) refuseExisting(file, false);
      for (const [index, file] of files.entries()) {
        if (!file) continue;
        writeWhole(file, shown[index]!.bytes, { overwrite: false });
      }
      return {
        data: {
          textures: shown.map(({ name, usages, bytes }, index) => {
            const { width, height } = imageSize(bytes) ?? {};
            return {
              name,
              uses: usages,
              width,
              height,
              fileBytes: bytes.length,
              ...(files[index] && { file: files[index] }),
            };
          }),
          ...(asked.length > shown.length && {
            more: asked.slice(shown.length).map(({ name }) => name),
          }),
          ...(unsupportedImages && { unsupportedImages }),
        },
        images: shown.map(({ bytes, mimeType }) => ({ bytes, mimeType })),
      };
    },
  }),
  agentTool(editModel, {
    name: "edit_model",
    summary: "Change a model's name, brief, selected version or acceptance criteria",
    description:
      "Edit a model: name, brief, folder, tags, role, triangle budget, acceptance criteria, provenance, status or selected version. Fields left out stay. A model becomes ready through review, not here.",
    kind: "write",
    cli: { path: "model edit", positional: ["modelId"] },
    examples: { acceptance, provenance },
    fields: { status: "planned or in-progress. Use review to make a model ready." },
    shape: (data, input) => ({
      modelId: data.id,
      name: data.name,
      status: data.status,
      selectedRevisionId: data.selectedRevisionId,
      versions: data.revisionCount,
      // What was changed, as it is now.
      ...Object.fromEntries(
        Object.keys(input).flatMap((key) => (key in data ? [[key, data[key]]] : [])),
      ),
      ...("blockoutReview" in data && { blockoutReview: data.blockoutReview }),
    }),
    prepare(input) {
      if (input.status !== "ready" && !input.blockoutReview) return input;
      throw new CatkitError(
        "bad_input",
        "A model becomes ready through a review.",
        "Call review { models }, with mode: blockout for a blockout.",
      );
    },
  }),
  agentTool(editModels, {
    name: "edit_models",
    summary: "Set folders, tags, role, budget or collision on many models at once",
    kind: "write",
    cli: { path: "model edit-many" },
    examples: {
      edits: [{ modelIds: ["Crate", "Barrel"], folder: "Props/Market", addTags: ["wood"] }],
    },
    targets: (input) =>
      (input.edits as { modelIds: string[] }[]).flatMap(({ modelIds }) =>
        modelIds.map((id) => ({ kind: "model" as const, id })),
      ),
  }),
  agentTool(importFromPack, {
    name: "import_from_pack",
    summary: "Copy modules, palettes or models from another pack",
    description:
      "Copy modules, palettes or models from another pack into this one. A model brings its selected version, script, references, and the palette and modules it was built with, unless this pack has its own of that name. The other pack never changes.",
    kind: "write",
    annotations: adds,
    cli: { path: "pack copy", positional: ["fromPackId"] },
    fields: { packId: "The pack that receives the copies." },
    targets: () => [],
  }),
  agentTool(addSampleModel, {
    name: "add_sample_model",
    summary: "Add a free CC0 sample model to try things with",
    kind: "write",
    annotations: adds,
    cli: { path: "model sample", positional: ["file"] },
  }),
  agentTool(packModule, {
    name: "pack_module",
    summary: "Save, edit or remove Python that several models' scripts import",
    description:
      "Save shared Blender Python that model scripts import by name: write what a set has in common once, as functions with parameters. Send one of code, edits or remove. Changing a module rebuilds nothing; the result lists the models to rebuild with build_models { module }.",
    kind: "write",
    listed: true,
    cli: { path: "module save", positional: ["name"] },
    examples: { edits },
    fields: {
      name: "As imported: chess_pieces for `import chess_pieces`.",
      code: "The module's whole source, starting with a one-line docstring, or @file with its path.",
      edits: "Exact replacements in its current source, in order.",
      expectedVersion: "The version you read; fails if someone changed it since.",
      remove: "Remove the module. Versions built with it keep their copy.",
    },
    targets: (input) => [{ kind: "module", id: input.name as string }],
    // The studio's agent reruns each model; here one call rebuilds them all.
    shape: ({ next, ...saved }, { name }) => ({
      ...saved,
      ...(typeof next === "string" && {
        next: next.replace(
          /Rerun each outdated model with .*? and review its preview\./,
          `build_models { module: "${String(name)}" } rebuilds the outdated ones in one call.`,
        ),
      }),
    }),
  }),
  agentTool(projectPalette, {
    name: "project_palette",
    summary: "Read the pack's palettes, or save one",
    description:
      "Save a palette of named colours that models share, or read the pack's palettes when none is given. One of a name the pack has replaces that palette. Builds use the pack's only palette; with more, name one in paletteId. Models built before keep the colours they have.",
    kind: "write",
    cli: { path: "palette save" },
    examples: {
      palette: {
        name: "Market",
        colors: [
          { name: "Wood", color: "#909090", shadow: "#606060", highlight: "#c0c0c0" },
          { name: "Iron", color: "#505050" },
        ],
      },
    },
    prepare(input) {
      const palette = input.palette as { id?: string; name?: unknown } | null | undefined;
      if (!palette || palette.id) return input;
      const named = getPack(input.packId as string).palettes?.find(
        ({ name }) => name.toLowerCase() === String(palette.name).trim().toLowerCase(),
      );
      return named ? { ...input, palette: { ...palette, id: named.id } } : input;
    },
  }),
  agentTool(managePlaygroundScene, {
    name: "manage_playground_scene",
    summary: "Create, duplicate or rename a scene",
    kind: "write",
    annotations: adds,
    description:
      "Create an empty scene, or duplicate or rename one. A pack starts with one. Place models in it with arrange_playground.",
    cli: { path: "scene manage", positional: ["action", "name"] },
  }),
  agentTool(arrangePlayground, {
    name: "arrange_playground",
    summary: "Place, move, group and light models in a scene, with terrain and water",
    description:
      'Batch scene edits. Metres, Y up, +Z front, radians. Place origins or named kit parts. arrays repeats parts or maps tiles. clear removes objects first. colors uses playground_context { include: ["modelColors"] } slots, null resets one. View with capture_playground.',
    kind: "write",
    listed: true,
    listedFields: ["packId", "sceneId", "clear", "additions", "updates", "removals", "lighting"],
    cli: { path: "scene arrange", positional: ["sceneId"] },
    fields: {
      legend:
        "map: each symbol's ground tile. In rows a digit after it is quarter turns, a dot an empty cell.",
    },
    examples: {
      additions: [{ modelId: "Crate", position: [1.5, 0, 0], rotation: [0, 0.4, 0] }],
      updates: [{ objectId, position: [2, 0, 1], colors: { Wood: "#909090" } }],
      duplicates: [{ objectId, position: [3, 0, 0] }],
      arrays: [
        { shape: "row", modelId: "Fence", count: 6, spacing: 2, position: [0, 0, -4] },
        {
          shape: "map",
          position: [0, 0, 0],
          legend: { g: "Grass", b: "Bank" },
          rows: ["b b1 .", "g g g"],
        },
      ],
      align: [{ objectIds: [objectId, otherObjectId], axis: "y", to: "min" }],
      distribute: [{ objectIds: [objectId, otherObjectId], axis: "x", gap: 0.5 }],
      groups: [{ name: "Stall", objectIds: [objectId, otherObjectId] }],
      environment: { skyTopColor: "#a0a0a0", sunElevation: 35, sunIntensity: 2 },
      hdriFile: { path: "sunset.hdr" },
      terrain: {
        shape: "disc",
        width: 20,
        depth: 20,
        thickness: 0.5,
        center: [0, 0],
        topColor: "#909090",
        sideColor: "#606060",
      },
      water: {
        shape: "rectangle",
        width: 30,
        depth: 12,
        center: [0, 10],
        level: -0.2,
        color: "#808080",
        opacity: 0.8,
      },
      postprocessing: { enabled: true, bloomStrength: 0.2 },
      lights: [
        {
          type: "point",
          name: "Lantern",
          position: [0, 2, 0],
          color: "#ffffff",
          intensity: 12,
          distance: 6,
          decay: 2,
          castShadow: false,
        },
      ],
      effects: [{ set: "mist", effect: "steam", position: [0, 1, 0] }],
      particles: [
        {
          name: "Fireflies",
          preset: "fireflies",
          center: [0, 1.5, 0],
          bounds: [8, 3, 8],
          count: 80,
          color: "#ffffff",
          size: 0.1,
          speed: 0.8,
        },
      ],
    },
    targets: (input) => [{ kind: "scene", id: input.sceneId as string }],
  }),
  agentTool(playgroundContext, {
    name: "playground_context",
    summary: "See a scene, with its objects, bounds and camera",
    description:
      "See a scene as a picture, with its camera, bounds and each object's transform and bounds. Coordinates are Y up, rotations in radians. Of more than 80 objects it counts them by model and group: objectQuery or objectIds list some of them, up to 150.",
    kind: "render",
    annotations: { readOnlyHint: true },
    cli: { path: "scene show", positional: ["sceneId"] },
    extra: {
      include: z
        .array(z.enum(["scene", "modelColors", "hdris"]))
        .default([])
        .describe(
          "Also the light, sky, terrain and effects (scene), the colour slots of each model listed (modelColors), or the pack's HDRI maps (hdris).",
        ),
    },
    shape: sceneShown,
  }),
  agentTool(groundPlayground, {
    name: "ground_playground",
    summary: "Stand a scene's objects on the ground below them",
    kind: "render",
    annotations: { destructiveHint: true },
    cli: { path: "scene ground", positional: ["sceneId"] },
    shape: viewShown,
  }),
  agentTool(setPlaygroundCamera, {
    name: "set_playground_camera",
    summary: "Frame a scene with its camera, or save a named shot of it",
    description:
      "Place a scene's camera, saved with it: frameAll or frameObjectIds puts objects in view, with view for a side; or give position and target, Y up, in metres. fov is vertical degrees. shot saves a named view instead, and its film what moves in it. Returns a quick picture, or eight frames.",
    kind: "render",
    listed: true,
    annotations: { destructiveHint: true },
    listedFields: [
      "packId",
      "sceneId",
      "position",
      "target",
      "projection",
      "fov",
      "viewHeight",
      "frameObjectIds",
      "frameAll",
      "view",
      "focusObjectId",
    ],
    examples: { shot: { name: "Game", width: 640, height: 360, worldAt: [2, 0, 1] } },
    cli: { path: "scene camera", positional: ["sceneId"] },
    shape: viewShown,
  }),
  captureScene,
  savesPicture(
    agentTool(playModelClips, {
      name: "play_model_clips",
      summary: "Play a model's animation clips as rows of frames, with measurements",
      kind: "render",
      cli: { path: "model play", positional: ["modelId"] },
    }),
    (input) => `${modelIn(input)?.name ?? "model"}-clips`,
  ),
  savesPicture(
    agentTool(readCapture, {
      name: "read_capture",
      summary: "Look at a saved capture",
      kind: "read",
      annotations: { readOnlyHint: false, destructiveHint: false },
      cli: { path: "capture show", positional: ["path"] },
    }),
    () => "capture",
  ),
  agentTool(saveAsReference, {
    name: "save_as_reference",
    summary: "Keep a capture as a reference image",
    kind: "write",
    annotations: adds,
    cli: { path: "reference keep", positional: ["path", "name"] },
  }),
  agentTool(readReferenceImage, {
    name: "read_reference_image",
    summary: "Look at a reference image",
    kind: "read",
    cli: { path: "reference show", positional: ["referenceId"] },
  }),
  agentTool(readDocument, {
    name: "read_document",
    summary: "Read or search a Markdown or PDF document saved in the pack",
    kind: "read",
    cli: { path: "reference read", positional: ["documentId"] },
  }),
  agentTool(readAssetStudy, {
    name: "read_asset_study",
    summary: "Read a worked low-poly example with measurements and pictures",
    kind: "read",
    cli: { path: "study show", positional: ["topic"] },
  }),
  agentTool(searchReferenceLibrary, {
    name: "search_reference_library",
    summary: "Search the optional library of CC0 models to learn from",
    kind: "read",
    cli: { path: "study search", positional: ["query"] },
  }),
  agentTool(saveWorkCheckpoint, {
    name: "save_work_checkpoint",
    summary: "Save where the work stands, for whoever continues it",
    kind: "write",
    cli: { path: "pack checkpoint" },
  }),
  agentTool(polyhavenSearch, {
    name: "polyhaven_search",
    summary: "Search Poly Haven's free CC0 textures, models and HDRIs",
    kind: "read",
    annotations: { openWorldHint: true },
    cli: { path: "polyhaven search", positional: ["query"] },
  }),
  agentTool(polyhavenDownload, {
    name: "polyhaven_download",
    summary: "Download a Poly Haven texture for scripts to use",
    kind: "write",
    annotations: { ...addsFromWeb, idempotentHint: true },
    cli: { path: "polyhaven download", positional: ["id"] },
  }),
  agentTool(polyhavenImportModel, {
    name: "polyhaven_import_model",
    summary: "Import a Poly Haven model into the pack",
    kind: "blender",
    annotations: addsFromWeb,
    cli: { path: "polyhaven import", positional: ["id"] },
  }),
  agentTool(generateReferenceImage, {
    name: "generate_reference_image",
    summary: "Draw a concept image with a paid model, once the person approves",
    description:
      "Draw one concept image through OpenRouter and save it as a reference. It costs the person money, so each call waits for their approval unless their settings allow it; use it only when they ask for it. Takes up to four images as guides: referenceIds, capturePaths or modelImages, in that order. Say in the prompt which one gives style and which shape.",
    kind: "paid",
    cli: { path: "reference generate", positional: ["name"] },
    examples: { modelImages: [{ modelId: "Crate", view: "front" }] },
  }),
  agentTool(generate3dModel, {
    name: "generate_3d_model",
    summary: "Generate a model with Tripo, paid, once the person approves",
    kind: "paid",
    cli: { path: "model generate", positional: ["modelId"] },
    examples: {
      views: [
        { view: "front", referenceId: "Sketch front" },
        { view: "left", referenceId: "Sketch side" },
      ],
    },
  }),
  agentTool(process3dModel, {
    name: "process_3d_model",
    summary: "Retexture, reduce, rebuild or rig a model with Tripo, paid, once approved",
    kind: "paid",
    cli: { path: "model process", positional: ["modelId", "operation"] },
  }),
];
