import { parseGlb } from "./glb.ts";

/** Embedded texture inspection without creating a renderer or loading mesh geometry. */
export interface EmbeddedTexture {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  usages: string[];
}

type TextureInfo = { index?: number };
type Material = {
  pbrMetallicRoughness?: { baseColorTexture?: TextureInfo; metallicRoughnessTexture?: TextureInfo };
  normalTexture?: TextureInfo;
  occlusionTexture?: TextureInfo;
  emissiveTexture?: TextureInfo;
};
type Document = {
  images?: Array<{ name?: string; mimeType?: string; bufferView?: number; uri?: string }>;
  bufferViews?: Array<{ buffer?: number; byteOffset?: number; byteLength: number }>;
  textures?: Array<{
    source?: number;
    extensions?: {
      EXT_texture_webp?: { source?: number };
      KHR_texture_basisu?: { source?: number };
    };
  }>;
  materials?: Material[];
};

export function inspectGlbTextures(bytes: Uint8Array): {
  textures: EmbeddedTexture[];
  unsupportedImages: number;
} {
  const parsed = parseGlb(bytes);
  const document = parsed.document as Document;
  const binary = parsed.binary;
  if (!Array.isArray(document.images ?? []))
    throw new Error("The GLB has no valid image manifest.");
  const usages = new Map<number, Set<string>>();
  const record = (info: TextureInfo | undefined, label: string) => {
    if (info?.index === undefined) return;
    const texture = document.textures?.[info.index];
    const source =
      texture?.extensions?.KHR_texture_basisu?.source ??
      texture?.extensions?.EXT_texture_webp?.source ??
      texture?.source;
    if (source === undefined) return;
    let labels = usages.get(source);
    if (!labels) usages.set(source, (labels = new Set()));
    labels.add(label);
  };
  for (const material of document.materials ?? []) {
    record(material.pbrMetallicRoughness?.baseColorTexture, "Color");
    record(material.pbrMetallicRoughness?.metallicRoughnessTexture, "Roughness · metallic");
    record(material.normalTexture, "Normal");
    record(material.occlusionTexture, "Occlusion");
    record(material.emissiveTexture, "Emission");
  }
  const textures: EmbeddedTexture[] = [];
  let unsupportedImages = 0;
  for (const [index, image] of (document.images ?? []).entries()) {
    let data: Uint8Array | undefined;
    let mimeType = image.mimeType;
    if (
      image.bufferView !== undefined &&
      Number.isInteger(image.bufferView) &&
      image.bufferView >= 0
    ) {
      const slice = document.bufferViews?.[image.bufferView];
      if (!slice || (slice.buffer ?? 0) !== 0 || !binary)
        throw new Error("A texture references missing image data.");
      const start = slice.byteOffset ?? 0;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(slice.byteLength) ||
        start < 0 ||
        slice.byteLength < 1 ||
        start > binary.length - slice.byteLength
      )
        throw new Error("A texture extends beyond its GLB buffer.");
      data = binary.subarray(start, start + slice.byteLength);
    } else if (image.uri) {
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(image.uri);
      if (match) {
        mimeType = match[1];
        data = Uint8Array.from(atob(match[2]!), (character) => character.charCodeAt(0));
      }
    }
    if (!data || !["image/png", "image/jpeg", "image/webp"].includes(mimeType ?? "")) {
      unsupportedImages++;
      continue;
    }
    textures.push({
      name: image.name || `Texture ${index + 1}`,
      mimeType: mimeType!,
      bytes: data,
      usages: [...(usages.get(index) ?? [])],
    });
  }
  return { textures, unsupportedImages };
}
