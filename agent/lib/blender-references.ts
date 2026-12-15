import { getPack, readAsset } from "../../src/main/store.ts";

/** Resolve IDs inside this pack only; job code receives disposable local texture paths. */
export function blenderReferences(packId: string, referenceIds: string[]) {
  const pack = getPack(packId);
  const available = [...pack.references, ...pack.models.flatMap((model) => model.references)];
  const result: Record<string, { bytes: Buffer; extension: string }> = {};
  for (const id of referenceIds) {
    const reference = available.find((item) => item.id === id);
    if (!reference) throw new Error(`Reference ${id} does not belong to this pack.`);
    const match = /^data:image\/(png|jpeg|webp);base64,(.+)$/s.exec(
      readAsset(packId, reference.path),
    );
    if (!match) throw new Error(`Reference ${id} is not a supported image.`);
    result[id] = {
      bytes: Buffer.from(match[2]!, "base64"),
      extension: match[1] === "jpeg" ? ".jpg" : `.${match[1]}`,
    };
  }
  return result;
}
