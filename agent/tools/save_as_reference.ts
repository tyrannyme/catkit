import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { addModelReference, addReference, getPack, readAsset } from "../../src/main/store.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Save an image the user pasted in chat (`pastedImages` in `<catkit-context>`), a capture or an annotated view as a pack reference, or a model's reference with `modelId`. Pasted images are not references until saved: save one when it is lasting visual direction for the pack or a model (a style, a character, a material), not when it only illustrates the current message.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    path: z.string().min(1).describe("Exact path of the pasted image, capture or annotated view."),
    name: z.string().min(1).max(120).describe("Short name, such as 'Knight helmet, side view'."),
    note: z
      .string()
      .max(2000)
      .nullish()
      .describe("What it shows and what to take from it; null for none."),
    modelId: z.string().uuid().nullish().describe("The model it belongs to; null for the pack."),
  }),
  execute({ packId, path, name, note, modelId }) {
    writablePack(packId);
    const pack = getPack(packId);
    if (![...(pack.chatImages ?? []), ...pack.captures, ...(pack.annotations ?? [])].includes(path))
      throw new Error(
        "Image not found among this pack's pasted images, captures or annotated views.",
      );
    const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s.exec(readAsset(packId, path));
    if (!match) throw new Error("The image is not a PNG, JPEG or WebP.");
    const [, mime, base64] = match as unknown as [string, string, string];
    const text = note?.trim() ?? "";
    const updated = modelId
      ? addModelReference(packId, modelId, name, base64, mime, text)
      : addReference(packId, name, base64, mime, text);
    const saved = (
      modelId ? updated.models.find((item) => item.id === modelId)?.references : updated.references
    )?.at(-1);
    if (!saved) throw new Error("Could not save the reference.");
    return { referenceId: saved.id, path: saved.path, name: saved.name, modelId: modelId ?? null };
  },
});
