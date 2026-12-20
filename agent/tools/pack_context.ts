import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import {
  getPack,
  readPackModules,
  readRevisionScripts,
  workCheckpointFor,
} from "../../src/main/store.ts";
import { colourStarts } from "../../src/main/colour-starts.ts";
import { readUserProfile } from "../../src/main/user-profile.ts";
import {
  moduleVersion,
  type Pack,
  type PackModel,
  type PlaygroundScene,
  type SceneObject,
} from "../../src/shared/pack.ts";
import { listShots, packWorld } from "../../src/shared/scene-shots.ts";
import { effectiveTriangleBudget } from "../../src/shared/triangle-budget.ts";
import { modelDetails } from "../lib/model-details.ts";
import { moduleImporters, moduleIndex } from "../lib/pack-modules.ts";
import { currentThreadId, mentionedPack, readablePack } from "../lib/pack-access.ts";

const sharedCheckpointNote =
  "Saved for the whole pack before each conversation kept its own. Continue it if it is this conversation's work; save_work_checkpoint gives this conversation its own.";

const mentionedPackNote =
  "The user mentioned this pack for reference. Read it and copy what you need into this thread's pack with import_from_pack; never change it.";

export const packContextInputSchema = z.object({
  packId: z.string().uuid(),
  modelId: z
    .string()
    .uuid()
    .nullish()
    .describe("Model ID for full model details; null when unused."),
  sceneId: z
    .string()
    .uuid()
    .nullish()
    .describe(
      "Scene ID for full scene details; null when unused. Never put a model or thread ID here.",
    ),
  query: z
    .string()
    .min(1)
    .max(80)
    .nullish()
    .describe("Optional name filter for the index; null when unused."),
  includeFullStyle: z
    .boolean()
    .nullish()
    .describe("True to read complete style notes; false or null for the compact summary."),
  module: z
    .string()
    .max(48)
    .nullish()
    .describe(
      "Pack module name to read its whole source, e.g. before editing it; null when unused.",
    ),
});

const modelLimit = 80;
const sceneLimit = 80;
const referenceLimit = 50;
const moduleLimit = 40;
/** Past this many objects, scene details summarise them; playground_context reads them. */
const smallScene = 80;
/** The most models and groups a big scene's summary lists. */
const summaryLimit = 100;

/**
 * A large pack's index shows this conversation's unfinished models (in progress
 * or planned) first, then other unfinished ones, then the most recently revised,
 * so the cut drops the oldest finished work, not the newest. A model with no
 * revision yet is the newest of its group, the later in the list the newer.
 */
export function orderModels(models: PackModel[], threadId: string | null): PackModel[] {
  const rank = (model: PackModel) =>
    model.status !== "in-progress" && model.status !== "planned"
      ? 2
      : threadId && model.revisions.some((revision) => revision.threadId === threadId)
        ? 0
        : 1;
  const revised = (model: PackModel) => model.revisions.at(-1)?.createdAt;
  return models
    .map((model, index) => ({ model, index }))
    .sort((a, b) => {
      const [x, y] = [revised(a.model), revised(b.model)];
      return (
        rank(a.model) - rank(b.model) ||
        (x === undefined && y === undefined
          ? b.index - a.index
          : x === undefined
            ? -1
            : y === undefined
              ? 1
              : y.localeCompare(x) || a.index - b.index)
      );
    })
    .map(({ model }) => model);
}

const omittedNote = `Lists are cut at ${modelLimit} models, ${sceneLimit} scenes, ${moduleLimit} modules and ${referenceLimit} references or documents; pass query to filter by name (a narrower one if you already did) for the rest. Models come unfinished (in progress or planned) first, then most recently revised; the other lists keep the newest.`;

/**
 * A scene's details. A big scene's every transform crowded the context (a 1,368-object
 * scene was 320K characters a read), so past smallScene its objects come as counts per
 * model and group, and playground_context gives the transforms of the ones the agent edits.
 */
function sceneDetails(pack: Pack, scene: PlaygroundScene) {
  const { shots, ...whole } = scene;
  const effectCount = whole.effects?.length ?? 0;
  if (effectCount > 20)
    Object.assign(whole, {
      effects: whole.effects!.slice(0, 20),
      effectCount,
      effectsOmitted: effectCount - 20,
    });
  if (scene.objects.length <= smallScene) return { ...whole, ...listShots(shots) };
  const { objects, groups, ...rest } = whole;
  const count = (key: (object: SceneObject) => string | undefined) => {
    const counts = new Map<string, number>();
    for (const object of objects) {
      const id = key(object);
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  };
  const names = new Map(pack.models.map((model) => [model.id, model.name.slice(0, 120)]));
  const perGroup = count((object) => object.groupId);
  const byModel = [...count((object) => object.modelId)]
    .map(([modelId, count]) => ({ modelId, name: names.get(modelId) ?? null, count }))
    .sort((a, b) => b.count - a.count);
  return {
    ...rest,
    ...listShots(shots),
    objectCount: objects.length,
    objectsByModel: byModel.slice(0, summaryLimit),
    ...(byModel.length > summaryLimit && { modelsOmitted: byModel.length - summaryLimit }),
    ...(groups?.length && {
      groups: groups
        .slice(0, summaryLimit)
        .map(({ id, name }) => ({ id, name, count: perGroup.get(id) ?? 0 })),
      ...(groups.length > summaryLimit && { groupsOmitted: groups.length - summaryLimit }),
    }),
    objectsNote: `A scene of more than ${smallScene} objects lists them by model and group here, the ${summaryLimit} most used models and first ${summaryLimit} groups. playground_context with objectQuery or objectIds gives their transforms.`,
  };
}

/** The newest `limit` of a list kept oldest first, and how many older ones were left out. */
function newest<T>(items: T[], limit: number): { shown: T[]; omitted: number } {
  return { shown: items.slice(-limit), omitted: Math.max(0, items.length - limit) };
}

export default defineTool({
  description:
    "Read a compact index of the pack, its shared style and saved checkpoint, and the user's profile (name, website, default license, about) for crediting their work. The pack's triangleBudget says what every model is held to unless it has its own (a model's own shows in the index; modelId details give its effectiveTriangleBudget and where it comes from). Pass modelId, sceneId or module for that item's details with only the pack's style summary, budget and palettes, not the index again. modelId gives full model details, including sourceScripts: the scripts that built its selected revision, oldest first, back to its latest complete script (base \"empty\" rebuilds the model; base \"parent\" ran on the parent's scene). The selected revision's own entry, last, is shown whole; read it before editing the model, since blender_refine_model edits must quote it exactly. The index lists documents, Markdown and PDF references that read_document reads. It lists pack modules, shared code that model scripts import, with how many models import each and the outdated ones to rerun; pass module for a module's version, whole source and every model importing it. Models show their brief only while unfinished; modelId details give the rest. sceneId gives scene details; past 80 objects they are counted by model and group, and playground_context gives transforms. Set unused IDs to null, never a placeholder UUID. Long lists are cut: models show this conversation's unfinished ones (in progress or planned) first, then other unfinished ones, then the most recently revised; scenes, references and documents show the newest. modelsOmitted, scenesOmitted, modulesOmitted, referencesOmitted and documentsOmitted count what is missing; pass query to filter by name for the rest. list_models lists models' id, name, folder and status, 500 at a time. Model details list the selected revision and the newest 5, with revisionCount. Chat transcripts and other threads are never included; use image tools to see referenced pixels. packId is this thread's pack, or a pack the user mentioned (mentionedPacks in <catkit-context>), which is read-only.",
  inputSchema: packContextInputSchema,
  execute({ packId, modelId, sceneId, query, includeFullStyle, module }) {
    readablePack(packId);
    const pack = getPack(packId);
    const model = modelId ? pack.models.find((item) => item.id === modelId) : undefined;
    const scene = sceneId ? pack.scenes.find((item) => item.id === sceneId) : undefined;
    if (modelId && !model)
      throw new Error(
        "Model ID not found in this pack. Set modelId to null when unused; scene details use sceneId.",
      );
    if (sceneId && !scene)
      throw new Error(
        "Scene ID not found in this pack. Set sceneId to null when unused; do not pass a model or thread ID as sceneId.",
      );
    const source = module ? readPackModules(packId)[module] : undefined;
    if (module && !source)
      throw new Error(
        `Pack module ${module} not found. Modules: ${(pack.modules ?? []).map((item) => item.name).join(", ") || "none"}.`,
      );
    const match = (name: string) => !query || name.toLowerCase().includes(query.toLowerCase());
    const userProfile = readUserProfile();
    const world = packWorld(pack);
    // Another pack's checkpoint is its own unfinished work, not this thread's.
    const mentioned = mentionedPack(packId);
    // A model another conversation is revising names it, so this one leaves it alone.
    const threadId = currentThreadId();
    const elsewhere = (savedBy: string | undefined) => {
      const thread =
        savedBy && savedBy !== threadId && !mentioned
          ? pack.threads?.find((item) => item.id === savedBy && !item.archivedAt)
          : undefined;
      return thread ? { lastRevisedIn: thread.title.slice(0, 120) } : {};
    };
    const references = newest(
      pack.references.filter(({ name }) => match(name)),
      referenceLimit,
    );
    const documents = pack.documents?.length
      ? newest(
          pack.documents.filter(({ name }) => match(name)),
          referenceLimit,
        )
      : undefined;
    const matching = orderModels(
      pack.models.filter(({ name }) => match(name)),
      threadId,
    );
    const models = {
      shown: matching.slice(0, modelLimit),
      omitted: Math.max(0, matching.length - modelLimit),
    };
    const scenes = newest(
      pack.scenes.filter(({ name }) => match(name)),
      sceneLimit,
    );
    const modules = newest(
      (pack.modules ?? []).filter(({ name }) => match(name)),
      moduleLimit,
    );
    const omitted =
      references.omitted +
        (documents?.omitted ?? 0) +
        models.omitted +
        scenes.omitted +
        modules.omitted >
      0;
    const header = {
      id: pack.id,
      name: pack.name.slice(0, 120),
      ...(mentioned && { readOnly: mentionedPackNote }),
      styleNotes: includeFullStyle ? pack.styleNotes : pack.styleNotes.slice(0, 1200),
      styleNotesTruncated: !includeFullStyle && pack.styleNotes.length > 1200,
      // Only a pack nobody has given a look yet.
      ...(!pack.styleNotes &&
        !pack.palettes?.length &&
        !pack.references.length &&
        !pack.models.length && { colourStarts: colourStarts(pack.id) }),
      triangleBudget: effectiveTriangleBudget(pack, undefined),
      ...(pack.noTextures && { noTextures: true }),
      palettes: (pack.palettes ?? []).map(({ id, name }) => ({ id, name: name.slice(0, 120) })),
    };
    const details = {
      ...(model
        ? {
            model: {
              ...modelDetails(pack, model),
              sourceScripts: readRevisionScripts(pack.id, model.id),
            },
          }
        : {}),
      ...(scene ? { scene: sceneDetails(pack, scene) } : {}),
      ...(module && source
        ? {
            module: {
              name: module,
              version: moduleVersion(source.path),
              code: source.code,
              importedBy: moduleImporters(pack, module),
            },
          }
        : {}),
    };
    // Details come alone: the index was read once, and resending it with every model,
    // scene or module read filled a big pack's context within a few calls. So do the
    // checkpoint (up to 35K characters), other conversations and the user's profile.
    if (model || scene || source) return { ...header, ...details };
    return {
      ...header,
      ...(!mentioned && checkpoints(pack)),
      ...(Object.keys(userProfile).length ? { userProfile } : {}),
      referenceCount: pack.references.length,
      references: references.shown.map(({ id, name, note, path }) => ({
        id,
        name: name.slice(0, 120),
        note: note.slice(0, 120),
        path,
      })),
      ...(references.omitted && { referencesOmitted: references.omitted }),
      ...(documents && {
        documentCount: pack.documents!.length,
        documents: documents.shown.map(({ id, name, note, kind, pageCount }) => ({
          id,
          name: name.slice(0, 120),
          note: note.slice(0, 200),
          kind,
          pageCount,
        })),
        ...(documents.omitted && { documentsOmitted: documents.omitted }),
      }),
      modelCount: pack.models.length,
      // Briefs only for unfinished work: a finished model's brief is in its details,
      // and 80 of them made the index, reread on every later call, 30K characters.
      models: models.shown.map(
        ({ id, name, brief, status, folder, role, revisions, triangleBudget }) => ({
          id,
          name: name.slice(0, 120),
          status,
          ...(folder && { folder }),
          ...(role === "scene-support" && { role }),
          ...(status !== "ready" && { brief: brief.slice(0, 120) }),
          ...(status === "in-progress" && elsewhere(revisions.at(-1)?.threadId)),
          // Only a model's own limit; the rest follow triangleBudget above.
          ...(triangleBudget ? { triangleBudget } : {}),
        }),
      ),
      ...(models.omitted && { modelsOmitted: models.omitted }),
      sceneCount: pack.scenes.length,
      scenes: scenes.shown.map(({ id, name, objects }) => ({
        id,
        name: name.slice(0, 120),
        objectCount: objects.length,
      })),
      ...(world && {
        world: { sceneId: world.scene.id, shot: world.shot.name.slice(0, 120), at: world.at },
      }),
      ...(scenes.omitted && { scenesOmitted: scenes.omitted }),
      ...(omitted && { omittedNote: omittedNote }),
      ...(pack.effectSets?.length && {
        effectSetCount: pack.effectSets.length,
        effectSets: pack.effectSets
          .filter((s) => match(s.name))
          .slice(0, 20)
          .map((s) => ({ name: s.name, count: s.effects.length })),
      }),
      ...(modules.shown.length ? { modules: moduleIndex(pack, modules.shown) } : {}),
      ...(modules.omitted && { modulesOmitted: modules.omitted }),
      captureCount: pack.captures.length,
      recentCaptures: pack.captures.slice(-12),
    };
  },
});

/**
 * This conversation's checkpoint, and what the pack's other conversations are
 * working on: they may run at the same time, so a turn knows which models are
 * someone else's work.
 */
function checkpoints(pack: Pack) {
  const threadId = currentThreadId();
  const others = (pack.threads ?? [])
    .filter((thread) => thread.id !== threadId && !thread.archivedAt && thread.workCheckpoint)
    .sort((a, b) => b.workCheckpoint!.updatedAt.localeCompare(a.workCheckpoint!.updatedAt))
    .slice(0, 6)
    .map((thread) => ({
      title: thread.title.slice(0, 120),
      objective: thread.workCheckpoint!.objective.slice(0, 300),
      updatedAt: thread.workCheckpoint!.updatedAt,
    }));
  const saved = workCheckpointFor(pack, threadId);
  return {
    workCheckpoint: saved?.checkpoint,
    ...(saved?.shared && { workCheckpointNote: sharedCheckpointNote }),
    ...(others.length && { otherConversations: others }),
  };
}
