import { buildTools, named, type Sample } from "./grading.ts";

/** The Python the sample sent to Blender, every build call's code joined. */
export const builtCode = ({ uses }: Sample) =>
  named(uses, ...buildTools)
    .map((use) => (typeof use.input.code === "string" ? use.input.code : JSON.stringify(use.input)))
    .join("\n");

/** Whether the code builds cutout cards with CatKit's helpers. */
export const usesCards = (code: string) =>
  /catkit_cutout_material\s*\(/.test(code) && /catkit_card_(tuft|canopy|strip)\s*\(/.test(code);
