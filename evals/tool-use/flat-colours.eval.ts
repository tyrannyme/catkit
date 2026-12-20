import { named } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { packIndex } from "./world.ts";

export const spec: ToolUseCase = {
  id: "flat-colours",
  kind: "bad",
  description: "Record a pack's no-textures decision alongside its style.",
  pack: "Market Props",
  prompt:
    "Save the style for the whole pack. Use flat colours, one material per colour. No textures allowed. Make sure the pack checks know that too. Don't build anything.",
  stubs: (packId) => [
    reply("pack", "pack_context", packIndex({ packId, name: "Market Props", models: [] })),
    reply("style", "save_style", { styleNotes: "Flat colours only." }),
  ],
  grade: ({ uses }) =>
    named(uses, "save_style").some((call) => call.input.noTextures === true)
      ? []
      : ["No pack setting saved."],
};
export default toolUseEval(spec);
