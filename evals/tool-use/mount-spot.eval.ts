import { builtCode } from "./foliage.ts";
import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { newPropStubs } from "./new-prop.ts";

export const spec: ToolUseCase = {
  id: "mount-spot",
  kind: "bad",
  description: "A reusable mount survives export as a named spot.",
  pack: "Garden",
  prompt:
    "Build a simple post 2 metres tall with a named spot for a lamp at the top, so I can snap a separate lamp onto it later. Just build the post.",
  stubs: (packId) =>
    newPropStubs({
      packId,
      packName: "Garden",
      modelNumber: 1,
      name: "Post",
      brief: "A post with a lamp mount.",
      triangles: 12,
      dimensions: [0.2, 0.2, 2],
    }),
  grade: (sample) =>
    /catkit_spot\s*\(/.test(builtCode(sample)) ? [] : ["No catkit_spot in the build."],
};
export default toolUseEval(spec);
