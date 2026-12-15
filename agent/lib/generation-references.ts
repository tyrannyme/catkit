import { z } from "zod";
import { readAsset, readModelBytes } from "../../src/main/store.ts";
import { selectedRevision, type Pack } from "../../src/shared/pack.ts";
import { renderBlenderPreview } from "./blender-preview.ts";

export const generationReferencesSchema = z.object({
  referenceIds: z.array(z.string().uuid()).max(4).default([]),
  capturePaths: z
    .array(z.string().min(1))
    .max(4)
    .default([])
    .describe("Exact saved capture paths from this pack; use these to convey the scene's style."),
  modelImages: z
    .array(
      z.object({
        modelId: z.string().uuid(),
        view: z
          .enum(["perspective", "front", "side", "back", "left", "top", "bottom"])
          .default("perspective"),
      }),
    )
    .max(4)
    .default([])
    .describe(
      "Automatically render selected GLB revisions as reference images. No screenshot upload step needed. Views use Blender Z-up axes.",
    ),
});

export type GenerationReferences = z.infer<typeof generationReferencesSchema>;

export function generationReferenceCount(input: GenerationReferences): number {
  return input.referenceIds.length + input.capturePaths.length + input.modelImages.length;
}

/** Only registered images and selected model revisions from this pack can leave the app. */
export async function resolveGenerationReferences(
  pack: Pack,
  input: GenerationReferences,
  prompt: string,
  abortSignal?: AbortSignal,
  renderPreview = renderBlenderPreview,
) {
  if (generationReferenceCount(input) > 4)
    throw new Error(
      "Use at most four reference images in total across references, captures, and models.",
    );
  const allReferences = [...pack.references, ...pack.models.flatMap((model) => model.references)];
  // Validate every source before rendering or making a paid request.
  const references = input.referenceIds.map((id) => {
    const reference = allReferences.find((item) => item.id === id);
    if (!reference) throw new Error(`Reference not found in this pack: ${id}`);
    return reference;
  });
  for (const capturePath of input.capturePaths) {
    if (!pack.captures.includes(capturePath))
      throw new Error(`Capture not found in this pack: ${capturePath}`);
  }
  const models = input.modelImages.map(({ modelId, view }) => {
    const model = pack.models.find((item) => item.id === modelId);
    if (!model) throw new Error(`Model not found in this pack: ${modelId}`);
    const revision = selectedRevision(model);
    if (!revision) throw new Error(`Model needs a selected GLB revision: ${model.name}`);
    return { model, revision, view, bytes: readModelBytes(pack.id, model.id) };
  });
  const inputs: Array<{ type: "image_url"; image_url: { url: string } }> = [];
  const sources: Array<Record<string, string>> = [];
  const add = (url: string, source: Record<string, string>) => {
    if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(url))
      throw new Error("Generation references must be PNG, JPEG, or WebP images.");
    inputs.push({ type: "image_url", image_url: { url } });
    sources.push(source);
  };
  for (const reference of references)
    add(readAsset(pack.id, reference.path), {
      type: "reference",
      referenceId: reference.id,
      name: reference.name,
    });
  for (const capturePath of input.capturePaths)
    add(readAsset(pack.id, capturePath), { type: "capture", path: capturePath });
  // Blender is shared. Render sequentially, preserving its user's scene between jobs.
  for (const { model, revision, view, bytes } of models) {
    abortSignal?.throwIfAborted();
    const rendered = await renderPreview({
      model: bytes,
      userPrompt: prompt,
      view,
      ...(abortSignal ? { abortSignal } : {}),
    });
    add(`data:image/png;base64,${rendered.previewBase64}`, {
      type: "model",
      modelId: model.id,
      revisionId: revision.id,
      name: model.name,
      view,
    });
  }
  abortSignal?.throwIfAborted();
  return { inputs, sources };
}
