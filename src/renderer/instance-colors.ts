import * as THREE from "three";
import { isCardMaterial } from "../shared/glb-complexity.ts";
import {
  atlasSwatches,
  hexOf,
  paintSwatch,
  swatchName,
  swatchTones,
  type InstanceColors,
  type Pixels,
  type Swatch,
} from "../shared/instance-colors.ts";
import type { ProjectPalette } from "../shared/project-palette.ts";

/**
 * Shows one placed copy's colour overrides on materials it owns, so its model and
 * other copies are unaffected. A palette swatch is repainted in a copy of the atlas;
 * copies with the same swatches share that texture. Anything else changes the
 * material's colour; for a textured material the colour is scaled so the texture's
 * average comes out as the requested colour.
 */

type Colored = THREE.Material & { color: THREE.Color; map: THREE.Texture | null };
const originals = new WeakMap<THREE.Material, { color: THREE.Color; map: THREE.Texture | null }>();
const applied = new WeakMap<THREE.Object3D, string>();
const pixelCache = new WeakMap<THREE.Texture, Pixels | null>();
const swatchCache = new WeakMap<THREE.Texture, Swatch[] | null>();
/** Each texture's plain average and, for cards, its average weighted by alpha. */
const meanCache = new WeakMap<THREE.Texture, Map<boolean, THREE.Color | null>>();
const shared = new Map<string, { texture: THREE.Texture; users: number }>();
const sharedKeys = new WeakMap<THREE.Texture, string>();

function pixels(texture: THREE.Texture): Pixels | null {
  if (pixelCache.has(texture)) return pixelCache.get(texture)!;
  let result: Pixels | null = null;
  const image = texture.image as { width?: number; height?: number; data?: unknown } | null;
  try {
    if (image?.width && image.height) {
      if (image.data instanceof Uint8Array || image.data instanceof Uint8ClampedArray) {
        if (image.data.length === image.width * image.height * 4)
          result = { width: image.width, height: image.height, data: image.data };
      } else {
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        context.drawImage(image as CanvasImageSource, 0, 0);
        result = {
          width: image.width,
          height: image.height,
          data: context.getImageData(0, 0, image.width, image.height).data,
        };
      }
    }
  } catch {
    // An image this can't read is left as it is.
  }
  pixelCache.set(texture, result);
  return result;
}

function swatchesOf(texture: THREE.Texture): Swatch[] | null {
  if (!swatchCache.has(texture)) {
    const image = pixels(texture);
    swatchCache.set(texture, image && atlasSwatches(image));
  }
  return swatchCache.get(texture)!;
}

/**
 * A texture's average colour in linear light, as the shader sees it. For cards it is
 * weighted by alpha, so a cutout's leaves come out as the colour, not the texels cut away.
 */
function meanOf(texture: THREE.Texture, cards: boolean): THREE.Color | null {
  const means = meanCache.get(texture) ?? new Map<boolean, THREE.Color | null>();
  meanCache.set(texture, means);
  if (!means.has(cards)) {
    const image = pixels(texture);
    let mean: THREE.Color | null = null;
    if (image) {
      const sum = [0, 0, 0];
      let count = 0;
      const color = new THREE.Color();
      for (let at = 0; at < image.data.length; at += 4) {
        const weight = cards ? image.data[at + 3]! / 255 : 1;
        color.setRGB(image.data[at]! / 255, image.data[at + 1]! / 255, image.data[at + 2]! / 255);
        if (texture.colorSpace === THREE.SRGBColorSpace) color.convertSRGBToLinear();
        sum[0]! += color.r * weight;
        sum[1]! += color.g * weight;
        sum[2]! += color.b * weight;
        count += weight;
      }
      if (count) mean = new THREE.Color(sum[0]! / count, sum[1]! / count, sum[2]! / count);
    }
    means.set(cards, mean);
  }
  return means.get(cards)!;
}

function acquire(
  source: THREE.Texture,
  changes: { swatch: Swatch; tones: ReturnType<typeof swatchTones> }[],
) {
  const key = `${source.uuid}|${changes
    .map(
      ({ swatch, tones }) =>
        `${swatch.column}:${hexOf(tones.shadow)}${hexOf(tones.color)}${hexOf(tones.highlight)}`,
    )
    .join(",")}`;
  let entry = shared.get(key);
  if (!entry) {
    const original = pixels(source)!;
    const image = { ...original, data: new Uint8Array(original.data) };
    for (const { swatch, tones } of changes) paintSwatch(image, swatch, tones);
    // The atlas's sampling and colour space, with pixels of its own.
    const texture = new THREE.DataTexture().copy(source as THREE.DataTexture);
    texture.source = new THREE.TextureSource(image);
    texture.needsUpdate = true;
    entry = { texture, users: 0 };
    shared.set(key, entry);
    sharedKeys.set(texture, key);
  }
  entry.users++;
  return entry.texture;
}

function release(texture: THREE.Texture | null) {
  const key = texture && sharedKeys.get(texture);
  const entry = key && shared.get(key);
  if (!entry || --entry.users > 0) return;
  shared.delete(key);
  entry.texture.dispose();
}

function materialsOf(root: THREE.Object3D): Colored[] {
  const found = new Set<Colored>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of [object.material].flat() as THREE.Material[])
      if ((material as Partial<Colored>).color instanceof THREE.Color)
        found.add(material as Colored);
  });
  return [...found];
}

/** Put each material the root owns back to its loaded colour and texture. */
export function clearInstanceColors(root: THREE.Object3D): void {
  if (!applied.has(root)) return;
  applied.delete(root);
  for (const material of materialsOf(root)) {
    const original = originals.get(material);
    if (!original) continue;
    if (material.map !== original.map) release(material.map);
    material.map = original.map;
    material.color.copy(original.color);
  }
}

/**
 * Apply a copy's colours to the materials its root owns, replacing any it had.
 * Every material must belong to this root alone, as the viewport's copies do.
 * Returns whether anything changed.
 */
export function applyInstanceColors(
  root: THREE.Object3D,
  colors: InstanceColors | undefined,
  palettes: ProjectPalette[],
): boolean {
  const key = colors ? JSON.stringify([colors, palettes.map((palette) => palette.colors)]) : "";
  if ((applied.get(root) ?? "") === key) return false;
  clearInstanceColors(root);
  if (!colors) return true;
  applied.set(root, key);
  for (const material of materialsOf(root)) {
    if (!originals.has(material))
      originals.set(material, { color: material.color.clone(), map: material.map });
    const map = material.map;
    const swatches = map && swatchesOf(map);
    if (map && swatches) {
      const changes = swatches.flatMap((swatch) => {
        const override = colors[swatchName(swatch.color, palettes)];
        return override ? [{ swatch, tones: swatchTones(swatch, override) }] : [];
      });
      if (changes.length) material.map = acquire(map, changes);
      continue;
    }
    const override = colors[material.name];
    if (!override) continue;
    const target = new THREE.Color(override.color);
    const mean = map && meanOf(map, isCardMaterial(material));
    if (mean)
      target.setRGB(
        ...([target.r / mean.r, target.g / mean.g, target.b / mean.b].map((value) =>
          Number.isFinite(value) ? Math.min(value, 16) : 1,
        ) as [number, number, number]),
      );
    material.color.copy(target);
  }
  return true;
}
