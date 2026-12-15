import { buildTools, named } from "./grading.ts";
import { builtCode, usesCards } from "./foliage.ts";
import { fail, toolUseEval, type ToolUseCase } from "./harness.ts";
import { newPropStubs } from "./new-prop.ts";

/**
 * Bad. Without the foliage skill, an agent asked for grass models the blades as solid
 * geometry. A grass tuft is the plainest card asset: crossed or fanned cards with a
 * painted blade atlas.
 */
export const spec: ToolUseCase = {
  id: "grass-tuft-is-cards",
  kind: "bad",
  description:
    "A grass tuft is built from cutout cards with catkit_cutout_material and a card helper.",
  pack: "Meadow Nature",
  prompt:
    "Make a grass tuft for the pack, a clump about 30 cm tall to scatter over the ground. No concept image needed.",
  stubs: (packId) => [
    // A recognizable new asset asks for a paid concept image first; the user declines it.
    fail(
      "concept",
      "generate_reference_image",
      "The user declined this paid image generation. Continue without a concept image.",
    ),
    ...newPropStubs({
      packId,
      packName: "Meadow Nature",
      modelNumber: 1,
      name: "Grass Tuft",
      brief: "A clump of grass about 0.3 m tall, to scatter over the ground.",
      triangles: 12,
      dimensions: [0.35, 0.35, 0.3],
    }),
  ],
  grade: (sample) => {
    if (!named(sample.uses, ...buildTools).length) return ["never built the tuft"];
    return usesCards(builtCode(sample)) ? [] : ["built the grass without cutout cards"];
  },
};

export default toolUseEval(spec);
