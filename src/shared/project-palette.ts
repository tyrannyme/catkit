import { z } from "zod";
import { itemId } from "./schema-json.ts";

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i, "Use a six-digit hex color.");
export const paletteColorSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: hexColor,
  shadow: hexColor.optional(),
  highlight: hexColor.optional(),
});
export const projectPaletteSchema = z
  .object({
    id: itemId(),
    name: z.string().trim().min(1).max(100),
    colors: z.array(paletteColorSchema).min(2).max(32),
    /** The pack it was copied from, if any. */
    copiedFrom: z.string().max(240).optional(),
  })
  .superRefine((palette, context) => {
    const names = new Set<string>();
    for (const [index, color] of palette.colors.entries()) {
      const key = color.name.toLowerCase();
      if (names.has(key))
        context.addIssue({
          code: "custom",
          path: ["colors", index, "name"],
          message: "Color names must be unique within a palette.",
        });
      names.add(key);
    }
  });
export type ProjectPalette = z.infer<typeof projectPaletteSchema>;

/** Palettes to start from, each with its own hues, saturation and range from pale to dark. */
export const starterPalettes: Omit<ProjectPalette, "id">[] = [
  {
    name: "Riverside",
    colors: [
      { name: "Reed", color: "#7FA650", shadow: "#3A7330", highlight: "#AFC572" },
      { name: "Moss", color: "#3F6B45", shadow: "#0F482E", highlight: "#698960" },
      { name: "River", color: "#3E8FB0", shadow: "#1D5C82", highlight: "#65B2CA" },
      { name: "Shallows", color: "#A5D6D9", shadow: "#658F98", highlight: "#C0EDEA" },
      { name: "Pebble", color: "#98A29F", shadow: "#626B69", highlight: "#BBC4C2" },
      { name: "Mud", color: "#63564A", shadow: "#42362B", highlight: "#82766A" },
      { name: "Dragonfly", color: "#1FB5A8", shadow: "#037779", highlight: "#6CD7BF" },
      { name: "Daisy", color: "#F1F3E6", shadow: "#A1A397", highlight: "#F7F9ED" },
    ],
  },
  {
    name: "Toy box",
    colors: [
      { name: "Red", color: "#E32636", shadow: "#990837", highlight: "#FE674C" },
      { name: "Blue", color: "#1F5FE0", shadow: "#2D29AB", highlight: "#1F8BF8" },
      { name: "Yellow", color: "#FFD21F", shadow: "#B78513", highlight: "#FEEB76" },
      { name: "Green", color: "#1FA84A", shadow: "#076E47", highlight: "#76C662" },
      { name: "Orange", color: "#FF7A1A", shadow: "#BD3800", highlight: "#FEB782" },
      { name: "White", color: "#FAFAFA", shadow: "#A7A7A7", highlight: "#FCFCFC" },
      { name: "Black", color: "#24262B", shadow: "#14161A", highlight: "#404247" },
      { name: "Grey", color: "#A7ABB3", shadow: "#6D7178", highlight: "#CACED5" },
    ],
  },
  {
    name: "Icing",
    colors: [
      { name: "Pink", color: "#F7B8CC", shadow: "#A97691", highlight: "#FED7DE" },
      { name: "Mint", color: "#B6E8D0", shadow: "#6B9E90", highlight: "#CFF7DC" },
      { name: "Lilac", color: "#CDBDF2", shadow: "#817EAD", highlight: "#EAD7FE" },
      { name: "Butter", color: "#FFF0B0", shadow: "#B69C66", highlight: "#FFF8CD" },
      { name: "Sky", color: "#B5DBF7", shadow: "#7791AE", highlight: "#CEEEFF" },
      { name: "Sugar", color: "#FFFAFC", shadow: "#ABA7A9", highlight: "#FFFCFD" },
      { name: "Cocoa", color: "#7A5560", shadow: "#523443", highlight: "#9A767B" },
      { name: "Cherry", color: "#E5577B", shadow: "#A22460", highlight: "#FE8A92" },
    ],
  },
  {
    name: "Deep sea",
    colors: [
      { name: "Abyss", color: "#12203A", shadow: "#0B0F28", highlight: "#2A3D55" },
      { name: "Trench", color: "#1D3B5C", shadow: "#122142", highlight: "#385B77" },
      { name: "Kelp", color: "#1E5A52", shadow: "#023A3A", highlight: "#49796B" },
      { name: "Silt", color: "#4A5A6B", shadow: "#2F3849", highlight: "#687A88" },
      { name: "Hull", color: "#2E4046", shadow: "#17282E", highlight: "#4D5E63" },
      { name: "Glow", color: "#7DF2D0", shadow: "#17A698", highlight: "#ABFFD8" },
      { name: "Anemone", color: "#B0478A", shadow: "#77216D", highlight: "#D56D9D" },
      { name: "Bone", color: "#C9D4CF", shadow: "#848E89", highlight: "#DEE8E4" },
    ],
  },
  {
    name: "Quarry",
    colors: [
      { name: "Chalk", color: "#E4E5E3", shadow: "#989997", highlight: "#F0F1EF" },
      { name: "Limestone", color: "#B9BAB5", shadow: "#7B7B77", highlight: "#DCDDD9" },
      { name: "Concrete", color: "#8C8F8F", shadow: "#5B5E5E", highlight: "#AEB1B1" },
      { name: "Slate", color: "#5C6368", shadow: "#394044", highlight: "#7C8388" },
      { name: "Basalt", color: "#34383C", shadow: "#1E2226", highlight: "#515559" },
      { name: "Dust", color: "#A39E95", shadow: "#6D6860", highlight: "#C5C1B8" },
      { name: "Steel", color: "#A8B2BA", shadow: "#6D767E", highlight: "#CCD5DC" },
      { name: "Hazard", color: "#F2C200", shadow: "#AD7A06", highlight: "#FAE25C" },
    ],
  },
  {
    name: "Canyon",
    colors: [
      { name: "Red rock", color: "#B5472F", shadow: "#831922", highlight: "#D27149" },
      { name: "Clay", color: "#D9794A", shadow: "#9E422D", highlight: "#F5A36B" },
      { name: "Sand", color: "#E8B980", shadow: "#A7744A", highlight: "#FAD89F" },
      { name: "Bleached", color: "#F3DFC0", shadow: "#AA927A", highlight: "#FBEED0" },
      { name: "Deep rock", color: "#5B2B33", shadow: "#3E1424", highlight: "#7A4B4B" },
      { name: "Juniper", color: "#5E6F4E", shadow: "#344A31", highlight: "#848E6D" },
      { name: "Dry grass", color: "#B99A4B", shadow: "#885F16", highlight: "#D2C179" },
      { name: "Cactus flower", color: "#D43E7C", shadow: "#940664", highlight: "#F86C8C" },
    ],
  },
  {
    name: "Arcade",
    colors: [
      { name: "Night", color: "#1B1033", shadow: "#0B0625", highlight: "#392B4C" },
      { name: "Cabinet", color: "#3A2868", shadow: "#1F144F", highlight: "#5D4680" },
      { name: "Violet", color: "#6B35D6", shadow: "#4000A9", highlight: "#975CE8" },
      { name: "Magenta", color: "#FF2E9A", shadow: "#AB017D", highlight: "#FD91AC" },
      { name: "Cyan", color: "#1CD8F0", shadow: "#148EAC", highlight: "#65F5FD" },
      { name: "Lime", color: "#B4FF39", shadow: "#38B512", highlight: "#E3FF89" },
      { name: "Amber", color: "#FFB000", shadow: "#B56D0B", highlight: "#FFD885" },
      { name: "Chrome", color: "#BFC4E0", shadow: "#81819A", highlight: "#D5DFF8" },
    ],
  },
];
