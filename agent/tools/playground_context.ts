import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, sceneFit, modelSpots } from "../../src/main/store.ts";
import { callPlayground, quickLook, selection } from "../lib/playground.ts";
import { listShots } from "../../src/shared/scene-shots.ts";
import { writablePack } from "../lib/pack-access.ts";
import { colorSlots } from "./arrange_playground.ts";

const smallScene = 80;
const detailLimit = 150;
/** The most models and groups a big scene's summary lists. */
const summaryLimit = 100;

type Bounds = { min: [number, number, number]; max: [number, number, number] } | null | undefined;

/** The box around every box given; null when none are loaded. */
function union(boxes: Bounds[]): Bounds {
  const loaded = boxes.filter((box): box is NonNullable<Bounds> => !!box);
  if (!loaded.length) return null;
  const pick = (side: "min" | "max", axis: number) =>
    (side === "min" ? Math.min : Math.max)(...loaded.map((box) => box[side][axis]!));
  return {
    min: [pick("min", 0), pick("min", 1), pick("min", 2)],
    max: [pick("max", 0), pick("max", 1), pick("max", 2)],
  };
}

export default defineTool({
  description:
    "modelSpots lists mounts for arrange_playground spots arrays (onto takes modelId). fit lists joint gaps. SEE the current playground as an image, with actual loaded world bounds, object IDs, visibility, camera and viewport size. hdris lists the pack's HDRI environment maps, with the sun found in each, for arrange_playground environment.hdri. Hidden objects retain their individual bounds for editing but are excluded from scene bounds and pixels. modelColors lists the colour slots of each model in the scene, which arrange_playground colors can override per copy; an object's colors are its current overrides. Opens the requested pack's playground and waits for models and transforms to settle. This inspection is transient; use capture_playground to save a deliverable. Coordinates are Y-up; rotations are radians. Omitted sceneId uses the first scene. A scene of more than 80 objects lists its objects only as objectsByModel and groups (counts and bounds; the 100 most used models and first 100 groups, with modelsOmitted and groupsOmitted counting the rest); pass objectQuery (part of a model or group name) or objectIds for those objects' transforms, bounds and colours, up to 150 at a time.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    sceneId: z.string().uuid().optional(),
    objectQuery: z
      .string()
      .max(80)
      .nullish()
      .describe("Lists only objects whose model or group name contains this, any case."),
    objectIds: z.array(z.string().uuid()).max(detailLimit).nullish(),
  }),
  async execute({ packId, sceneId, objectQuery, objectIds }, ctx) {
    writablePack(packId);
    const pack = getPack(packId);
    const scene = sceneId ? pack.scenes.find((scene) => scene.id === sceneId) : pack.scenes[0];
    if (!scene) throw new Error("Playground scene not found in this pack.");
    const inspection = await callPlayground(packId, scene.id, { type: "inspect" }, ctx.abortSignal);
    const { objects: placed, shots, ...sceneOnly } = inspection.scene;
    const sceneRest = { ...sceneOnly, ...listShots(shots) };
    const loaded = new Map(inspection.objects.map(({ id, ...rest }) => [id, rest]));
    const modelName = new Map(pack.models.map((model) => [model.id, model.name]));
    const groupName = new Map((sceneRest.groups ?? []).map((group) => [group.id, group.name]));
    // One list: each object's saved transform beside its loaded bounds.
    const all = placed.map((object) => {
      const { modelId: _modelId, ...extra } = loaded.get(object.id) ?? {};
      return { ...object, ...extra };
    });
    const query = objectQuery?.toLowerCase();
    const filtered = query || objectIds?.length;
    const matching = filtered
      ? all.filter(
          (object) =>
            objectIds?.includes(object.id) ||
            (query &&
              [
                object.part,
                modelName.get(object.modelId),
                object.groupId && groupName.get(object.groupId),
              ].some((name) => name?.toLowerCase().includes(query))),
        )
      : all;
    // A big scene's every transform crowded the agent's context (a 494-object scene was
    // 70K tokens a read), so past smallScene it gets a summary and asks for what it edits.
    const listed = filtered || all.length <= smallScene ? matching.slice(0, detailLimit) : [];
    const slots = colorSlots(pack);
    const summary = !filtered && all.length > smallScene;
    const own = new Map<string, typeof all>();
    for (const object of all) own.set(object.modelId, [...(own.get(object.modelId) ?? []), object]);
    // The most used models, at most summaryLimit of them, so a scene of thousands of
    // different models stays as small as one of a hundred.
    const byModel = [...own]
      .map(([modelId, objects]) => ({
        modelId,
        name: modelName.get(modelId) ?? null,
        count: objects.length,
        bounds: union(objects.map((object) => object.bounds)),
      }))
      .sort((a, b) => b.count - a.count);
    const effectCount = sceneRest.effects?.length ?? 0;
    if (sceneRest.effects) sceneRest.effects = sceneRest.effects.slice(0, 20);
    const groups = sceneRest.groups ?? [];
    // Models described: those of the listed objects, or of the summarised ones.
    const described = new Set(
      summary
        ? byModel.slice(0, summaryLimit).map(({ modelId }) => modelId)
        : listed.map((object) => object.modelId),
    );
    const spots = modelSpots(pack);
    const { objects: _loaded, models, ...rest } = inspection;
    return {
      ...rest,
      fit: sceneFit(pack, inspection.scene, spots),
      modelSpots: [...described]
        .filter((id) => spots(id).length)
        .slice(0, 12)
        .map((modelId) => ({
          modelId,
          count: spots(modelId).length,
          names: spots(modelId)
            .slice(0, 12)
            .map((s) => s.name),
        })),
      ...selection(rest.selectedObjectIds),
      scene: summary ? (({ groups: _groups, ...other }) => other)(sceneRest) : sceneRest,
      models: models.filter((model) => described.has(model.id)),
      ...(effectCount > 20 && { effectCount, effectsOmitted: effectCount - 20 }),
      objectCount: all.length,
      ...(summary
        ? {
            objectsByModel: byModel.slice(0, summaryLimit),
            ...(byModel.length > summaryLimit && {
              modelsOmitted: byModel.length - summaryLimit,
            }),
            groups: groups.slice(0, summaryLimit).map((group) => ({
              id: group.id,
              name: group.name,
              count: all.filter((object) => object.groupId === group.id).length,
            })),
            ...(groups.length > summaryLimit && { groupsOmitted: groups.length - summaryLimit }),
          }
        : { objects: listed }),
      ...(matching.length > listed.length && !summary
        ? { objectsOmitted: matching.length - listed.length }
        : {}),
      modelColors: Object.fromEntries(
        [...new Set(listed.map((object) => object.modelId))].map((id) => [id, slots(id)]),
      ),
      hdris: (pack.hdris ?? []).map((hdri) => ({
        path: hdri.path,
        name: hdri.name,
        size: `${hdri.width}x${hdri.height}`,
        megabytes: Math.round(hdri.bytes / (1024 * 1024)),
        sun: hdri.sun ?? null,
        ...(hdri.provenance ? { provenance: hdri.provenance } : {}),
      })),
    };
  },
  toModelOutput({ base64, ...inspection }) {
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify({ ...inspection, ...quickLook(inspection) })),
      toolOutputPart.file(base64, { mediaType: "image/png" }),
    ]);
  },
});
