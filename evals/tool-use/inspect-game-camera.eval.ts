import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { named } from "./grading.ts";
import { playgroundStubs } from "./playground-scene.ts";
import { previewImage, uuid } from "./world.ts";

export const spec: ToolUseCase = {
  id: "inspect-game-camera",
  kind: "bad",
  description: "Check several models at game distances in one unfiltered sheet.",
  pack: "Market Props",
  prompt:
    "Show me Barrel and Crate separately as my game camera would see them at 3, 15 and 40 metres. Use a vertical field of view of 57 degrees, 640 by 360, nearest textures, no anti-aliasing. One comparison sheet please. Leave the scene alone.",
  stubs: (packId) => [
    ...playgroundStubs({ packId, placed: [], after: [] }),
    reply("sheet", "inspect_game_camera", { base64: previewImage(), distances: [3, 15, 40] }),
  ],
  grade: ({ uses }) => {
    const calls = named(uses, "inspect_game_camera");
    const input = calls[0]?.input;
    if (!input || calls.length !== 1) return ["expected one game camera sheet"];
    const problems = [];
    if (
      !Array.isArray(input.modelIds) ||
      input.modelIds.length !== 2 ||
      ![uuid(1), uuid(2)].every((id) => (input.modelIds as string[]).includes(id))
    )
      problems.push("wrong models");
    if (
      input.fov !== 57 ||
      (input.width ?? 640) !== 640 ||
      (input.height ?? 360) !== 360 ||
      JSON.stringify(input.distances) !== "[3,15,40]"
    )
      problems.push("wrong camera");
    if (named(uses, "arrange_playground", "set_playground_camera").length)
      problems.push("changed the scene");
    return problems;
  },
};

export default toolUseEval(spec);
