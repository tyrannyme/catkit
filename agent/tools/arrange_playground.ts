import { carryPieces, occupied, seat } from "../../src/shared/scene-fit.ts";
import { attachmentSchema } from "../../src/shared/scene-shots.ts";
import { mapCells } from "../../src/shared/ground.ts";
import { tileSize } from "../../src/shared/glb-edges.ts";
import { modelSpots, sceneFit } from "../../src/main/store.ts";
import { sceneLightSchema, sceneLightsSchema } from "../../src/shared/scene-lights.ts";
import { postprocessingSchema } from "../../src/shared/scene-postprocessing.ts";
import { sceneEffectSchema } from "../../src/shared/effects.ts";
import { sceneParticlesSchema } from "../../src/shared/scene-particles.ts";
import crypto from "node:crypto";
import { toolOutput } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import {
  getPack,
  importHdri,
  readAssetBytes,
  removeHdri,
  updateScene,
} from "../../src/main/store.ts";
import { selectedRevision, type Pack, type SceneObject } from "../../src/shared/pack.ts";
import {
  hexColorSchema,
  instanceColorSchema,
  mergeInstanceColors,
  type ColorSlot,
} from "../../src/shared/instance-colors.ts";
import { modelColorSlots } from "../../src/main/color-slots.ts";
import {
  applySceneEnvironment,
  environmentPatchSchema,
  terrainSchema,
  waterSchema,
  withHdriSun,
} from "../../src/shared/scene-environment.ts";
import { writablePack } from "../lib/pack-access.ts";
import { objectSchema } from "../lib/tool-schema.ts";
import { sentAs, uuid, vector3 } from "../../src/shared/schema-json.ts";
import { sceneKit } from "../../src/shared/scene-kit.ts";
import { parseGlb, writeGlb } from "../../src/shared/glb.ts";
import { inspectGlbComplexity, type GlbDocument } from "../../src/shared/glb-complexity.ts";
import {
  alignObjects,
  arrayJitterSchema,
  arrayLayoutFields,
  arrayObjects,
  arrayTransforms,
  checkArrayLayout,
  distributeObjects,
  objectBox,
  type Box,
} from "../../src/shared/scene-arrange.ts";
import type { ModelProvenance } from "../../src/shared/project-exports.ts";
import {
  addToGroup,
  copyGroups,
  groupMembers,
  groupObjects,
  renameGroup,
  selectionCenter,
  setObjectsHidden,
  tidyGroups,
  transformObjects,
  ungroupObjects,
} from "../../src/shared/scene-groups.ts";

/** The most objects one arrange_playground call may add, arrays included. */
export const maxCreatedObjects = 1000;
/** The most new objects whose transforms a result repeats; the rest are IDs only. */
const createdObjectsShown = 50;

const vector = vector3();
const part = z.string().min(1).optional().describe("Exact kit node name.");
const color = z.union([hexColorSchema, instanceColorSchema]);
// A slot's value as zod spells it, flattened to one anyOf. The record around it is
// sent without zod's key limits, which are explained once in the tool's description.
const { anyOf: colorBranches } = z.toJSONSchema(color, { io: "input" });
const colors = sentAs(z.record(z.string().trim().min(1).max(100), color.nullable()).nullable(), {
  type: ["object", "null"],
  additionalProperties: { anyOf: [...colorBranches!, { type: "null" }] },
}).optional();
const transform = {
  position: vector.optional(),
  rotation: vector.optional(),
  scale: z.number().finite().positive().optional(),
  hidden: z.boolean().optional(),
  colors,
};

// One light object with every field, rather than a point and a spot that repeat the
// shared ones; zod still checks each type's own fields.
const { $schema: _, ...light } = objectSchema(z.toJSONSchema(sceneLightSchema, { io: "input" }));
// The model sees target, angle and penumbra on every light, so a point light may
// carry them, say when it was a spot. Drop them here; a stored scene stays strict.
const pointLightsOnly = (value: unknown) =>
  Array.isArray(value)
    ? value.map((light) => {
        if (light?.type !== "point") return light;
        const { target: _t, angle: _a, penumbra: _p, ...point } = light;
        return point;
      })
    : value;
const lights = sentAs(z.preprocess(pointLightsOnly, sceneLightsSchema.nullable()), {
  anyOf: [{ type: "array", items: light, maxItems: 12 }, { type: "null" }],
});

export const arrangementSchema = z
  .object({
    packId: uuid(),
    sceneId: uuid().optional(),
    reseat: z.boolean().optional().describe("Move attached pieces back onto rebuilt spots."),
    additions: z
      .array(
        z
          .object({ modelId: uuid(), part, ...transform, attach: attachmentSchema.optional() })
          .refine((a) => !!a.position !== !!a.attach, "Give a position or attach."),
      )
      .min(1)
      .optional(),
    updates: z
      .array(
        z
          .object({
            objectId: uuid(),
            ...transform,
            attach: attachmentSchema.nullable().optional(),
          })
          .refine((a) => !a.attach || !a.position, "Give a position or attach.")
          .refine(
            (update) =>
              update.attach !== undefined ||
              update.position !== undefined ||
              update.rotation !== undefined ||
              update.scale !== undefined ||
              update.hidden !== undefined ||
              update.colors !== undefined,
            "An object update needs a transform, attachment, visibility or colors.",
          ),
      )
      .min(1)
      .optional(),
    duplicates: z
      .array(z.object({ objectId: uuid(), ...transform }))
      .min(1)
      .optional()
      .describe(
        'Copy objects, starting from their transform and colours. Copies of a whole group form a new group ("Stall copy"); copies of some members join theirs.',
      ),
    arrays: z
      .array(
        z
          .object({
            ...arrayLayoutFields,
            shape: z.enum(["row", "grid", "circle", "chain", "spots", "map"]),
            part: part.describe(
              "One kit node, or * for all separateParts in a row, grid or circle without count.",
            ),
            legend: z.record(z.string(), uuid()).optional(),
            rows: z.array(z.string()).optional(),
            count: arrayLayoutFields.count
              .optional()
              .describe("Run repetitions for chain, otherwise total."),
            run: z
              .array(
                z.object({
                  modelId: uuid(),
                  count: z.number().int().positive().max(maxCreatedObjects),
                }),
              )
              .min(1)
              .max(maxCreatedObjects)
              .optional(),
            spot: z.string().min(1).optional(),
            with: z.string().min(1).optional(),
            onto: uuid().optional(),
            modelId: uuid().optional().describe("New objects of this model."),
            objectIds: z
              .array(uuid())
              .min(1)
              .max(200)
              .optional()
              .describe(
                "Or copies of these objects as one set (a table with its chairs), which stay as the first of count.",
              ),
            position: vector
              .optional()
              .describe("First origin for map or chain, centre for row/grid/circle."),
            rotation: vector.optional().describe("modelId only."),
            scale: z.number().finite().positive().optional().describe("modelId only."),
            colors,
            jitter: arrayJitterSchema.optional().describe("Seeded variation for natural rows."),
            group: z
              .union([z.literal(true), z.string().trim().min(1).max(80)])
              .optional()
              .describe('A new group for the array, named, or true for "Barrel row".'),
          })
          .superRefine((a, ctx) => {
            if (
              a.part &&
              (!a.modelId ||
                a.objectIds ||
                a.shape === "map" ||
                a.shape === "chain" ||
                (a.part === "*" && (a.count !== undefined || a.shape === "spots")))
            )
              ctx.addIssue({
                code: "custom",
                message: "Use part with modelId. * needs a row, grid or circle without count.",
              });
            if (a.shape === "map") {
              if (
                !a.position ||
                !a.legend ||
                !a.rows ||
                a.modelId ||
                a.objectIds ||
                a.count ||
                a.run ||
                a.rotation ||
                a.scale ||
                a.jitter ||
                a.spacing ||
                a.axis ||
                a.columns ||
                a.radius ||
                a.facing
              )
                ctx.addIssue({
                  code: "custom",
                  message:
                    "map needs position, legend and rows, without count. Turns belong in the rows and spacing comes from the tiles.",
                });
              if (Object.keys(a.legend ?? {}).some((key) => !/^[^\s.]*[^\s.0-9]$/.test(key)))
                ctx.addIssue({
                  code: "custom",
                  message:
                    "A legend symbol has no spaces or dots and doesn't end with a digit, which is the turn.",
                });
              return;
            }
            if (a.shape === "spots") {
              if (!a.modelId || !a.onto || !a.spot || a.objectIds || a.run || a.count !== undefined)
                ctx.addIssue({
                  code: "custom",
                  message: "spots needs modelId, onto and spot, without count.",
                });
              return;
            }
            if (!a.count && a.part !== "*")
              ctx.addIssue({ code: "custom", message: "Give a count." });
            if (a.shape === "chain") {
              if (!a.run || !a.position || !a.spot || !a.with || a.modelId || a.objectIds)
                ctx.addIssue({
                  code: "custom",
                  message: "chain needs run, position, spot and with.",
                });
              return;
            }
            checkArrayLayout({ ...a, shape: a.shape, count: a.count ?? 1 }, ctx);
          })
          .refine(
            (array) =>
              array.shape === "map" ||
              array.shape === "chain" ||
              (array.modelId === undefined) !== (array.objectIds === undefined),
            "An array needs exactly one of modelId (new objects) or objectIds (copies).",
          )
          .refine(
            (array) =>
              array.shape === "spots" ||
              array.modelId === undefined ||
              array.position !== undefined,
            "An array of new objects needs its centre position.",
          )
          .refine(
            (array) => array.objectIds === undefined || (array.count ?? 0) >= 2,
            "count includes the source set, so copying needs count of at least 2.",
          ),
      )
      .min(1)
      .max(50)
      .optional()
      .describe(
        `chain repeats run count times joining spot to with. spots fills every free spot of model onto; a trailing * matches a prefix. World axes. After additions; at most ${maxCreatedObjects} new objects per call.`,
      ),
    align: z
      .array(
        z.object({
          objectIds: z.array(uuid()).min(2),
          axis: z.enum(["x", "y", "z"]),
          to: z.enum(["min", "center", "max"]),
        }),
      )
      .min(1)
      .optional()
      .describe("Line up objects' bounds on one axis; y min levels their bottoms."),
    distribute: z
      .array(
        z.object({
          objectIds: z.array(uuid()).min(2),
          axis: z.enum(["x", "y", "z"]),
          gap: z
            .number()
            .finite()
            .min(0)
            .optional()
            .describe("Metres between bounds; omit to keep the ends and even the gaps."),
        }),
      )
      .min(1)
      .optional()
      .describe("Space objects evenly along an axis in their order, after align."),
    removals: z.array(uuid()).min(1).optional(),
    clear: z.literal(true).optional().describe("Remove every object first."),
    groups: z
      .array(
        z
          .object({
            groupId: uuid().optional().describe("Omit, with objectIds, for a new group."),
            name: z.string().trim().min(1).max(80).optional(),
            objectIds: z.array(uuid()).min(1).optional(),
            hidden: z.boolean().optional(),
            move: vector.optional(),
            rotate: vector.optional(),
            scale: z.number().finite().positive().optional(),
            ungroup: z.literal(true).optional(),
          })
          .refine(
            (group) => group.groupId !== undefined || group.objectIds !== undefined,
            "A new group needs objectIds; give groupId to change an existing one.",
          )
          .refine(
            (group) => !group.ungroup || group.groupId !== undefined,
            "Ungroup needs the groupId.",
          ),
      )
      .min(1)
      .optional()
      .describe(
        "Make, change or dissolve groups; objectIds leave their old group. rotate and scale act about the members' centre. Applied last; objects added in this call have no IDs yet.",
      ),
    background: z.enum(["cream", "sky", "slate"]).optional(),
    ground: z
      .enum(["plain", "grid", "none"])
      .optional()
      .describe("none leaves out the floor, for a scene in the air or in space."),
    lighting: z.enum(["studio", "warm", "dusk"]).optional(),
    environment: environmentPatchSchema
      .nullable()
      .optional()
      .describe(
        "Merges; null resets it, HDRI included. A preset resets its own overrides; this batch's overrides win. A new or turned HDRI moves the sun unless this batch sets it.",
      ),
    hdriFile: z
      .object({
        path: z.string().min(1).describe("A polyhaven_download HDRI path, or another .hdr/.exr."),
        name: z.string().trim().min(1).max(120).optional(),
        provenance: z
          .object({
            author: z.string().trim().min(1).max(200).optional(),
            license: z.string().trim().min(1).max(200).optional(),
            sourceUrl: z.string().url().max(500).optional(),
          })
          .strict()
          .optional()
          .describe("Not needed for Poly Haven."),
      })
      .strict()
      .optional()
      .describe(
        "Copy an HDRI file (64 MB at most) into the pack and light with it. For the pack's own HDRIs, use environment.hdri.",
      ),
    terrain: terrainSchema
      .nullable()
      .optional()
      .describe(
        "Replaces the terrain base, or null removes it: width X, depth Z, center [X,Z], top at Y=0, thickness below it; a disc may be elliptical. Place objects on playground_context groundHeight.",
      ),
    water: waterSchema
      .nullable()
      .optional()
      .describe("Replaces the still water surface, or null removes it; a disc may be elliptical."),
    postprocessing: postprocessingSchema
      .nullable()
      .optional()
      .describe(
        "Merges; enabled:true turns on bloom, AO, vignette and grading; null removes them.",
      ),
    lights: lights
      .optional()
      .describe(
        "Replaces the point and spot lights, or null removes them; keep their IDs. target, angle and penumbra are for spots only, which need them. At most 4 shadow-casting lights and 12 shadow views (point 6, spot 1). No visible bulb.",
      ),
    effects: sceneEffectSchema
      .array()
      .nullish()
      .describe("Replace effects with {set,effect,position} or {set,effect,attach:{to,spot}} rows"),
    particles: sceneParticlesSchema
      .nullable()
      .optional()
      .describe("Replaces the particle emitters, or null removes them: up to 8, 4000 particles."),
    camera: vector.optional().describe("Position only; prefer set_playground_camera."),
  })
  .refine(
    (input) =>
      Object.entries(input).some(
        ([key, value]) => key !== "packId" && key !== "sceneId" && value !== undefined,
      ),
    "Provide at least one scene change.",
  )
  .refine(
    (input) => !(input.hdriFile && input.environment === null),
    "hdriFile lights the scene with the HDRI, so it can't come with environment: null. Reset the environment in a call of its own.",
  );

export default defineTool({
  description:
    "For ground tiles use one array {shape:'map',position:[0,0,0],legend:{g:grassModelId,b:bankModelId},rows:['g b1 .']}. Rows go +Z, columns +X, digit 0–3 turns about Y, dot skips. To fill every named mount across copies, use one array {shape:'spots',modelId,onto:parentModelId,spot}, no count or position. For individual mounts use attach {to:objectId,spot,with?} instead of position. Change a playground scene in one atomic batch: objects, arrays, transforms, visibility, colours, groups, lights and the environment. Y-up; rotations are XYZ Euler radians; scale multiplies the GLB's native size and positions place its origin, so ground objects from their bounds. colors recolours one copy by playground_context modelColors slot (a material, or a palette colour name): a hex or {color, shadow?, highlight?}, a palette entry's tones to match it. It merges; a null slot resets it, colors:null all. Show one model in several colours as copies with their own colors, never as model variants. Groups (scene.groups, objects' groupId) are named sets the user sees as one row in the Objects list; move, turn, scale or hide one with a groups entry. Changes are saved, not rendered: SEE them with playground_context. No sceneId uses the first scene.",
  inputSchema: arrangementSchema,
  execute(input) {
    writablePack(input.packId);
    // Imported before the scene's lock is taken, since the import takes the pack's own.
    // A new HDRI is removed again if the batch then fails, so the pack only gains
    // HDRIs its scenes use.
    const known = new Set((getPack(input.packId).hdris ?? []).map((item) => item.path));
    const imported = input.hdriFile
      ? importHdri(input.packId, input.hdriFile.path, {
          ...(input.hdriFile.name ? { name: input.hdriFile.name } : {}),
          ...(input.hdriFile.provenance
            ? { provenance: input.hdriFile.provenance as ModelProvenance }
            : {}),
        }).hdri
      : undefined;
    const environment = imported
      ? { ...input.environment, hdri: { ...input.environment?.hdri, path: imported.path } }
      : input.environment;
    try {
      return arrangeScene(input, environment);
    } catch (cause) {
      if (imported && !known.has(imported.path)) {
        try {
          removeHdri(input.packId, imported.path);
        } catch {
          // Another conversation lit a scene with it meanwhile; it stays.
        }
      }
      throw cause;
    }
  },
  // The agent sent the changes, so it gets back only what it can't know: the new
  // objects' IDs and the scene's size. Echoing the whole scene added up to 14K
  // tokens per call in large scenes, and every new object and group member grew it
  // past the result cap (1,000 grouped objects were 297K characters).
  toModelOutput({ scene, fit, createdObjectIds, hdriChanged, changedGroupIds, createdGroupIds }) {
    const environment = scene.environment;
    const created = new Set(createdObjectIds);
    const added = scene.objects.filter((object) => created.has(object.id));
    const compact = added.length > createdObjectsShown && added.some((object) => object.part);
    const shown = compact ? 8 : createdObjectsShown;
    const changed = new Set(changedGroupIds);
    const members = new Map<string, number>();
    for (const object of scene.objects)
      if (object.groupId && changed.has(object.groupId))
        members.set(object.groupId, (members.get(object.groupId) ?? 0) + 1);
    return toolOutput.json({
      sceneId: scene.id,
      fit,
      objectCount: scene.objects.length,
      ...(createdObjectIds.length
        ? {
            ...(compact ? { createdCount: added.length } : { createdObjectIds }),
            createdObjects: added.slice(0, shown),
          }
        : {}),
      ...(createdObjectIds.length > shown
        ? {
            createdObjectsOmitted: `${createdObjectIds.length - shown} more. Use playground_context with objectQuery to find pieces by name.`,
          }
        : {}),
      // The HDRI and the sun it placed, which the agent didn't send.
      ...(hdriChanged && environment?.hdri
        ? {
            hdri: environment.hdri,
            sun: {
              sunAzimuth: environment.sunAzimuth,
              sunElevation: environment.sunElevation,
              sunColor: environment.sunColor,
              sunIntensity: environment.sunIntensity,
            },
          }
        : {}),
      // Only the groups this call made or changed, with their sizes.
      ...(changed.size
        ? {
            createdGroupIds,
            groups: (scene.groups ?? [])
              .filter((group) => changed.has(group.id))
              .map((group) => ({ ...group, count: members.get(group.id) ?? 0 })),
          }
        : {}),
    });
  },
});

/** Applies a batch to the scene inside the pack's lock, with `environment` as given. */
function arrangeScene(
  input: z.infer<typeof arrangementSchema>,
  environment: z.infer<typeof arrangementSchema>["environment"],
) {
  // Read and saved inside the pack's lock: another conversation may arrange the
  // same scene, and a whole-scene save from an earlier read would undo its batch.
  // Counted before anything is made: 50 arrays of 200 would be 10,000 objects.
  const creating =
    (input.additions?.length ?? 0) +
    (input.duplicates?.length ?? 0) +
    (input.arrays ?? []).reduce(
      (sum, array) =>
        sum +
        (array.shape === "map"
          ? mapCells(array.rows!, array.legend!).length
          : array.shape === "spots" || array.part === "*"
            ? 0
            : array.shape === "chain"
              ? array.count! * array.run!.reduce((n, r) => n + r.count, 0)
              : array.objectIds
                ? (array.count! - 1) * array.objectIds.length
                : array.count!),
      0,
    );
  if (creating > maxCreatedObjects)
    throw new Error(
      `This call would add ${creating} objects; one call adds at most ${maxCreatedObjects}. Split it, or use fewer or smaller arrays.`,
    );
  return updateScene(input.packId, input.sceneId, (source, pack) => {
    if (!source) throw new Error("Playground scene not found in this pack.");
    let scene = structuredClone(source);
    const spots = modelSpots(pack);
    const joining = new Set<string>();
    const original = new Map(source.objects.map((object) => [object.id, object]));
    const touched = new Set<string>();
    if (input.clear && input.removals)
      throw new Error("clear removes every object: leave removals out.");
    const removals = input.clear ? [...original.keys()] : (input.removals ?? []);
    for (const objectId of [
      ...removals,
      ...(input.updates ?? []).map((update) => update.objectId),
    ]) {
      if (!original.has(objectId)) throw new Error(`Unknown scene object: ${objectId}`);
      if (touched.has(objectId))
        throw new Error(`Duplicate or conflicting operation for scene object: ${objectId}`);
      touched.add(objectId);
    }
    const slots = colorSlots(pack);
    const applyTransform = (
      object: SceneObject,
      update: z.infer<z.ZodObject<typeof transform>>,
    ) => {
      if (update.position !== undefined) object.position = update.position;
      if (update.rotation !== undefined) object.rotation = update.rotation;
      if (update.scale !== undefined) object.scale = update.scale;
      if (update.hidden !== undefined) object.hidden = update.hidden;
      if (update.colors !== undefined) {
        const known = slots(object.modelId);
        for (const [slot, value] of Object.entries(update.colors ?? {}))
          if (value !== null && !known.some((item) => item.name === slot))
            throw new Error(
              `Model ${object.modelId} has no colour slot "${slot}". Its slots: ${
                known.map((item) => item.name).join(", ") || "none"
              }.`,
            );
        const next = mergeInstanceColors(object.colors, update.colors);
        if (next) object.colors = next;
        else delete object.colors;
      }
    };
    const removed = new Set(removals);
    scene.objects = scene.objects.filter((object) => !removed.has(object.id));
    for (const update of input.updates ?? []) {
      const object = scene.objects.find((o) => o.id === update.objectId)!;
      applyTransform(object, update);
      if (update.attach) {
        object.attached = update.attach;
        joining.add(object.id);
      }
      if (update.attach === null) delete object.attached;
    }
    const createdObjectIds: string[] = [];
    // The same rule as duplicating in the Objects list.
    const { groups: withCopies, copiedGroups } = copyGroups(
      source,
      (input.duplicates ?? []).map((duplicate) => duplicate.objectId),
    );
    if (copiedGroups.size) scene.groups = withCopies;
    const copies = (input.duplicates ?? []).map((duplicate) => ({
      duplicate,
      id: crypto.randomUUID(),
    }));
    const copyIds = new Map(copies.map(({ id, duplicate }) => [duplicate.objectId, id]));
    for (const { duplicate, id } of copies) {
      const sourceObject = original.get(duplicate.objectId);
      if (!sourceObject) throw new Error(`Unknown scene object: ${duplicate.objectId}`);
      const copy = structuredClone(sourceObject);
      copy.id = id;
      if (copy.attached) {
        const parent = copyIds.get(copy.attached.to);
        if (parent) copy.attached.to = parent;
        else delete copy.attached;
      }
      const copiedGroup = copy.groupId && copiedGroups.get(copy.groupId);
      if (copiedGroup) copy.groupId = copiedGroup;
      applyTransform(copy, duplicate);
      scene.objects.push(copy);
      createdObjectIds.push(copy.id);
    }
    for (const addition of input.additions ?? []) {
      const model = pack.models.find((item) => item.id === addition.modelId);
      if (!model || !selectedRevision(model))
        throw new Error(`Model ${addition.modelId} has no selected GLB revision.`);
      const object: SceneObject = {
        id: crypto.randomUUID(),
        modelId: addition.modelId,
        ...(addition.part && { part: addition.part }),
        position: addition.position ?? [0, 0, 0],
        rotation: [0, 0, 0],
        scale: 1,
      };
      if (addition.part) spots(addition.modelId, addition.part);
      if (addition.attach) {
        object.attached = addition.attach;
        joining.add(object.id);
      }
      applyTransform(object, addition);
      scene.objects.push(object);
      createdObjectIds.push(object.id);
    }
    const createdGroupIds: string[] = [];
    // Spots depend on earlier arrays. Reserve space for every fixed-size array, even those still to come.
    let remaining = maxCreatedObjects - creating;
    const available = new Set(pack.models.filter((m) => selectedRevision(m)).map((m) => m.id));
    for (const array of input.arrays ?? []) {
      if (array.shape === "map" || array.shape === "chain" || array.shape === "spots") {
        let previous: SceneObject | undefined;
        const ids: string[] = [];
        const add = (modelId: string, parent?: SceneObject, spot = array.spot!) => {
          if (array.shape === "spots" && --remaining < 0)
            throw new Error("One call adds at most 1,000 objects.");
          if (!available.has(modelId)) throw new Error("No selected GLB for " + modelId);
          let object: SceneObject = {
            id: crypto.randomUUID(),
            modelId,
            ...(array.part && { part: array.part }),
            position: array.position ?? [0, 0, 0],
            rotation: array.rotation ?? [0, 0, 0],
            scale: array.scale ?? 1,
          };
          if (object.part) spots(modelId, object.part);
          applyTransform(object, { colors: array.colors });
          if (parent) {
            object = seat(
              parent,
              object,
              { to: parent.id, spot, ...(array.with ? { with: array.with } : {}) },
              spots,
            );
            joining.add(object.id);
          }
          scene.objects.push(object);
          createdObjectIds.push(object.id);
          ids.push(object.id);
          previous = object;
          return object;
        };
        if (array.shape === "map") {
          const models = new Map(pack.models.map((m) => [m.id, m]));
          const [x, y, z] = array.position!;
          let size: number | undefined;
          for (const cell of mapCells(array.rows!, array.legend!)) {
            const acceptance = models.get(cell.id)?.acceptance;
            if (!acceptance?.edges)
              throw new Error(
                "Map tiles need acceptance.edges at row " +
                  (cell.row + 1) +
                  ", column " +
                  (cell.column + 1) +
                  ".",
              );
            size ??= tileSize(acceptance);
            if (size !== tileSize(acceptance))
              throw new Error("Use the same cell size throughout a map.");
            const object = add(cell.id);
            object.position = [x + size * cell.column, y, z + size * cell.row];
            object.rotation = [0, (cell.turn * Math.PI) / 2, 0];
          }
        } else if (array.shape === "chain") {
          for (let i = 0; i < array.count!; i++)
            for (const step of array.run!)
              for (let j = 0; j < step.count; j++) add(step.modelId, previous);
        } else {
          const taken = occupied(scene.objects);
          const pattern = array.spot!;
          const matches = (part?: string) =>
            spots(array.onto!, part).filter((s) =>
              pattern.endsWith("*") ? s.name.startsWith(pattern.slice(0, -1)) : s.name === pattern,
            );
          let found = false;
          for (const parent of scene.objects.filter((o) => o.modelId === array.onto))
            for (const mount of matches(parent.part)) {
              found = true;
              if (!taken.has(parent.id + "/" + mount.name)) add(array.modelId!, parent, mount.name);
            }
          if (!found && !matches().length)
            throw new Error("Missing spot " + pattern + " on " + array.onto);
        }
        if (array.group && ids.length) {
          const result = groupObjects(scene, ids, array.group === true ? array.shape : array.group);
          scene = result.scene;
          createdGroupIds.push(result.groupId);
        }
        continue;
      }

      const sources = (array.objectIds ?? []).map((id) => {
        const source = scene.objects.find((object) => object.id === id);
        if (!source) throw new Error(`Unknown scene object: ${id}`);
        return source;
      });
      const modelId = sources[0]?.modelId ?? array.modelId!;
      const model = pack.models.find((item) => item.id === modelId);
      if (!model) throw new Error(`Unknown model: ${modelId}`);
      const parts =
        array.part === "*"
          ? model.acceptance?.separateParts?.length
            ? model.acceptance.separateParts
            : spots.kit(modelId).all()
          : undefined;
      if (parts && !parts.length) throw new Error("No named mesh nodes in " + model.name);
      if (parts && (remaining -= parts.length) < 0)
        throw new Error("One call adds at most 1,000 objects.");
      const layout = { ...array, shape: array.shape, count: parts?.length ?? array.count! };
      const shape = { row: "row", grid: "grid", circle: "ring" }[array.shape];
      const groupName =
        array.group === true
          ? `${(sources.length > 1 ? "Set" : model.name).slice(0, 70)} ${shape}`
          : array.group;
      if (sources.length) {
        // Copies of a set extend from where it stands, like duplicates.
        const result = arrayObjects(
          scene,
          sources.map((object) => object.id),
          layout,
          { jitter: array.jitter, group: groupName },
        );
        scene = result.scene;
        createdObjectIds.push(...result.ids);
        if (result.groupId) createdGroupIds.push(result.groupId);
        continue;
      }
      if (!selectedRevision(model))
        throw new Error(`Model ${modelId} has no selected GLB revision.`);
      const template: SceneObject = {
        id: "",
        modelId,
        position: array.position!,
        rotation: [0, 0, 0],
        scale: 1,
      };
      applyTransform(template, { ...array, hidden: undefined });
      const ids: string[] = [];
      for (const transform of arrayTransforms(template, layout, { jitter: array.jitter })) {
        const object: SceneObject = {
          ...structuredClone(template),
          ...(array.part && { part: parts?.[ids.length] ?? array.part }),
          id: crypto.randomUUID(),
          ...transform,
        };
        if (object.part) spots(modelId, object.part);
        scene.objects.push(object);
        createdObjectIds.push(object.id);
        ids.push(object.id);
      }
      if (groupName !== undefined) {
        let groupId: string;
        ({ scene, groupId } = groupObjects(scene, ids, groupName));
        createdGroupIds.push(groupId);
      }
    }
    for (const change of input.groups ?? []) {
      for (const id of change.objectIds ?? [])
        if (!scene.objects.some((object) => object.id === id))
          throw new Error(`Unknown scene object: ${id}`);
      let groupId = change.groupId;
      if (groupId === undefined) {
        ({ scene, groupId } = groupObjects(scene, change.objectIds!, change.name));
        createdGroupIds.push(groupId);
      } else {
        if (!scene.groups?.some((group) => group.id === groupId))
          throw new Error(`Unknown group: ${groupId}`);
        if (change.ungroup) {
          const members = groupMembers(scene, groupId).map((object) => object.id);
          scene = ungroupObjects(scene, members);
          continue;
        }
        if (change.name) scene = renameGroup(scene, groupId, change.name);
        if (change.objectIds) scene = addToGroup(scene, groupId, change.objectIds);
      }
      const members = groupMembers(scene, groupId);
      if (change.hidden !== undefined)
        scene = setObjectsHidden(
          scene,
          members.map((object) => object.id),
          change.hidden,
        );
      if (change.move || change.rotate || change.scale !== undefined) {
        const moved = new Map(
          transformObjects(members, selectionCenter(members), {
            ...(change.move ? { move: change.move } : {}),
            ...(change.rotate ? { rotate: change.rotate } : {}),
            ...(change.scale !== undefined ? { scale: change.scale } : {}),
          }).map((object) => [object.id, object]),
        );
        scene = {
          ...scene,
          objects: scene.objects.map((object) => {
            const next = moved.get(object.id);
            return next
              ? { ...object, position: next.position, rotation: next.rotation, scale: next.scale }
              : object;
          }),
        };
      }
    }
    if (input.align || input.distribute) {
      const boxes = modelBoxes(pack);
      const box = (object: SceneObject) => objectBox(object, boxes(object));
      const known = (ids: string[]) => {
        for (const id of ids)
          if (!scene.objects.some((object) => object.id === id))
            throw new Error(`Unknown scene object: ${id}`);
      };
      for (const { objectIds, axis, to } of input.align ?? []) {
        known(objectIds);
        scene = alignObjects(scene, objectIds, axis, to, box);
      }
      for (const { objectIds, axis, gap } of input.distribute ?? []) {
        known(objectIds);
        scene = distributeObjects(scene, objectIds, axis, box, gap);
      }
    }
    applySceneEnvironment(scene, {
      ...input,
      environment: environment ? withHdriSun(source, environment, pack.hdris) : environment,
    });
    if (input.ground) scene.ground = input.ground;
    if (input.camera) {
      const target = scene.cameraTarget ?? [0, 0.7, 0];
      if (input.camera.every((value, axis) => value === target[axis]))
        throw new Error("Camera position must differ from its target.");
      scene.camera = input.camera;
    }
    // A removal can leave a group empty; it goes with its last member.
    scene = tidyGroups(carryPieces(source, scene, spots, input.reseat, joining));
    const created = new Set(createdObjectIds);
    return {
      scene,
      result: {
        scene,
        fit: sceneFit(pack, scene, spots),
        createdObjectIds,
        hdriChanged: !!environment?.hdri,
        // Groups made or edited, the ones objects left for them, and those copies landed in.
        changedGroupIds: [
          ...new Set([
            ...createdGroupIds,
            ...copiedGroups.values(),
            ...(input.groups ?? []).flatMap((change) => [
              ...(change.groupId ? [change.groupId] : []),
              ...(change.objectIds ?? []).flatMap((id) => original.get(id)?.groupId ?? []),
            ]),
            ...scene.objects.flatMap((object) =>
              object.groupId && created.has(object.id) ? [object.groupId] : [],
            ),
          ]),
        ],
        createdGroupIds: [...createdGroupIds, ...copiedGroups.values()],
      },
    };
  }).result;
}

/** Each model's bounds in its own space, from its selected GLB, read once per call. */
function modelBoxes(pack: Pack): (object: SceneObject) => Box | undefined {
  const found = new Map<string, Box | undefined>();
  return ({ modelId, part }) => {
    const key = modelId + "/" + (part ?? "");
    if (!found.has(key)) {
      const model = pack.models.find((item) => item.id === modelId);
      const revision = model && selectedRevision(model);
      if (!revision) return;
      let bytes: Uint8Array = readAssetBytes(pack.id, revision.path);
      if (part) {
        const { document, binary } = parseGlb(bytes);
        bytes = writeGlb(sceneKit(document as GlbDocument).part(part).document, binary);
      }
      found.set(key, inspectGlbComplexity(bytes).bounds);
    }
    return found.get(key);
  };
}

/** Each model's colour slots, read from its selected GLB once per call. */
export function colorSlots(pack: Pack): (modelId: string) => ColorSlot[] {
  const found = new Map<string, ColorSlot[]>();
  return (modelId) => {
    let slots = found.get(modelId);
    if (!slots) {
      slots = modelColorSlots(pack, modelId).slots;
      found.set(modelId, slots);
    }
    return slots;
  };
}
