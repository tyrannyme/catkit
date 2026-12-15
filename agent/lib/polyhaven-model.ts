import fs from "node:fs";
import path from "node:path";
import { maxModelBytes } from "../../src/main/glb-check.ts";
import { addModel, addRevision, getPack } from "../../src/main/store.ts";
import { convertModelFile } from "../../src/main/model-convert.ts";
import { selectedRevision } from "../../src/shared/pack.ts";
import type { PolyHavenUse } from "../../src/shared/polyhaven.ts";
import { modelTriangleBudget } from "./blender-preview.ts";
import { currentThreadId } from "./pack-access.ts";
import { downloadPolyHavenModel, type DownloadedModel } from "./polyhaven.ts";
import { inspectTripoRevision } from "./tripo-model.ts";
import { temporaryFolder } from "../../src/main/temporary.ts";

export interface PolyHavenImport {
  packId: string;
  modelId?: string | null | undefined;
  /** Name for a new model; defaults to Poly Haven's name for the asset. */
  name?: string | null | undefined;
  id: string;
  resolution: string;
  userPrompt: string;
  preview: boolean;
  signal?: AbortSignal | undefined;
  /** Replaced by tests, which have no Blender. */
  convert?: typeof convertModelFile;
}

/** What a revision keeps of the download: the same record a texture gets. */
export function polyHavenModelUse(model: DownloadedModel): PolyHavenUse {
  return {
    id: model.id,
    name: model.name,
    type: "models",
    url: model.url,
    authors: model.authors,
    license: model.license,
    resolution: model.resolution,
  };
}

/**
 * Downloads a Poly Haven model, converts its glTF to one GLB in headless Blender (which reads
 * the .bin and textures beside it and embeds them), and saves it as the model's new selected
 * revision with the asset's id, name, URL, authors and licence under `polyhaven`.
 */
export async function importPolyHavenModel(input: PolyHavenImport) {
  const pack = getPack(input.packId);
  if (input.modelId && !pack.models.some((item) => item.id === input.modelId))
    throw new Error("Model not found in this pack. Pass null to create a new model.");
  const downloaded = await downloadPolyHavenModel(input.id, input.resolution, input.signal);

  const directory = temporaryFolder("polyhaven");
  let bytes: Buffer;
  let missingTextures: string[];
  try {
    const output = path.join(directory, "model.glb");
    ({ missingTextures } = await (input.convert ?? convertModelFile)(downloaded.path, output));
    bytes = fs.readFileSync(output);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  // Checked before a new model is added, so a scan too big to save leaves nothing behind.
  if (bytes.length > maxModelBytes)
    throw new Error(
      `${downloaded.name} at ${downloaded.resolution} converts to a ${(bytes.length / 1024 / 1024).toFixed(0)} MB GLB; models must be under 80 MB. Try a lower resolution.`,
    );

  const target = input.modelId ?? addModel(input.packId, input.name?.trim() || downloaded.name).id;
  const note = [
    `Poly Haven ${downloaded.name} · ${downloaded.resolution} · CC0`,
    missingTextures.length ? `missing textures: ${missingTextures.join(", ")}` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const saved = addRevision(input.packId, target, bytes, "import", note, {
    polyhaven: [polyHavenModelUse(downloaded)],
    threadId: currentThreadId(),
  });
  const model = saved.models.find((item) => item.id === target)!;
  const revision = selectedRevision(model)!;

  const inspection = await inspectTripoRevision({
    model: bytes,
    acceptance: model.acceptance,
    triangleBudget: modelTriangleBudget(input.packId, target),
    userPrompt: input.userPrompt,
    preview: input.preview,
    abortSignal: input.signal,
  });
  return {
    modelId: target,
    revisionId: revision.id,
    name: model.name,
    status: model.status,
    revisionCount: model.revisions.length,
    cached: downloaded.cached,
    polyhaven: revision.polyhaven,
    ...(missingTextures.length ? { missingTextures } : {}),
    ...inspection,
    verification: input.preview
      ? "Saved GLB reimported and rendered in Blender (Z-up); target engine not checked. A Poly Haven scan is realistic and high detail: check its triangle count, scale and pivot against the brief."
      : "Saved from Poly Haven's glTF, converted in Blender. Not inspected; run blender_inspect_model to check it.",
    source: `Poly Haven (${downloaded.url}), CC0. Name Poly Haven as the source when showing it.`,
  };
}
