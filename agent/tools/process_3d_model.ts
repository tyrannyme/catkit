import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack } from "../../src/main/store.ts";
import { selectedRevision, type ModelRevision, type PackModel } from "../../src/shared/pack.ts";
import {
  estimateProcessCredits,
  type TripoProcessPlan,
  type TripoProvenance,
  type TripoTextureQuality,
} from "../../src/shared/tripo.ts";
import { modelTriangleBudget } from "../lib/blender-preview.ts";
import { writablePack } from "../lib/pack-access.ts";
import { unavailableChecks } from "../lib/model-checks.ts";
import { paidGenerationApproval } from "../lib/paid-generations.ts";
import { requireTripoCredits } from "../lib/tripo-generation.ts";
import {
  createTripoTask,
  TripoError,
  tripoKey,
  waitForTripoTask,
  type TripoTask,
} from "../lib/tripo.ts";
import {
  fetchTripoModel,
  fetchTripoPreview,
  inspectTripoRevision,
  processingInput,
  referenceImage,
  revisionNote,
  saveTripoRevision,
  taskCost,
  tripoRevisionOutput,
  uploadReference,
  uploadRevision,
} from "../lib/tripo-model.ts";

const rigTypes = [
  "biped",
  "quadruped",
  "hexapod",
  "octopod",
  "avian",
  "serpentine",
  "aquatic",
  "others",
] as const;
const rigSpecs = ["tripo", "mixamo", "actorcore", "unity", "unreal", "vrm"] as const;
const textureModels = ["v3.5-20260815", "v3.0-20250812", "v2.5-20250123"] as const;

export const process3dModelInput = z.object({
  packId: z.string().uuid(),
  modelId: z.string().uuid(),
  revisionId: z
    .string()
    .uuid()
    .nullish()
    .describe("The revision to process; null uses the selected one. The result is a new revision."),
  operation: z
    .enum(["texture", "convert", "retopology", "rig"])
    .describe(
      "texture: regenerate the texture maps, optionally from a prompt or image (10–30 credits). convert: reduce to a face limit, move the pivot, flatten the bottom, scale or resize textures (5–10 credits). retopology: Tripo's smart low-poly rebuild at a target face count, triangles or quads (35–40 credits). rig: check the model, add a skeleton and optionally apply up to five preset animations (25 credits + 10 per animation).",
    ),
  userPrompt: z.string().min(1).describe("The user's request, verbatim."),
  note: z
    .string()
    .min(1)
    .nullish()
    .describe("A short revision note; defaults to a description of the task."),
  texturePrompt: z
    .string()
    .min(1)
    .max(1024)
    .nullish()
    .describe('texture: describe the new texture, such as "worn leather with scratches".'),
  referenceId: z
    .string()
    .uuid()
    .nullish()
    .describe(
      "texture: a pack reference image that guides the texture (its style, with texturePrompt). Without a prompt or this, the original input image is reused.",
    ),
  textureQuality: z
    .enum(["standard", "detailed", "extreme"])
    .nullish()
    .describe("texture: detailed costs 20, extreme (8K) 30."),
  textureModel: z
    .enum(textureModels)
    .nullish()
    .describe(
      "texture: Tripo texture model; defaults to the one matching the model's generation version.",
    ),
  pbr: z.boolean().nullish().describe("texture: PBR material maps (default true)."),
  textureSeed: z.number().int().nullish(),
  topology: z
    .enum(["triangle", "quad"])
    .nullish()
    .describe(
      "convert and retopology: quad output arrives as FBX and is converted to GLB in Blender, which triangulates it; the benefit is cleaner edge flow, not quads in the GLB.",
    ),
  faceLimit: z
    .number()
    .int()
    .positive()
    .nullish()
    .describe(
      "convert: maximum faces (omitted keeps the original count; quad defaults to 10,000). retopology: target faces, 500–20,000 triangles or 500–10,000 quads.",
    ),
  textureSize: z
    .number()
    .int()
    .min(256)
    .max(8192)
    .nullish()
    .describe("convert: diffuse texture size in pixels (default 4096)."),
  pivotToCenterBottom: z
    .boolean()
    .nullish()
    .describe("convert: move the pivot to the bottom centre."),
  flattenBottom: z
    .boolean()
    .nullish()
    .describe("convert: flatten the underside so the model stands flat."),
  scaleFactor: z
    .number()
    .positive()
    .max(1000)
    .nullish()
    .describe("convert: scale the exported model."),
  smartUv: z
    .boolean()
    .nullish()
    .describe("retopology: unwrap new UVs as part of the same task, at no extra cost."),
  rigType: z
    .enum(rigTypes)
    .nullish()
    .describe("rig: skeleton type; null uses the one Tripo detects (the check is free)."),
  rigSpec: z
    .enum(rigSpecs)
    .nullish()
    .describe(
      "rig, biped only: bone naming (tripo default; mixamo, actorcore, unity, unreal, vrm).",
    ),
  animations: z
    .array(z.string().regex(/^preset:[a-z0-9_:]+$/))
    .max(5)
    .nullish()
    .describe(
      "rig: preset animations to apply after rigging, such as preset:idle, preset:walk, preset:run, preset:jump (biped), preset:quadruped:walk. At most five, 10 credits each. The result is a second revision with the clips.",
    ),
  timeoutSeconds: z
    .number()
    .int()
    .min(30)
    .max(1800)
    .nullish()
    .describe("How long to wait for each Tripo task (default 600)."),
  preview: z
    .boolean()
    .nullish()
    .describe("Inspect the saved GLB in Blender for the checks and a render (default true)."),
});

type Input = z.infer<typeof process3dModelInput>;

/** Rig versions per skeleton, from Tripo's compatibility table (docs/tripo.md). */
function rigVersion(rigType: string): string {
  return ["quadruped", "hexapod", "octopod", "avian"].includes(rigType)
    ? "v2.5-20260210"
    : "v3.0-20260909";
}

function validate(input: Input): TripoProcessPlan {
  switch (input.operation) {
    case "texture":
      return {
        operation: "texture",
        textureQuality: (input.textureQuality ?? "standard") as TripoTextureQuality,
      };
    case "convert": {
      if (input.topology === "quad" && input.flattenBottom)
        throw new Error("flattenBottom isn't available with quad output.");
      const advanced =
        input.topology === "quad" ||
        input.faceLimit != null ||
        input.textureSize != null ||
        Boolean(input.pivotToCenterBottom) ||
        Boolean(input.flattenBottom) ||
        input.scaleFactor != null;
      return { operation: "convert", advanced };
    }
    case "retopology": {
      const quad = input.topology === "quad";
      if (input.faceLimit != null) {
        const high = quad ? 10_000 : 20_000;
        if (input.faceLimit < 500 || input.faceLimit > high)
          throw new Error(
            `Retopology faceLimit must be 500–${high.toLocaleString("en-US")} for ${quad ? "quads" : "triangles"}.`,
          );
      }
      return { operation: "retopology", algorithm: "v3.0", quad };
    }
    case "rig":
      return { operation: "rig", animations: input.animations?.length ?? 0 };
  }
}

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Process a pack model's revision with Tripo (paid external AI: credits at $0.01) and save the result as a new revision with provenance. operation texture regenerates the textures (retexture from a prompt or a reference image); convert reduces to a face limit, sets the pivot to the bottom centre, flattens the bottom, scales or resizes textures; retopology rebuilds clean low-poly topology at a target face count (triangles or quads); rig adds a skeleton and, optionally, up to five preset animations (a second revision with the clips; play them with play_model_clips). Works on any revision: a Tripo one reuses its task, and others (such as a Blender model) are uploaded. The user approves each call unless they pre-approved paid generations; the approval card shows the credits and dollars. Returns the checks and a render, like generate_3d_model. Tripo's retopology and conversion do not know the pack's budget or palette: inspect the result, and use blender_refine_model code for exact scale, pivot, orientation, decimation and restyling into the pack palette.",
  approval: paidGenerationApproval,
  inputSchema: process3dModelInput,
  async execute(input, ctx) {
    writablePack(input.packId);
    const started = performance.now();
    const pack = getPack(input.packId);
    const model = pack.models.find((item) => item.id === input.modelId);
    if (!model) throw new Error("Model not found.");
    const source = input.revisionId
      ? model.revisions.find((item) => item.id === input.revisionId)
      : selectedRevision(model);
    if (!source)
      throw new Error("This model has no revision to process. Generate or import one first.");
    const plan = validate(input);
    const estimate = estimateProcessCredits(plan);
    if (input.operation === "texture" && input.referenceId) referenceImage(pack, input.referenceId);

    tripoKey();
    await requireTripoCredits(estimate, ctx.abortSignal);

    const timeoutMs = (input.timeoutSeconds ?? 600) * 1000;
    let resolved = await processingInput(input.packId, model, source, ctx.abortSignal);
    const tasks: TripoTask[] = [];
    const saved: Array<{
      revisionId: string;
      taskId: string;
      label: string;
      credits: number;
      convertedFrom?: "fbx";
    }> = [];
    let lastBytes: Buffer | undefined;
    let lastPreview: Awaited<ReturnType<typeof fetchTripoPreview>>;
    let lastModel: PackModel = model;
    let animationError: string | undefined;
    let parent: ModelRevision = source;

    /** Starts a task on the revision, falling back to uploading its GLB if Tripo has forgotten the task. */
    const start = async (route: string, body: (inputValue: string) => Record<string, unknown>) => {
      // A request that has left may already be charged, so it is sent without the signal;
      // the wait reports the task's ID if the user cancels.
      ctx.abortSignal?.throwIfAborted();
      try {
        return await createTripoTask(route, body(resolved.input));
      } catch (cause) {
        if (cause instanceof TripoError && cause.code === 2001 && !resolved.uploaded) {
          resolved = {
            input: await uploadRevision(input.packId, model, source, ctx.abortSignal),
            uploaded: true,
          };
          ctx.abortSignal?.throwIfAborted();
          return createTripoTask(route, body(resolved.input));
        }
        throw cause;
      }
    };

    const base: Omit<TripoProvenance, "createdAt" | "taskId" | "type" | "credits" | "usd"> = {
      inputs: {
        sourceRevisionId: source.id,
        ...(resolved.sourceTaskId ? { sourceTaskId: resolved.sourceTaskId } : {}),
        // The original images stay with the chain, so a later retexture can re-supply them.
        ...(source.tripo?.inputs.referenceIds?.length
          ? { referenceIds: source.tripo.inputs.referenceIds }
          : {}),
      },
    };
    const save = async (
      task: TripoTask,
      details: {
        version?: string;
        options: Record<string, string | number | boolean>;
        detail: string;
        sourceTaskId?: string;
        /** What the step should cost, for when Tripo reports no credits. */
        estimate: number;
      },
    ) => {
      const credits = task.credits ?? details.estimate;
      try {
        // The result is paid for: cancelling from here on stops only the checks.
        const downloaded = await fetchTripoModel(task);
        lastBytes = downloaded.bytes;
        lastPreview = await fetchTripoPreview(task);
        const result = saveTripoRevision({
          packId: input.packId,
          modelId: model.id,
          bytes: downloaded.bytes,
          task,
          provenance: {
            ...base,
            ...(details.version ? { modelVersion: details.version } : {}),
            inputs: {
              ...base.inputs,
              ...(details.sourceTaskId ? { sourceTaskId: details.sourceTaskId } : {}),
            },
            options: details.options,
          },
          credits,
          parentRevisionId: parent.id,
          referenceIds: source.referenceIds ?? [],
          note: input.note ?? revisionNote(task.type, details.version, credits, details.detail),
        });
        lastModel = result.model;
        parent = result.revision;
        saved.push({
          revisionId: result.revision.id,
          taskId: task.taskId,
          label: details.detail,
          credits,
          ...(downloaded.convertedFrom ? { convertedFrom: downloaded.convertedFrom } : {}),
        });
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : String(cause);
        throw new Error(
          `Tripo finished task ${task.taskId}, but its result could not be saved: ${detail} It was charged${task.credits === undefined ? "" : ` ${task.credits} credits`}.`,
          { cause },
        );
      }
    };
    const run = async (
      route: string,
      body: (inputValue: string) => Record<string, unknown>,
      free = false,
    ) => {
      const taskId = await start(route, body);
      const task = await waitForTripoTask(taskId, { signal: ctx.abortSignal, timeoutMs });
      if (!free) tasks.push(task);
      return task;
    };

    if (input.operation === "texture") {
      const previous = source.tripo;
      const version =
        input.textureModel ??
        (previous?.modelVersion === "v2.5-20250123" ? "v2.5-20250123" : "v3.0-20250812");
      const quality = input.textureQuality ?? "standard";
      // Tripo advises re-supplying the reference image when retexturing from a task.
      const reuse =
        !input.texturePrompt && !input.referenceId ? previous?.inputs.referenceIds?.[0] : undefined;
      const imageId = input.referenceId ?? reuse;
      const image = imageId
        ? (await uploadReference(pack, imageId, ctx.abortSignal)).token
        : undefined;
      const prompt = input.texturePrompt
        ? { text: input.texturePrompt, ...(image ? { style_image: image } : {}) }
        : image
          ? { image }
          : undefined;
      const task = await run("/models/texture", (inputValue) => ({
        input: inputValue,
        model: version,
        ...(quality === "standard" ? {} : { texture_quality: quality }),
        ...(input.pbr === false ? { pbr: false } : {}),
        ...(input.textureSeed != null ? { texture_seed: input.textureSeed } : {}),
        ...(prompt ? { texture_prompt: prompt } : {}),
      }));
      await save(task, {
        version,
        estimate,
        detail: input.texturePrompt ? input.texturePrompt.slice(0, 80) : "retexture",
        options: {
          ...(quality === "standard" ? {} : { textureQuality: quality }),
          ...(input.texturePrompt ? { texturePrompt: input.texturePrompt.slice(0, 120) } : {}),
          ...(input.pbr === false ? { pbr: false } : {}),
        },
        ...(resolved.sourceTaskId ? { sourceTaskId: resolved.sourceTaskId } : {}),
      });
    } else if (input.operation === "convert") {
      const quad = input.topology === "quad";
      const task = await run("/models/convert", (inputValue) => ({
        input: inputValue,
        format: quad ? "FBX" : "GLTF",
        ...(quad ? { quad: true } : {}),
        ...(input.faceLimit != null ? { face_limit: input.faceLimit } : {}),
        ...(input.textureSize != null ? { texture_size: input.textureSize } : {}),
        ...(input.pivotToCenterBottom ? { pivot_to_center_bottom: true } : {}),
        ...(input.flattenBottom ? { flatten_bottom: true } : {}),
        ...(input.scaleFactor != null ? { scale_factor: input.scaleFactor } : {}),
      }));
      await save(task, {
        estimate,
        detail:
          [
            quad ? "quad" : undefined,
            input.faceLimit != null
              ? `${input.faceLimit.toLocaleString("en-US")} faces`
              : undefined,
            input.pivotToCenterBottom ? "pivot bottom" : undefined,
          ]
            .filter(Boolean)
            .join(", ") || "converted",
        options: {
          ...(quad ? { quad: true } : {}),
          ...(input.faceLimit != null ? { faceLimit: input.faceLimit } : {}),
          ...(input.textureSize != null ? { textureSize: input.textureSize } : {}),
          ...(input.pivotToCenterBottom ? { pivotToCenterBottom: true } : {}),
          ...(input.flattenBottom ? { flattenBottom: true } : {}),
          ...(input.scaleFactor != null ? { scaleFactor: input.scaleFactor } : {}),
        },
        ...(resolved.sourceTaskId ? { sourceTaskId: resolved.sourceTaskId } : {}),
      });
    } else if (input.operation === "retopology") {
      const quad = input.topology === "quad";
      const task = await run("/mesh/decimate", (inputValue) => ({
        input: inputValue,
        model: "v3.0",
        ...(input.faceLimit != null ? { face_limit: input.faceLimit } : {}),
        ...(quad ? { quad: true } : {}),
        ...(input.smartUv ? { smart_uv: true } : {}),
      }));
      await save(task, {
        version: "v3.0",
        estimate,
        detail: `${quad ? "quad " : ""}retopology${input.faceLimit != null ? ` to ${input.faceLimit.toLocaleString("en-US")}` : ""}`,
        options: {
          ...(quad ? { quad: true } : {}),
          ...(input.faceLimit != null ? { faceLimit: input.faceLimit } : {}),
          ...(input.smartUv ? { smartUv: true } : {}),
        },
        ...(resolved.sourceTaskId ? { sourceTaskId: resolved.sourceTaskId } : {}),
      });
    } else {
      // The check is free and says which skeleton fits, or that the model can't be rigged.
      const check = await run(
        "/animations/rig-check",
        (inputValue) => ({ input: inputValue }),
        true,
      );
      if (check.riggable === false)
        throw new Error(
          "Tripo says this model can't be rigged (it needs a clear body with limbs). No credits were charged.",
        );
      const rigType = input.rigType ?? check.rigType ?? "biped";
      const version = rigVersion(rigType);
      const rigTask = await run("/animations/rig", (inputValue) => ({
        input: inputValue,
        model: version,
        rig_type: rigType,
        ...(rigType === "biped" && input.rigSpec ? { spec: input.rigSpec } : {}),
        out_format: "glb",
      }));
      await save(rigTask, {
        version,
        estimate: 25,
        detail: `rigged (${rigType})`,
        options: { rigType, ...(input.rigSpec ? { rigSpec: input.rigSpec } : {}) },
        ...(resolved.sourceTaskId ? { sourceTaskId: resolved.sourceTaskId } : {}),
      });
      if (input.animations?.length) {
        try {
          ctx.abortSignal?.throwIfAborted();
          const animationTask = await createTripoTask("/animations/retarget", {
            input: rigTask.taskId,
            ...(input.animations.length === 1
              ? { animation: input.animations[0] }
              : { animations: input.animations }),
            out_format: "glb",
          }).then((taskId) => waitForTripoTask(taskId, { signal: ctx.abortSignal, timeoutMs }));
          tasks.push(animationTask);
          await save(animationTask, {
            estimate: 10 * input.animations.length,
            detail: input.animations.map((name) => name.replace("preset:", "")).join(", "),
            options: { animations: input.animations.join(",") },
            sourceTaskId: rigTask.taskId,
          });
        } catch (cause) {
          // The rigged revision is saved and paid for; say what failed instead of discarding it,
          // cancelled or not.
          animationError = cause instanceof Error ? cause.message : String(cause);
        }
      }
    }

    const cost = taskCost(tasks, estimate);
    const final = selectedRevision(lastModel)!;
    const inspect = (preview: boolean, abortSignal?: AbortSignal) =>
      inspectTripoRevision({
        model: lastBytes!,
        acceptance: lastModel.acceptance,
        triangleBudget: modelTriangleBudget(input.packId, lastModel.id),
        userPrompt: input.userPrompt,
        preview,
        tripoPreview: lastPreview,
        abortSignal,
      });
    let inspection: Awaited<ReturnType<typeof inspect>>;
    try {
      inspection = await inspect(input.preview ?? true, ctx.abortSignal);
    } catch (cause) {
      if (!ctx.abortSignal?.aborted) throw cause;
      // Cancelled while the checks waited for Blender: the revision is saved and paid for, so
      // it is kept and its cost reported, with the checks left undone.
      inspection = {
        ...(await inspect(false)),
        checks: unavailableChecks(
          "Cancelled before the checks ran. Run blender_inspect_model to run them.",
        ),
      };
    }
    return {
      modelId: model.id,
      revisionId: final.id,
      taskId: saved.at(-1)?.taskId,
      name: lastModel.name,
      operation: input.operation,
      sourceRevisionId: source.id,
      revisions: saved,
      credits: cost.credits,
      creditsEstimated: cost.estimated,
      costUsd: cost.costUsd,
      status: lastModel.status,
      revisionCount: lastModel.revisions.length,
      ...(animationError
        ? {
            animationError: `The rig was saved, but applying the animations failed: ${animationError}`,
          }
        : {}),
      ...inspection,
      next:
        input.operation === "rig"
          ? "Play the clips with play_model_clips and review the frames. Tripo's skeleton uses its own bone names (spec chooses the naming); check that the rig deforms the mesh cleanly."
          : "Compare this revision with the previous one: Tripo's processing can change proportions, UVs and materials. Fix scale, pivot and orientation with blender_refine_model code if needed.",
      timingMs: { total: Math.round(performance.now() - started) },
    };
  },
  toModelOutput: tripoRevisionOutput,
});
