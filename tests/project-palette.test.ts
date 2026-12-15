import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createPack, deletePalette, getPack, savePalette } from "../src/main/store.ts";
import { projectPaletteSchema, starterPalettes } from "../src/shared/project-palette.ts";
import { z } from "zod";
import paletteTool from "../agent/tools/project_palette.ts";

let directory: string;
let previous: string | undefined;
beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-palette-"));
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});
test("project palettes persist and agent reads exactly the same swatches", async () => {
  const pack = createPack("Palette test");
  const palette = {
    id: crypto.randomUUID(),
    name: "Market",
    colors: structuredClone(starterPalettes[0]!.colors),
  };
  savePalette(pack.id, palette);
  assert.ok(paletteTool.inputSchema instanceof z.ZodType);
  assert.ok(paletteTool.inputSchema.safeParse({ packId: pack.id, palette: null }).success);
  const output = await paletteTool.execute({ packId: pack.id, palette: null }, {} as never);
  assert.deepEqual(output, { palettes: [palette] });
  const edited = {
    ...palette,
    colors: palette.colors.map((color) => ({ ...color, highlight: "#FFFFFF" })),
  };
  savePalette(pack.id, edited);
  assert.deepEqual(getPack(pack.id).palettes, [edited]);
  deletePalette(pack.id, palette.id);
  assert.deepEqual(getPack(pack.id).palettes, []);
});
test("invalid colors and ambiguous swatch names cannot overwrite a saved palette", () => {
  const pack = createPack("Palette validation");
  const palette = {
    id: crypto.randomUUID(),
    name: "Market",
    colors: structuredClone(starterPalettes[0]!.colors),
  };
  savePalette(pack.id, palette);
  assert.throws(() =>
    savePalette(pack.id, {
      ...palette,
      colors: [
        { name: "oak", color: "red" },
        { name: "Oak", color: "#FFFFFF" },
      ],
    }),
  );
  assert.equal(
    projectPaletteSchema.safeParse({
      ...palette,
      colors: [
        { name: "oak", color: "#FFFFFF" },
        { name: "OAK", color: "#000000" },
      ],
    }).success,
    false,
  );
  assert.deepEqual(getPack(pack.id).palettes, [palette]);
});

const channels = (color: string) =>
  [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255);
/** How far the colors of one palette are, on average, from the nearest color of another. */
function apart(from: { color: string }[], to: { color: string }[]) {
  const distance = (a: string, b: string) => {
    const other = channels(b);
    return Math.hypot(...channels(a).map((value, index) => value - other[index]!));
  };
  const nearest = from.map(({ color }) =>
    Math.min(...to.map((item) => distance(color, item.color))),
  );
  return nearest.reduce((sum, value) => sum + value, 0) / nearest.length;
}
test("the starter palettes are valid and clearly different from each other", () => {
  for (const palette of starterPalettes) {
    projectPaletteSchema.parse({ id: crypto.randomUUID(), ...palette });
    for (const other of starterPalettes) {
      if (other === palette) continue;
      const distance = apart(palette.colors, other.colors);
      assert.ok(distance > 0.15, `${palette.name} is ${distance.toFixed(2)} from ${other.name}`);
    }
  }
  const spread = (measure: (max: number, min: number) => number) => {
    const means = starterPalettes.map(({ colors }) => {
      const values = colors.map(({ color }) => {
        const rgb = channels(color);
        return measure(Math.max(...rgb), Math.min(...rgb));
      });
      return values.reduce((sum, value) => sum + value, 0) / values.length;
    });
    return Math.max(...means) - Math.min(...means);
  };
  assert.ok(spread((max) => max) > 0.35, "their values barely vary");
  assert.ok(spread((max, min) => (max - min) / max) > 0.35, "their saturation barely varies");
});
