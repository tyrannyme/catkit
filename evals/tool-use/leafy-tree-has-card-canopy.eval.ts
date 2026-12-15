import { buildTools, named } from "./grading.ts";
import { builtCode } from "./foliage.ts";
import { fail, toolUseEval, type ToolUseCase } from "./harness.ts";
import { newPropStubs } from "./new-prop.ts";

/**
 * Bad. A broadleaf tree with a full, leafy crown is the asset every outdoor pack
 * needs and CatKit could not make: with no cards, the agent gave it a few solid blobs.
 * The foliage skill builds the trunk solid and the crown from card canopies the
 * branches reach into.
 */
export const spec: ToolUseCase = {
  id: "leafy-tree-has-card-canopy",
  kind: "bad",
  description: "A leafy broadleaf tree gets a solid trunk and a cutout-card canopy.",
  pack: "Meadow Nature",
  prompt:
    "Make an oak tree for the pack, about 4 m tall, with a full leafy crown you can see light through at the edges. No concept image needed.",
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
      modelNumber: 2,
      name: "Oak Tree",
      brief: "A 4 m oak with a solid trunk and branches and a full leafy crown.",
      triangles: 900,
      dimensions: [3, 3, 4],
    }),
  ],
  grade: (sample) => {
    if (!named(sample.uses, ...buildTools).length) return ["never built the tree"];
    const code = builtCode(sample);
    const problems: string[] = [];
    if (!/catkit_card_canopy\s*\(/.test(code)) problems.push("no card canopy");
    if (!/catkit_cutout_material\s*\(/.test(code)) problems.push("no cutout material");
    return problems;
  },
};

export default toolUseEval(spec);
