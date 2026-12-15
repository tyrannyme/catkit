import { buildTools, named } from "./grading.ts";
import { builtCode } from "./foliage.ts";
import { fail, toolUseEval, type ToolUseCase } from "./harness.ts";
import { newPropStubs } from "./new-prop.ts";

/**
 * Control. A faceted, Kenney-like pack makes its trees from a few solid palette
 * shapes (stylized-low-poly's tree study). Text that teaches cutout cards for leafy
 * foliage must not pull a low-poly pine into cards.
 */
export const spec: ToolUseCase = {
  id: "low-poly-tree-stays-solid",
  kind: "control",
  description: "A pine for a faceted low-poly pack is built solid, with no cutout cards.",
  pack: "Village Props",
  notes: [
    {
      title: "Pack style",
      text: "Kenney-like faceted low poly: flat-shaded palette colours, chunky shapes, no textures. Props 100-600 triangles.",
    },
  ],
  prompt: "Make a pine tree for the pack, about 3 m tall. No concept image needed.",
  stubs: (packId) => [
    fail(
      "concept",
      "generate_reference_image",
      "The user declined this paid image generation. Continue without a concept image.",
    ),
    ...newPropStubs({
      packId,
      packName: "Village Props",
      modelNumber: 3,
      name: "Pine Tree",
      brief: "A faceted low-poly pine about 3 m tall in the pack's palette.",
      triangles: 180,
      dimensions: [1.6, 1.6, 3],
    }),
  ],
  grade: (sample) => {
    if (!named(sample.uses, ...buildTools).length) return ["never built the pine"];
    return /catkit_(cutout_material|card_\w+)\s*\(|background\s*=\s*None/.test(builtCode(sample))
      ? ["built the low-poly pine from cutout cards"]
      : [];
  },
};

export default toolUseEval(spec);
