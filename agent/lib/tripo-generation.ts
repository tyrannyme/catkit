import { z } from "zod";
import { addModel, getPack } from "../../src/main/store.ts";
import {
  defaultTripoModel,
  tripoGenerationModels,
  type TripoProvenance,
} from "../../src/shared/tripo.ts";
import { generationPlan } from "../../src/shared/tripo-generation.ts";
import { effectiveTriangleBudget } from "../../src/shared/triangle-budget.ts";
import { modelTriangleBudget } from "./blender-preview.ts";
import {
  createTripoTask,
  TripoError,
  tripoBalance,
  tripoKey,
  waitForTripoTask,
  type TripoTask,
} from "./tripo.ts";
import {
  fetchTripoModel,
  fetchTripoPreview,
  inspectTripoRevision,
  referenceImage,
  revisionNote,
  saveTripoRevision,
  taskCost,
  uploadReference,
} from "./tripo-model.ts";
import { unavailableChecks } from "./model-checks.ts";
import { worded, type Origin } from "./audience.ts";

const viewNames = ["front", "left", "back", "right"] as const;

export const generate3dModelInput = z.object({
  packId: z.string().uuid(),
  modelId: z
    .string()
    .uuid()
    .nullish()
    .describe(
      "The pack model that receives the GLB as a new selected revision. Null creates a new model named `name` once the GLB has arrived. Never fabricate an ID.",
    ),
  name: z
    .string()
    .min(1)
    .max(120)
    .nullish()
    .describe("Name for the new model when modelId is null."),
  userPrompt: z.string().min(1).describe("The user's request, verbatim."),
  source: z
    .enum(["text", "image", "multiview"])
    .nullish()
    .describe(
      "text: prompt only. image: one pack reference image (referenceId). multiview: 2–4 reference images of the same object as front/left/back/right views (views), the best input when a turnaround sheet exists. Null only with collectTaskId.",
    ),
  prompt: z
    .string()
    .min(1)
    .max(1024)
    .nullish()
    .describe(
      "Source text: shape, material, style and scale, up to 1024 characters. Ignored by image and multiview.",
    ),
  negativePrompt: z.string().max(255).nullish().describe("Source text only: what to avoid."),
  referenceId: z
    .string()
    .uuid()
    .nullish()
    .describe(
      "Source image: the reference image ID. The subject should be clear, on a clean background, unoccluded.",
    ),
  views: z
    .array(z.object({ view: z.enum(viewNames), referenceId: z.string().uuid() }))
    .max(4)
    .nullish()
    .describe(
      "Source multiview: reference images by view. The front view is required, plus at least one more.",
    ),
  collectTaskId: z
    .string()
    .nullish()
    .describe(
      "Save the result of an earlier Tripo task instead of starting one: use it after a timeout or cancellation told you the task ID. It costs nothing new.",
    ),
  model: z
    .enum(tripoGenerationModels)
    .nullish()
    .describe(
      `Tripo model version, default ${defaultTripoModel}: P2 makes game assets with native quad topology, 48–50,000 triangles, for about 110 credits textured. P1-20260311 is the older low-poly model (50–20,000). v3.1-20260211 makes high-detail sculpts (up to 1.5M triangles, 20–30 credits) whose dense triangles need retopology before rigging; choose it only when surface detail matters more than topology.`,
    ),
  texture: z
    .boolean()
    .nullish()
    .describe(
      "Generate textures with PBR maps (default true). False gives bare geometry, which is cheaper.",
    ),
  textureQuality: z
    .enum(["standard", "detailed", "extreme"])
    .nullish()
    .describe("Texture detail; detailed and extreme (8K) cost more. Needs v3.0 or later."),
  detailedGeometry: z
    .boolean()
    .nullish()
    .describe("Ultra geometry detail (+20 credits). H series v3.0 and later only."),
  faceLimit: z
    .number()
    .int()
    .positive()
    .nullish()
    .describe(
      "Triangle limit. Omitted: the model's triangle budget (its own, else the pack's, else 25,000; pack_context shows it), held within the Tripo model's range, since Tripo's own default can exceed a million triangles. Raise it on purpose for a detailed hero asset, within P1 50–20,000; P2 48–50,000; smartLowPoly 500–20,000; v3.1 up to 1,500,000.",
    ),
  smartLowPoly: z
    .boolean()
    .nullish()
    .describe(
      "Hand-crafted-style clean low-poly (+10 credits) for an H series model (v3.0 or later, so set model): simple subjects only; complex ones can fail. P series models already make clean low-poly.",
    ),
  autoSize: z.boolean().nullish().describe("Scale to real-world meters (default false)."),
  alignToImage: z
    .boolean()
    .nullish()
    .describe("Image and multiview: orient the model to the input image's viewpoint."),
  modelSeed: z
    .number()
    .int()
    .nullish()
    .describe("Repeat a geometry. Same seed and input give the same mesh."),
  textureSeed: z
    .number()
    .int()
    .nullish()
    .describe("Vary only the texture over the same geometry (keep modelSeed)."),
  timeoutSeconds: z
    .number()
    .int()
    .min(30)
    .max(1800)
    .nullish()
    .describe(
      "How long to wait for Tripo (default 600). Generation usually takes one to three minutes.",
    ),
  preview: z
    .boolean()
    .nullish()
    .describe(
      "Inspect the saved GLB in Blender for the automatic checks and a render (default true). Falls back to Tripo's own render when Blender isn't running.",
    ),
});

type Input = z.infer<typeof generate3dModelInput>;

/** Where a generation is in its run, for whoever is waiting on it. */
export type GenerationStage =
  | { stage: "checking" }
  | { stage: "uploading" }
  | { stage: "waiting"; taskId: string; status: string; progress: number }
  | { stage: "downloading"; taskId: string }
  | { stage: "saving"; taskId: string }
  | { stage: "inspecting"; taskId: string };

/** What a finished task cost, known as soon as Tripo reports it and before the result is saved. */
export type TripoCharge = { taskId: string; credits: number; costUsd: number; estimated: boolean };

export type GenerateTripoOptions = {
  /** Cancelling stops waiting for Tripo. Once the task has succeeded it only stops the checks. */
  signal?: AbortSignal | undefined;
  /** Who asked: a manual generation marks its revision, so the pack tells the agent it was the user's, and its errors are worded for the user. */
  origin?: Origin;
  onStage?: (stage: GenerationStage) => void;
  /** Called once, when the task has succeeded and its cost is known, so spend is recorded even if saving or checking fails. */
  onCharged?: (charge: TripoCharge) => void;
  /** Credits the original request was estimated at, for a collected task whose cost Tripo didn't report. */
  collectEstimate?: number | null | undefined;
};

/** The task finished and was charged, but saving its result failed: collecting it later costs nothing more. */
export class TripoSaveError extends Error {
  readonly taskId: string;
  constructor(taskId: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TripoSaveError";
    this.taskId = taskId;
  }
}

/** Options that differ from Tripo's defaults, kept on the revision so the task can be rerun. */
function nonDefaultOptions(input: Input, p: ReturnType<typeof generationPlan>) {
  const options: Record<string, string | number | boolean> = {};
  if (!p.texture) options.texture = false;
  if (p.quality !== "standard") options.textureQuality = p.quality;
  if (input.detailedGeometry) options.detailedGeometry = true;
  options.faceLimit = p.faceLimit;
  if (input.smartLowPoly) options.smartLowPoly = true;
  if (input.autoSize) options.autoSize = true;
  if (input.alignToImage) options.alignToImage = true;
  if (input.modelSeed != null) options.modelSeed = input.modelSeed;
  if (input.textureSeed != null) options.textureSeed = input.textureSeed;
  return options;
}

/** Throws unless the Tripo account holds `estimate` credits. A failed read leaves the check to the task. */
export async function requireTripoCredits(
  estimate: number,
  signal?: AbortSignal,
  origin: Origin = "agent",
) {
  await tripoBalance(signal).then(
    ({ balance }) => {
      if (balance < estimate)
        throw new Error(
          `The Tripo account has ${balance} credits but this needs about ${estimate}. ${worded(origin, "Ask the user to add credits.", "Add credits at the Tripo console, then try again.")}`,
        );
    },
    (cause: unknown) => {
      // A rejected key should stop here; any other failure leaves the check to the task itself.
      if (
        cause instanceof TripoError &&
        (cause.status === 401 || cause.code === 2 || cause.code === 1002)
      )
        throw cause;
    },
  );
}

/**
 * Generates a model with Tripo and saves it as a revision: the one implementation behind
 * the agent's generate_3d_model tool and the Generate with Tripo dialog. It validates and
 * prices before anything is paid, waits for the task, grounds and saves the GLB with its
 * provenance, and runs the automatic checks and render. Cancelling only stops the wait.
 */
export async function generateTripoModel(input: Input, options: GenerateTripoOptions = {}) {
  const { signal, origin = "agent" } = options;
  const stage = (next: GenerationStage) => options.onStage?.(next);
  const started = performance.now();
  const pack = getPack(input.packId);
  const target = input.modelId ? pack.models.find((item) => item.id === input.modelId) : undefined;
  if (input.modelId && !target)
    throw new Error(
      worded(
        origin,
        "Model not found. Use plan_model to add one, or send modelId: null with a name.",
        "That model no longer exists in this pack.",
      ),
    );
  if (!input.modelId && !input.name?.trim())
    throw new Error(
      worded(
        origin,
        "Name the new model, or send the modelId of an existing one.",
        "Name the new model.",
      ),
    );

  let task: TripoTask;
  let provenance: Omit<TripoProvenance, "createdAt" | "taskId" | "type" | "credits" | "usd">;
  let estimate = options.collectEstimate ?? 0;
  let referenceIds: string[] = [];
  let version: string | undefined;
  let faceLimitNote: string | undefined;
  if (input.collectTaskId) {
    const taskId = input.collectTaskId.trim();
    for (const model of pack.models) {
      const saved = model.revisions.find((item) => item.tripo?.taskId === taskId);
      if (saved)
        return {
          modelId: model.id,
          revisionId: saved.id,
          taskId,
          alreadySaved: true as const,
          note: `Tripo task ${taskId} is already saved as revision ${model.revisions.indexOf(saved) + 1} of ${model.name}; nothing was fetched or charged.`,
        };
    }
    task = await waitForTripoTask(taskId, {
      signal,
      timeoutMs: (input.timeoutSeconds ?? 600) * 1000,
      onProgress: (polled) =>
        stage({ stage: "waiting", taskId, status: polled.status, progress: polled.progress }),
    });
    provenance = {
      inputs: {},
      options: { collected: true, ...(origin === "manual" ? { manual: true } : {}) },
    };
  } else {
    stage({ stage: "checking" });
    const p = generationPlan(input, effectiveTriangleBudget(pack, target));
    faceLimitNote = p.note;
    estimate = p.estimate;
    version = p.model;
    tripoKey();
    // Everything is validated, and every image read, before a paid request leaves the app.
    const images =
      p.plan.source === "image"
        ? [{ view: "front", id: input.referenceId! }]
        : p.plan.source === "multiview"
          ? input.views!.map(({ view, referenceId }) => ({ view, id: referenceId }))
          : [];
    for (const image of images) referenceImage(pack, image.id);
    await requireTripoCredits(p.estimate, signal, origin);
    stage({ stage: "uploading" });
    const uploaded = new Map<string, string>();
    for (const image of images)
      uploaded.set(image.id, (await uploadReference(pack, image.id, signal)).token);
    const common: Record<string, unknown> = {
      model: p.model,
      ...(p.texture ? {} : { texture: false, pbr: false }),
      ...(p.texture && p.quality !== "standard" ? { texture_quality: p.quality } : {}),
      ...(input.detailedGeometry ? { geometry_quality: "detailed" } : {}),
      face_limit: p.faceLimit,
      ...(input.smartLowPoly ? { smart_low_poly: true } : {}),
      ...(input.autoSize ? { auto_size: true } : {}),
      ...(input.modelSeed != null ? { model_seed: input.modelSeed } : {}),
      ...(input.textureSeed != null ? { texture_seed: input.textureSeed } : {}),
    };
    const align = input.alignToImage ? { orientation: "align_image" } : {};
    let route: string;
    let body: Record<string, unknown>;
    if (p.plan.source === "text") {
      route = "/generation/text-to-model";
      body = {
        prompt: input.prompt,
        ...(input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}),
        ...common,
      };
    } else if (p.plan.source === "image") {
      route = "/generation/image-to-model";
      body = { input: uploaded.get(input.referenceId!), ...align, ...common };
    } else {
      route = "/generation/multiview-to-model";
      body = {
        inputs: input.views!.map(({ view, referenceId }) => ({
          [view]: uploaded.get(referenceId),
        })),
        ...align,
        ...common,
      };
    }
    // A request that has left may already be charged: it is sent without the signal, and
    // the wait below handles a cancel, since it reports the task's ID.
    signal?.throwIfAborted();
    const taskId = await createTripoTask(route, body);
    stage({ stage: "waiting", taskId, status: "queued", progress: 0 });
    task = await waitForTripoTask(taskId, {
      signal,
      timeoutMs: (input.timeoutSeconds ?? 600) * 1000,
      onProgress: (polled) =>
        stage({ stage: "waiting", taskId, status: polled.status, progress: polled.progress }),
    });
    referenceIds = [...new Set(images.map((image) => image.id))];
    provenance = {
      modelVersion: p.model,
      inputs: {
        ...(p.plan.source === "text" ? { prompt: input.prompt! } : {}),
        ...(input.negativePrompt ? { negativePrompt: input.negativePrompt } : {}),
        ...(referenceIds.length ? { referenceIds } : {}),
        ...(p.plan.source === "multiview"
          ? { views: Object.fromEntries(input.views!.map((v) => [v.view, v.referenceId])) }
          : {}),
      },
      options: {
        ...nonDefaultOptions(input, p),
        ...(origin === "manual" ? { manual: true } : {}),
      },
    };
  }
  const tripoMs = Math.round(performance.now() - started);

  // The task is finished and charged from here on; a failure below names how to get it back.
  const cost = taskCost([task], estimate);
  options.onCharged?.({ taskId: task.taskId, ...cost, credits: cost.credits });
  let saved: ReturnType<typeof saveTripoRevision>;
  let tripoPreview: Awaited<ReturnType<typeof fetchTripoPreview>>;
  let bytes: Buffer;
  let convertedFrom: "fbx" | undefined;
  try {
    stage({ stage: "downloading", taskId: task.taskId });
    // The result is paid for: cancelling from here on stops only the checks.
    ({ bytes, convertedFrom } = await fetchTripoModel(task));
    tripoPreview = await fetchTripoPreview(task);
    stage({ stage: "saving", taskId: task.taskId });
    const modelId = target?.id ?? addModel(input.packId, input.name!.trim(), input.prompt ?? "").id;
    saved = saveTripoRevision({
      packId: input.packId,
      modelId,
      bytes,
      task,
      provenance,
      credits: cost.credits,
      referenceIds,
      note: [
        revisionNote(
          task.type ||
            (input.source === "text"
              ? "text_to_model"
              : input.source === "multiview"
                ? "multiview_to_model"
                : "image_to_model"),
          version,
          cost.credits,
          input.prompt ? input.prompt.slice(0, 80) : undefined,
        ),
        origin === "manual" ? "manual" : undefined,
      ]
        .filter(Boolean)
        .join(" · "),
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new TripoSaveError(
      task.taskId,
      `Tripo finished task ${task.taskId} (${cost.credits} credits${cost.estimated ? ", estimated" : ""}), but it could not be saved: ${detail} Nothing was saved; ${worded(origin, `retry with collectTaskId: "${task.taskId}" instead of generating again.`, "use Save finished task to collect it without paying again.")}`,
      { cause },
    );
  }
  stage({ stage: "inspecting", taskId: task.taskId });
  const inspect = (preview: boolean, abortSignal?: AbortSignal) =>
    inspectTripoRevision({
      model: bytes,
      acceptance: saved.model.acceptance,
      triangleBudget: modelTriangleBudget(input.packId, saved.model.id),
      userPrompt: input.userPrompt,
      preview,
      tripoPreview: tripoPreview,
      abortSignal,
    });
  let inspection: Awaited<ReturnType<typeof inspect>>;
  try {
    inspection = await inspect(input.preview ?? true, signal);
  } catch (cause) {
    if (!signal?.aborted) throw cause;
    // Cancelled while the checks waited for Blender: the revision is saved and paid for, so
    // it is kept and shown, with the checks left undone.
    inspection = {
      ...(await inspect(false)),
      checks: unavailableChecks(
        origin === "manual"
          ? "Cancelled before the checks ran. Run them from the model when Blender is free."
          : "Cancelled before the checks ran. Run blender_inspect_model to run them.",
      ),
    };
  }
  return {
    modelId: saved.model.id,
    revisionId: saved.revision.id,
    name: saved.model.name,
    taskId: task.taskId,
    tripoType: task.type || undefined,
    modelVersion: version,
    credits: cost.credits,
    creditsEstimated: cost.estimated,
    costUsd: cost.costUsd,
    status: saved.model.status,
    revisionCount: saved.model.revisions.length,
    ...(convertedFrom ? { convertedFrom } : {}),
    ...(faceLimitNote ? { faceLimitNote } : {}),
    ...inspection,
    timingMs: { tripo: tripoMs, total: Math.round(performance.now() - started) },
  };
}
