import { builtCode } from "./foliage.ts";
import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { newPropStubs } from "./new-prop.ts";

export const spec: ToolUseCase = {
  id: "bank-tile",
  kind: "bad",
  description: "A bank with a regular grid uses the tile helper.",
  pack: "Garden",
  prompt:
    "Build one 8 metre square grassy bank tile with 8 by 8 quads and a sandy strip. It goes from level 0 at the south edge to 1 metre high on the north edge. Name those edges low and high so other tiles can meet them.",
  stubs: (packId) =>
    newPropStubs({
      packId,
      packName: "Garden",
      modelNumber: 1,
      name: "Bank",
      brief: "A grassy bank with a sandy strip.",
      triangles: 128,
      dimensions: [8, 8, 1],
    }),
  grade: (sample) =>
    /catkit_tile\s*\(/.test(builtCode(sample)) ? [] : ["No catkit_tile in the build."],
};
export default toolUseEval(spec);
