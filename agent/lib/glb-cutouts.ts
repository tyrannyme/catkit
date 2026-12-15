import { parseGlb } from "../../src/shared/glb.ts";
import { decodePng } from "./glb-palette.ts";

/**
 * A material that cuts out or blends with alpha, as the automatic checks judge it:
 * how it exports and how much of its colour texture the alpha leaves.
 */
export type CutoutMaterial = {
  name: string;
  alphaMode: "MASK" | "BLEND";
  doubleSided: boolean;
  /** The texel alpha at or above which a MASK material shows (glTF's default is 0.5). */
  cutoff: number;
  /** Shares of the colour texture's texels cut away (alpha under the cutoff) and shown. */
  hidden?: number;
  shown?: number;
  /** Share of texels nearly fully transparent or fully opaque: a cut-out picture, not glass. */
  hard?: number;
  /** No colour texture: the factor's alpha alone decides. */
  untextured?: true;
};

type Document = {
  materials?: Array<{
    name?: string;
    alphaMode?: string;
    alphaCutoff?: number;
    doubleSided?: boolean;
    pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: { index?: number } };
  }>;
  textures?: Array<{ source?: number }>;
  images?: Array<{ bufferView?: number; mimeType?: string }>;
  bufferViews?: Array<{ byteOffset?: number; byteLength?: number }>;
};

/** Every MASK or BLEND material in a GLB, with what its texture's alpha leaves showing. */
export function glbCutouts(bytes: Uint8Array): CutoutMaterial[] {
  let document: Document;
  let binary: Uint8Array | undefined;
  try {
    ({ document, binary } = parseGlb(bytes) as { document: Document; binary?: Uint8Array });
  } catch {
    return [];
  }
  const out: CutoutMaterial[] = [];
  for (const [index, material] of (document.materials ?? []).entries()) {
    const alphaMode = material.alphaMode;
    if (alphaMode !== "MASK" && alphaMode !== "BLEND") continue;
    const cutoff = material.alphaCutoff ?? 0.5;
    const factor = material.pbrMetallicRoughness?.baseColorFactor?.[3] ?? 1;
    const item: CutoutMaterial = {
      name: material.name ?? `material ${index}`,
      alphaMode,
      doubleSided: material.doubleSided === true,
      cutoff,
    };
    const source =
      document.textures?.[material.pbrMetallicRoughness?.baseColorTexture?.index ?? -1]?.source;
    const image = source === undefined ? undefined : document.images?.[source];
    if (!image) {
      const shows = factor >= cutoff;
      out.push({ ...item, untextured: true, hidden: shows ? 0 : 1, shown: shows ? 1 : 0 });
      continue;
    }
    const view = document.bufferViews?.[image.bufferView ?? -1];
    if (!binary || !view) {
      out.push(item);
      continue;
    }
    const start = view.byteOffset ?? 0;
    const data = binary.subarray(start, start + (view.byteLength ?? 0));
    if (image.mimeType === "image/jpeg") {
      // JPEG has no alpha: every texel shows.
      out.push({
        ...item,
        hidden: factor >= cutoff ? 0 : 1,
        shown: factor >= cutoff ? 1 : 0,
        hard: 1,
      });
      continue;
    }
    try {
      const { rgba } = decodePng(data);
      const texels = rgba.length / 4;
      let hidden = 0;
      let hard = 0;
      for (let at = 3; at < rgba.length; at += 4) {
        const alpha = (rgba[at]! / 255) * factor;
        if (alpha < cutoff) hidden++;
        if (alpha <= 0.1 || alpha >= 0.9) hard++;
      }
      out.push({
        ...item,
        hidden: hidden / texels,
        shown: 1 - hidden / texels,
        hard: hard / texels,
      });
    } catch {
      out.push(item);
    }
  }
  return out;
}
