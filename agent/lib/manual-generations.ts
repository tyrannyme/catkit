import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getPack, recordThreadImageCost } from "../../src/main/store.ts";
import { imageModelId } from "../../src/shared/image-models.ts";
import { activeChatThread } from "../../src/shared/chat-threads.ts";
import { generateConceptImage } from "./image-generation.ts";
import { generate3dModelInput, generateTripoModel } from "./tripo-generation.ts";
import { requestCredits } from "../../src/shared/tripo-generation.ts";
import type { GenerationJob } from "../../src/shared/generation-jobs.ts";
import { TripoWaitStopped } from "./tripo.ts";
import { TripoSaveError } from "./tripo-generation.ts";

/**
 * Generations the user starts from the Assets panel and the model view. They run in the
 * engine, beside the tools: the same code, the same keys (which never reach the window),
 * and the same line for Blender, so a manual render waits its turn behind a conversation's
 * job. A job outlives the dialog that started it; the window polls it.
 */

export const imageJobInput = z.object({
  packId: z.string().uuid(),
  modelId: z.string().uuid().nullable().default(null),
  name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(4000),
  imageModel: z.string().refine((value) => imageModelId(value) !== undefined),
  referenceIds: z.array(z.string().uuid()).max(4).default([]),
  aspectRatio: z
    .string()
    .regex(/^\d{1,2}:\d{1,2}$/)
    .nullish(),
  /** The conversation whose usage shows the spend; the pack's open one when omitted. */
  threadId: z.string().min(1).max(120).nullish(),
});

export const modelJobInput = generate3dModelInput.omit({ userPrompt: true, preview: true }).extend({
  threadId: z.string().min(1).max(120).nullish(),
  /** What the request was estimated at, for collecting a task whose cost Tripo doesn't report. */
  estimateCredits: z.number().min(0).max(10_000).nullish(),
});

export type ImageJobInput = z.input<typeof imageJobInput>;
export type ModelJobInput = z.input<typeof modelJobInput>;

const jobs = new Map<string, { job: GenerationJob; abort: AbortController; done: Promise<void> }>();
/** Finished jobs stay readable this long, for a window that was busy or reloaded. */
const retainMs = 30 * 60_000;

function prune(): void {
  const cutoff = Date.now() - retainMs;
  for (const [id, { job }] of jobs)
    if (job.endedAt !== null && job.endedAt < cutoff) jobs.delete(id);
}

function start(
  kind: GenerationJob["kind"],
  packId: string,
  label: string,
  work: (job: GenerationJob, signal: AbortSignal) => Promise<void>,
): GenerationJob {
  prune();
  const abort = new AbortController();
  const job: GenerationJob = {
    id: randomUUID(),
    kind,
    packId,
    label,
    state: "running",
    stage: "Starting",
    progress: null,
    startedAt: Date.now(),
    endedAt: null,
    taskId: null,
    result: null,
    error: null,
    target: null,
    collectable: false,
    collected: false,
    spendError: null,
  };
  const done = work(job, abort.signal)
    .then(() => {
      job.state = "done";
    })
    .catch((cause: unknown) => {
      const stopped = cause instanceof TripoWaitStopped;
      job.state = abort.signal.aborted || stopped ? "cancelled" : "failed";
      if (stopped || cause instanceof TripoSaveError) {
        job.taskId = cause.taskId;
        job.collectable = true;
      }
      job.error = stopped
        ? `${cause.reason === "timeout" ? "Stopped waiting" : "Cancelled"}. Tripo can’t cancel a task, so task ${cause.taskId} may still finish and be charged. Use “Save finished task” once it is done; that costs nothing more.`
        : job.state === "cancelled"
          ? cancelledText(job)
          : cause instanceof Error
            ? cause.message
            : String(cause);
    })
    .finally(() => {
      job.endedAt = Date.now();
    });
  jobs.set(job.id, { job, abort, done });
  return job;
}

/** What a cancel before any result says: never "free" once something may have been sent. */
function cancelledText(job: GenerationJob): string {
  if (job.taskId)
    return `Cancelled. Tripo task ${job.taskId} may still finish and be charged. Use “Save finished task” once it is done; that costs nothing more.`;
  if (job.kind === "image")
    return job.stage === "Drawing"
      ? "Cancelled. OpenRouter may still bill this image; it wasn’t saved."
      : "Cancelled before anything was sent to OpenRouter. Nothing was charged.";
  return "Cancelled before anything was sent to Tripo. Nothing was charged.";
}

/** Records a finished generation's cost in the conversation's usage, like the agent's tool results do. */
function recordSpend(
  job: GenerationJob,
  threadId: string | null | undefined,
  /** Once per generation: a Tripo task is recorded under its own ID, so collecting it later can't count it twice. */
  callId: string,
  spend: { costUsd: number; kind: "image" | "model3d"; credits?: number },
): void {
  try {
    const thread = threadId ?? activeChatThread(getPack(job.packId)).id;
    recordThreadImageCost(job.packId, thread, callId, spend.costUsd, spend.kind, spend.credits);
  } catch (cause) {
    job.spendError = cause instanceof Error ? cause.message : String(cause);
    console.warn("[catkit] Could not record a manual generation's spend:", cause);
  }
}

export function startImageJob(input: ImageJobInput): GenerationJob {
  const request = imageJobInput.parse(input);
  // Fail on a bad pack or model before a job exists.
  const pack = getPack(request.packId);
  if (request.modelId && !pack.models.some((model) => model.id === request.modelId))
    throw new Error("Model not found.");
  return start("image", request.packId, request.name, async (job, signal) => {
    const result = await generateConceptImage({
      packId: request.packId,
      modelId: request.modelId,
      name: request.name,
      prompt: request.prompt,
      imageModel: request.imageModel,
      references: { referenceIds: request.referenceIds, capturePaths: [], modelImages: [] },
      aspectRatio: request.aspectRatio,
      signal,
      origin: "manual",
      onStage: (stage) =>
        (job.stage = { checking: "Checking", generating: "Drawing", saving: "Saving" }[stage]),
    });
    job.result = {
      kind: "image",
      referenceId: result.referenceId,
      path: result.path,
      name: result.name,
      modelId: result.modelId,
      model: result.model,
      costUsd: result.costUsd,
    };
    if (typeof result.costUsd === "number")
      recordSpend(job, request.threadId, `manual-${job.id}`, {
        costUsd: result.costUsd,
        kind: "image",
      });
  });
}

const stageLabels = {
  checking: "Checking",
  uploading: "Uploading images",
  downloading: "Downloading the model",
  saving: "Saving the revision",
  inspecting: "Checking and rendering",
} as const;

export function startModelJob(input: ModelJobInput): GenerationJob {
  const request = modelJobInput.parse(input);
  const { threadId, ...generation } = request;
  const label = request.collectTaskId
    ? "Saving a finished Tripo task"
    : (request.name ??
      getPack(request.packId).models.find((m) => m.id === request.modelId)?.name ??
      "Model");
  const collecting = request.collectTaskId?.trim();
  // A running job that is still waiting on the task will save it itself; a second revision
  // would be a duplicate, and its cost would count twice.
  if (
    collecting &&
    listJobs().some((item) => item.state === "running" && item.taskId === collecting)
  )
    throw new Error(
      "Another generation is still waiting for that Tripo task. It will be saved when it finishes.",
    );
  const started = start("model", request.packId, label, async (job, signal) => {
    const result = await generateTripoModel(
      {
        ...generation,
        userPrompt: `Manual Tripo generation from CatKit's model view${request.prompt ? `: ${request.prompt.slice(0, 200)}` : ""}`,
        preview: true,
      },
      {
        signal,
        origin: "manual",
        collectEstimate: request.estimateCredits,
        // The task is paid for from here on, whether or not saving or the checks finish.
        onCharged: (charge) =>
          recordSpend(job, threadId, `manual-task-${charge.taskId}`, {
            costUsd: charge.costUsd,
            kind: "model3d",
            credits: charge.credits,
          }),
        onStage: (stage) => {
          if ("taskId" in stage) job.taskId = stage.taskId;
          if (stage.stage === "waiting") {
            job.stage = stage.status === "queued" ? "Queued at Tripo" : "Tripo is working";
            job.progress = stage.progress;
          } else {
            job.stage = stageLabels[stage.stage];
            job.progress = null;
          }
        },
      },
    );
    if ("alreadySaved" in result) {
      markCollected(job.taskId ?? result.taskId, job.id);
      job.result = {
        kind: "model",
        modelId: result.modelId,
        revisionId: result.revisionId,
        name: getPack(request.packId).models.find((m) => m.id === result.modelId)?.name ?? "",
        taskId: result.taskId,
        credits: 0,
        creditsEstimated: false,
        costUsd: 0,
        checks: "unavailable",
        checkErrors: [],
        revisionCount: 0,
        alreadySaved: true,
        note: result.note,
      };
      return;
    }
    job.result = {
      kind: "model",
      modelId: result.modelId,
      revisionId: result.revisionId,
      name: result.name,
      taskId: result.taskId,
      credits: result.credits,
      creditsEstimated: result.creditsEstimated,
      costUsd: result.costUsd,
      checks: result.checks.status,
      checkErrors: result.checks.errors.slice(0, 4),
      revisionCount: result.revisionCount,
      alreadySaved: false,
      ...(result.faceLimitNote ? { note: result.faceLimitNote } : {}),
      ...(result.checks.reason ? { checkReason: result.checks.reason } : {}),
    };
    markCollected(result.taskId, job.id);
  });
  started.target = {
    modelId: request.modelId ?? null,
    name: request.name ?? null,
    threadId: threadId ?? null,
    estimateCredits: request.estimateCredits ?? requestCredits(request),
  };
  return started;
}

/** The task is saved: earlier jobs that stopped waiting for it have nothing left to collect. */
function markCollected(taskId: string, except: string): void {
  for (const { job } of jobs.values())
    if (job.id !== except && job.taskId === taskId && job.state !== "done") job.collected = true;
}

export function getJob(id: string): GenerationJob | undefined {
  return jobs.get(id)?.job;
}

/** Waits for a job to end, and throws what went wrong. */
export async function jobEnded(id: string): Promise<{ data: GenerationJob["result"] }> {
  const { job, done } = jobs.get(id)!;
  await done;
  if (job.state !== "done") throw new Error(job.error ?? "The generation failed.");
  return { data: job.result };
}

/** Stops waiting. Tripo can't cancel a running task, so it may still finish and be charged. */
export function cancelJob(id: string): GenerationJob | undefined {
  const entry = jobs.get(id);
  if (entry?.job.state === "running") entry.abort.abort();
  return entry?.job;
}

export function listJobs(packId?: string): GenerationJob[] {
  prune();
  return [...jobs.values()]
    .map((entry) => entry.job)
    .filter((job) => !packId || job.packId === packId);
}

/** For tests: forget every job. */
export function clearJobs(): void {
  jobs.clear();
}
