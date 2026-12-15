import fs from "node:fs";
import path from "node:path";
import { toolOutput, toolOutputPart } from "eve/tools";
import { groundGlb } from "../../src/shared/glb-ground.ts";
import { addRevision, readAssetBytes, readModelBytes } from "../../src/main/store.ts";
import { convertModelFile } from "../../src/main/model-convert.ts";
import {
  selectedRevision,
  type ModelRevision,
  type Pack,
  type PackModel,
} from "../../src/shared/pack.ts";
import {
  creditsToUsd,
  formatCredits,
  tripoTaskLabels,
  type TripoProvenance,
} from "../../src/shared/tripo.ts";
import { exportedGlbSummary, renderBlenderPreview } from "./blender-preview.ts";
import { inspectGlbValidation } from "./glb-validation.ts";
import { currentThreadId } from "./pack-access.ts";
import type { TriangleBudget } from "../../src/shared/triangle-budget.ts";
import {
  checksNext,
  evaluateChecks,
  unavailableChecks,
  type Finding,
  type ModelChecks,
} from "./model-checks.ts";
import {
  downloadTripoFile,
  maxTripoImageBytes,
  maxTripoModelBytes,
  sniffModelFormat,
  TripoError,
  uploadTripoFile,
  type TripoTask,
} from "./tripo.ts";
import { temporaryFolder } from "../../src/main/temporary.ts";

export type ImageFormat = "png" | "jpeg" | "webp";

function imageFormat(bytes: Uint8Array): ImageFormat | undefined {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP")
    return "webp";
  return undefined;
}

/** A pack or model reference image's bytes, checked against what Tripo accepts. */
export function referenceImage(pack: Pack, referenceId: string) {
  const reference = [...pack.references, ...pack.models.flatMap((model) => model.references)].find(
    (item) => item.id === referenceId,
  );
  if (!reference) throw new Error(`Reference not found in this pack: ${referenceId}`);
  const bytes = readAssetBytes(pack.id, reference.path);
  const format = imageFormat(bytes);
  if (!format) throw new Error(`${reference.name} must be a PNG, JPEG or WebP image for Tripo.`);
  if (bytes.length > maxTripoImageBytes)
    throw new Error(`${reference.name} is over Tripo's 20 MB image limit.`);
  return { reference, bytes, format };
}

export type UploadedImage = { referenceId: string; name: string; token: string };

export async function uploadReference(
  pack: Pack,
  referenceId: string,
  signal?: AbortSignal,
): Promise<UploadedImage> {
  const { reference, bytes, format } = referenceImage(pack, referenceId);
  return {
    referenceId,
    name: reference.name,
    token: await uploadTripoFile(bytes, format, signal),
  };
}

/** What a task's model input is: the Tripo task of a revision it came from, or the revision's own GLB. */
export async function processingInput(
  packId: string,
  model: PackModel,
  revision: ModelRevision,
  signal?: AbortSignal,
): Promise<{ input: string; sourceTaskId?: string; uploaded: boolean }> {
  if (revision.tripo?.taskId)
    return { input: revision.tripo.taskId, sourceTaskId: revision.tripo.taskId, uploaded: false };
  return {
    input: await uploadTripoFile(readModelBytes(packId, model.id, revision.id), "glb", signal),
    uploaded: true,
  };
}

/** Uploads a revision's GLB, for when Tripo no longer knows the task a revision came from. */
export async function uploadRevision(
  packId: string,
  model: PackModel,
  revision: ModelRevision,
  signal?: AbortSignal,
): Promise<string> {
  return uploadTripoFile(readModelBytes(packId, model.id, revision.id), "glb", signal);
}

/** Credits the finished task(s) cost, or the estimate when Tripo reported none. */
export function taskCost(tasks: TripoTask[], estimate: number) {
  const reported = tasks.map((task) => task.credits);
  const known = reported.every((credits) => credits !== undefined);
  const credits = known
    ? Math.round(reported.reduce<number>((sum, item) => sum + (item ?? 0), 0) * 100) / 100
    : estimate;
  return { credits, costUsd: creditsToUsd(credits), estimated: !known };
}

/**
 * Downloads a finished task's model as a GLB. A quad mesh comes from Tripo as FBX, which
 * headless Blender converts (glTF holds triangles only, so the quads are triangulated).
 */
export async function fetchTripoModel(
  task: TripoTask,
  signal?: AbortSignal,
): Promise<{ bytes: Buffer; convertedFrom?: "fbx" }> {
  if (!task.modelUrl)
    throw new TripoError(
      `Tripo task ${task.taskId} finished without a model file. It was charged; collect it again later with its task ID, or contact Tripo support with that ID.`,
    );
  const bytes = await downloadTripoFile(task.modelUrl, { maxBytes: maxTripoModelBytes, signal });
  const format = sniffModelFormat(bytes);
  if (format === "glb") return { bytes: grounded(bytes) };
  if (format === "fbx") {
    const directory = temporaryFolder("tripo");
    try {
      const input = path.join(directory, "model.fbx");
      const output = path.join(directory, "model.glb");
      fs.writeFileSync(input, bytes);
      await convertModelFile(input, output);
      return { bytes: grounded(fs.readFileSync(output)), convertedFrom: "fbx" };
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
  throw new TripoError(
    format === "gltf-json"
      ? `Tripo returned a glTF with separate files, which CatKit can't import (task ${task.taskId}). Ask for a GLB instead.`
      : `Tripo returned a model file CatKit can't read (task ${task.taskId}).`,
  );
}

/** Tripo centres models on the origin; a pack model's pivot is at its base. */
const grounded = (bytes: Uint8Array) => Buffer.from(groundGlb(bytes).bytes);

/** Tripo's own render of the result: a free preview that needs no Blender. */
export async function fetchTripoPreview(task: TripoTask, signal?: AbortSignal) {
  if (!task.renderedImageUrl) return undefined;
  try {
    const bytes = await downloadTripoFile(task.renderedImageUrl, {
      maxBytes: 8 * 1024 * 1024,
      signal,
      timeoutMs: 30_000,
    });
    const format = imageFormat(bytes);
    return format ? { base64: bytes.toString("base64"), mediaType: `image/${format}` } : undefined;
  } catch {
    // The model is what matters; a missing preview must not hide it.
    signal?.throwIfAborted();
    return undefined;
  }
}

export type InspectedRevision = {
  exported: ReturnType<typeof exportedGlbSummary>;
  validation: Awaited<ReturnType<typeof inspectGlbValidation>>;
  checks: ModelChecks & { next?: string };
  previewBase64?: string;
  previewMediaType?: string;
  previewSource?: "blender" | "tripo";
  verification: string;
};

/**
 * The saved GLB's size, validation and, with Blender connected, its automatic checks
 * (scale, pivot, triangle budget, acceptance) and a render. Without Blender the
 * checks wait for blender_inspect_model or the ready review, and Tripo's render stands in.
 */
export async function inspectTripoRevision(options: {
  model: Buffer;
  acceptance?: PackModel["acceptance"];
  triangleBudget?: TriangleBudget | undefined;
  userPrompt: string;
  preview: boolean;
  tripoPreview?: { base64: string; mediaType: string } | undefined;
  abortSignal?: AbortSignal | undefined;
  render?: typeof renderBlenderPreview;
}): Promise<InspectedRevision> {
  const validation = await inspectGlbValidation(options.model);
  const exported = exportedGlbSummary(options.model);
  const fallback = options.tripoPreview
    ? {
        previewBase64: options.tripoPreview.base64,
        previewMediaType: options.tripoPreview.mediaType,
        previewSource: "tripo" as const,
      }
    : {};
  if (!options.preview)
    return {
      exported,
      validation,
      checks: unavailableChecks(
        "Not run: the Blender inspection was skipped. Run blender_inspect_model with view review, or set ready, to run them.",
      ),
      verification:
        "Saved from Tripo's output. Not inspected in Blender; the image is Tripo's own render, not CatKit's.",
      ...fallback,
    };
  try {
    const rendered = await (options.render ?? renderBlenderPreview)({
      model: options.model,
      userPrompt: options.userPrompt,
      checks: true,
      abortSignal: options.abortSignal,
    });
    const places: Finding[] = [];
    const checks = rendered.checkFacts
      ? evaluateChecks(
          rendered.checkFacts,
          validation,
          options.acceptance,
          options.triangleBudget,
          undefined,
          options.model,
          places,
        )
      : unavailableChecks("Blender returned no check measurements.");
    const next = checksNext(checks, places);
    return {
      exported,
      validation,
      checks: { ...checks, ...(next && { next }) },
      previewBase64: rendered.previewBase64,
      previewMediaType: "image/png",
      previewSource: "blender",
      verification:
        "Saved GLB reimported and rendered in Blender (Z-up); target engine not checked. Tripo output is a starting point: check proportions, orientation, pivot and scale against the brief.",
    };
  } catch (cause) {
    options.abortSignal?.throwIfAborted();
    return {
      exported,
      validation,
      checks: unavailableChecks(
        `Blender could not inspect it: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
      verification:
        "Saved, but not inspected in Blender (it may not be running). The image, if any, is Tripo's own render.",
      ...fallback,
    };
  }
}

export type TripoSave = {
  packId: string;
  modelId: string;
  bytes: Buffer;
  task: TripoTask;
  provenance: Omit<TripoProvenance, "createdAt" | "taskId" | "type" | "credits" | "usd"> & {
    type?: string;
  };
  credits: number;
  parentRevisionId?: string | undefined;
  referenceIds?: string[];
  note: string;
};

/** Saves the GLB as the model's new selected revision, with the Tripo task that made it. */
export function saveTripoRevision(save: TripoSave) {
  const type = save.provenance.type || save.task.type || "unknown";
  const pack = addRevision(save.packId, save.modelId, save.bytes, "tripo", save.note, {
    ...(save.parentRevisionId ? { parentRevisionId: save.parentRevisionId } : {}),
    ...(save.referenceIds?.length ? { referenceIds: save.referenceIds } : {}),
    tripo: {
      ...save.provenance,
      taskId: save.task.taskId,
      type,
      credits: save.credits,
      usd: creditsToUsd(save.credits),
      createdAt: new Date().toISOString(),
    },
    threadId: currentThreadId(),
  });
  const model = pack.models.find((item) => item.id === save.modelId)!;
  return { pack, model, revision: selectedRevision(model)! };
}

export const revisionNote = (
  type: string,
  version: string | undefined,
  credits: number,
  detail?: string,
) =>
  [`Tripo ${tripoTaskLabels[type] ?? type}`, version, formatCredits(credits), detail]
    .filter(Boolean)
    .join(" · ");

/** The tool result text with the preview image, the way the Blender tools return theirs. */
export function tripoRevisionOutput(result: {
  previewBase64?: string | undefined;
  previewMediaType?: string | undefined;
  [key: string]: unknown;
}) {
  const { previewBase64, previewMediaType, ...metadata } = result;
  return toolOutput.content([
    toolOutputPart.text(JSON.stringify(metadata)),
    ...(previewBase64
      ? [toolOutputPart.file(previewBase64, { mediaType: previewMediaType ?? "image/png" })]
      : []),
  ]);
}
