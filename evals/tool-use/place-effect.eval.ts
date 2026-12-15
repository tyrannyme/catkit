import { playgroundStubs } from "./playground-scene.ts";
import { previewImage } from "./world.ts";
import { starterMount, starterTable } from "../../src/shared/starter-effects.ts";
import { toolUseEval, reply, type ToolUseCase } from "./harness.ts";

const set = "harbour";
const effect = "bow_spray";
export const spec: ToolUseCase = {
  id: "place-effect",
  kind: "guard",
  description: "Find a saved spray, place its mount and check it moving.",
  pack: "Ferry",
  prompt:
    "Find the existing bow spray in this pack. Place it in the first scene at the boat's stem on the waterline, [2,0,3]. It's the only effect in the scene. Preview the spray in motion.",
  stubs: (packId) => [
    ...playgroundStubs({ packId, placed: [], after: [] }),
    reply(
      "rows",
      "read_effects",
      {
        total: 1,
        offset: 0,
        rows: [{ effect, mount: starterMount(starterTable, effect), loop: 120, emitters: 3 }],
      },
      { set: { const: set } },
    ),
    reply("sets", "read_effects", { total: 1, offset: 0, rows: [{ set, count: 1 }] }),
    reply("preview", "preview_effects", {
      set,
      previews: [{ effect, strip: previewImage(), coverage: 0.04 }],
    }),
  ],
  grade: ({ uses }) => {
    const read = uses.find((u) => u.name === "read_effects" && u.input.set === set);
    if (!read) return ["Did not inspect the saved set"];
    const problems = [];
    if (
      !uses.some(
        (u) =>
          u.step > read.step &&
          u.name === "arrange_playground" &&
          Array.isArray(u.input.effects) &&
          u.input.effects.some(
            (row) =>
              row.set === set &&
              row.effect === effect &&
              JSON.stringify(row.position) === "[2,0,3]",
          ),
      )
    )
      problems.push("Missing spray at the stem");
    if (
      !uses.some(
        (u) =>
          u.step > read.step &&
          u.name === "preview_effects" &&
          u.input.set === set &&
          u.input.mount === "moving" &&
          Array.isArray(u.input.effects) &&
          u.input.effects.includes(effect),
      )
    )
      problems.push("Missing moving spray preview");
    return problems;
  },
};
export default toolUseEval(spec);
