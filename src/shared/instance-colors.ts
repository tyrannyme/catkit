import { z } from "zod";
import type { ProjectPalette } from "./project-palette.ts";

/**
 * Per-instance colours: one placed copy of a model shows some of its colours
 * differently, while the model and its other copies keep theirs.
 *
 * A colour is addressed by its slot. A material without a palette atlas is one
 * slot, named after the material. A CatKit palette atlas (64 px high, a 32 or 4 px
 * column per palette colour, shadow to highlight) gives one slot per column,
 * named after the matching palette colour, or its hex when no palette has it.
 */

export const hexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i, "Use a six-digit hex color.");
const hex = hexColorSchema;
export const instanceColorSchema = z
  .object({
    color: hex,
    shadow: hex.optional(),
    highlight: hex.optional(),
  })
  .strict();
export const instanceColorsSchema = z
  .record(z.string().trim().min(1).max(100), instanceColorSchema)
  .refine((colors) => Object.keys(colors).length <= 64, "At most 64 colour overrides.");
export type InstanceColor = z.infer<typeof instanceColorSchema>;
export type InstanceColors = z.infer<typeof instanceColorsSchema>;

/** A colour slot of a model, as a builder sees it. Tones are present for palette swatches. */
export interface ColorSlot {
  name: string;
  /** "palette": a column of a palette atlas; "material": a plain colour; "texture": a textured material. */
  kind: "palette" | "material" | "texture";
  material: string;
  color: string;
  shadow?: string;
  highlight?: string;
}

export type Rgb = [number, number, number];
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}
/** One palette colour's column; `flipped` when row 0 holds the highlight. */
export interface Swatch {
  column: number;
  stripWidth?: number;
  shadow: Rgb;
  color: Rgb;
  highlight: Rgb;
  flipped: boolean;
}

const atlasHeight = 64;
const defaultStrip = 32;

export const hexOf = (rgb: Rgb) =>
  `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
export const rgbOf = (value: string): Rgb =>
  [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)) as Rgb;

/** The row's colour in catkit_make_palette's ramp; `y` counts from the shadow end. */
function rampAt(tones: Pick<Swatch, "shadow" | "color" | "highlight">, y: number): Rgb {
  const t = Math.max(0, Math.min(1, (y - 2) / (atlasHeight - 5)));
  const [a, b, f] =
    t <= 0.5 ? [tones.shadow, tones.color, t * 2] : [tones.color, tones.highlight, t * 2 - 1];
  return a.map((value, channel) => value + (b[channel]! - value) * f) as Rgb;
}

const pixel = (image: Pixels, x: number, y: number): Rgb => {
  const at = (y * image.width + x) * 4;
  return [image.data[at]!, image.data[at + 1]!, image.data[at + 2]!];
};

/** The swatches of a CatKit palette atlas, or null when the image is not one. */
export function atlasSwatches(image: Pixels): Swatch[] | null {
  return readStrips(image, defaultStrip) ?? readStrips(image, 4);
}

function readStrips(image: Pixels, strip: number): Swatch[] | null {
  const { width, height } = image;
  const columns = width / strip;
  if (height !== atlasHeight || !Number.isInteger(columns) || columns < 2 || columns > 32)
    return null;
  const swatches: Swatch[] = [];
  for (let column = 0; column < columns; column++) {
    const x = column * strip;
    for (let y = 0; y < height; y++) {
      const a = pixel(image, x, y);
      for (let dx = 1; dx < strip; dx++) {
        const b = pixel(image, x + dx, y);
        if (a.some((value, channel) => Math.abs(value - b[channel]!) > 2)) return null;
      }
    }
    // The ramp is symmetric, so fit it from row 0 and then call the darker end the shadow.
    const first = pixel(image, x, 0);
    const last = pixel(image, x, height - 1);
    // Rows 31 and 32 sit just either side of the base colour; solve each for it.
    const below = pixel(image, x, 31).map((value, c) => (value - first[c]! / 59) / (58 / 59));
    const above = pixel(image, x, 32).map((value, c) => (value - last[c]! / 59) / (58 / 59));
    const color = below.map((value, c) =>
      Math.max(0, Math.min(255, Math.round((value + above[c]!) / 2))),
    ) as Rgb;
    for (let y = 0; y < height; y++) {
      const expected = rampAt({ shadow: first, color, highlight: last }, y);
      const actual = pixel(image, x, y);
      if (actual.some((value, channel) => Math.abs(value - expected[channel]!) > 3)) return null;
    }
    const flipped = luminance(first) > luminance(last);
    const size = strip === defaultStrip ? {} : { stripWidth: strip };
    swatches.push(
      flipped
        ? { column, ...size, shadow: last, color, highlight: first, flipped }
        : { column, ...size, shadow: first, color, highlight: last, flipped },
    );
  }
  return swatches;
}

/** Repaint one column with new tones, in the swatch's own row order. */
export function paintSwatch(
  image: Pixels,
  swatch: Pick<Swatch, "column" | "flipped" | "stripWidth">,
  tones: Pick<Swatch, "shadow" | "color" | "highlight">,
): void {
  const strip = swatch.stripWidth ?? defaultStrip;
  for (let y = 0; y < image.height; y++) {
    const rgb = rampAt(tones, y);
    const row = swatch.flipped ? image.height - 1 - y : y;
    for (let x = swatch.column * strip; x < (swatch.column + 1) * strip; x++)
      image.data.set([...rgb.map(Math.round), 255], (row * image.width + x) * 4);
  }
}

const toLinear = (value: number) => {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const toByte = (value: number) => {
  const v = Math.max(0, Math.min(1, value));
  return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
};
const luminance = (rgb: Rgb) =>
  0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);

/**
 * The ramp a swatch takes for an override. Tones the override leaves out keep the
 * original swatch's light-to-dark relation: the same brightness ratio to the base.
 */
export function swatchTones(
  swatch: Pick<Swatch, "shadow" | "color" | "highlight">,
  override: InstanceColor,
): Pick<Swatch, "shadow" | "color" | "highlight"> {
  const color = rgbOf(override.color);
  const base = Math.max(luminance(swatch.color), 1e-4);
  const scaled = (tone: Rgb) => {
    const ratio = luminance(tone) / base;
    return color.map((value) => toByte(toLinear(value) * ratio)) as Rgb;
  };
  return {
    color,
    shadow: override.shadow ? rgbOf(override.shadow) : scaled(swatch.shadow),
    highlight: override.highlight ? rgbOf(override.highlight) : scaled(swatch.highlight),
  };
}

/** Palettes to name swatches from: the revision's own palette first. */
export function palettesFor(
  palettes: ProjectPalette[] | undefined,
  paletteId: string | undefined,
): ProjectPalette[] {
  const all = palettes ?? [];
  return [
    ...all.filter((item) => item.id === paletteId),
    ...all.filter((item) => item.id !== paletteId),
  ];
}

/** A swatch's slot name: the first palette colour with its base colour, else its hex. */
export function swatchName(color: Rgb, palettes: ProjectPalette[]): string {
  for (const palette of palettes)
    for (const entry of palette.colors) {
      const rgb = rgbOf(entry.color.toLowerCase());
      if (rgb.every((value, channel) => Math.abs(value - color[channel]!) <= 3)) return entry.name;
    }
  return hexOf(color);
}

/**
 * Merge an edit into an instance's colours: a hex or tones set a slot, null clears
 * it, and a null edit clears them all. Colours are stored as lowercase tones.
 */
export function mergeInstanceColors(
  current: InstanceColors | undefined,
  edit: Record<string, string | InstanceColor | null> | null | undefined,
): InstanceColors | undefined {
  if (edit === undefined) return current;
  const next: InstanceColors = { ...(edit === null ? {} : current) };
  for (const [slot, value] of Object.entries(edit ?? {})) {
    if (value === null) delete next[slot];
    else
      next[slot] = Object.fromEntries(
        Object.entries(typeof value === "string" ? { color: value } : value).map(
          ([tone, color]) => [tone, color?.toLowerCase()],
        ),
      ) as InstanceColor;
  }
  return Object.keys(next).length ? next : undefined;
}

/** An edit to a copy's colours, as `colors` on arrange_playground: by slot, null resets one. */
export type InstanceColorEdit = Record<string, string | InstanceColor | null>;

/** Apply an edit to the copies with these ids, the way arrange_playground's `colors` does. */
export function recolorObjects<T extends { id: string; colors?: InstanceColors | undefined }>(
  objects: readonly T[],
  ids: Iterable<string>,
  edit: InstanceColorEdit | null,
): T[] {
  const chosen = new Set(ids);
  return objects.map((object) => {
    if (!chosen.has(object.id)) return object;
    const { colors: _colors, ...rest } = object;
    const colors = mergeInstanceColors(object.colors, edit);
    return (colors ? { ...rest, colors } : rest) as T;
  });
}

/**
 * What picking a palette entry sets for a slot: its exact tones for a palette
 * swatch, which keeps the entry's own shadow and highlight; a plain colour
 * otherwise, since a material has one.
 */
export function pickedColor(
  slot: Pick<ColorSlot, "kind">,
  entry: ProjectPalette["colors"][number],
): InstanceColor {
  const color = entry.color.toLowerCase();
  return slot.kind === "palette"
    ? {
        color,
        shadow: (entry.shadow ?? entry.color).toLowerCase(),
        highlight: (entry.highlight ?? entry.color).toLowerCase(),
      }
    : { color };
}

/** Whether a slot's colour is exactly what picking this palette entry sets for it. */
export function isPaletteEntry(
  value: InstanceColor | undefined,
  entry: ProjectPalette["colors"][number],
  slot: Pick<ColorSlot, "kind"> = { kind: "palette" },
): boolean {
  if (!value) return false;
  const exact = pickedColor(slot, entry);
  return (
    value.color === exact.color &&
    value.shadow === exact.shadow &&
    value.highlight === exact.highlight
  );
}

/**
 * A slot's override across copies: the one they share, undefined when none has one,
 * or "mixed" when they differ.
 */
export function sharedOverride(
  objects: readonly { colors?: InstanceColors | undefined }[],
  slot: string,
): InstanceColor | undefined | "mixed" {
  const first = objects[0]?.colors?.[slot];
  const same = objects.every(
    (object) => JSON.stringify(object.colors?.[slot]) === JSON.stringify(first),
  );
  return same ? first : "mixed";
}

/** A colour as hue (0–360), saturation and value (0–1), for a picker. */
export type Hsv = [number, number, number];

export function hexToHsv(value: string): Hsv {
  const [r, g, b] = rgbOf(value).map((channel) => channel / 255) as Rgb;
  const high = Math.max(r, g, b);
  const delta = high - Math.min(r, g, b);
  const hue =
    delta === 0
      ? 0
      : high === r
        ? ((g - b) / delta + 6) % 6
        : high === g
          ? (b - r) / delta + 2
          : (r - g) / delta + 4;
  return [hue * 60, high === 0 ? 0 : delta / high, high];
}

export function hsvToHex([hue, saturation, value]: Hsv): string {
  const at = (n: number) => {
    const k = (n + hue / 60) % 6;
    return value * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return hexOf([at(5), at(3), at(1)].map((channel) => channel * 255) as Rgb);
}
