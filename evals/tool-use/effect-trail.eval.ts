import { toolUseEval, reply, type ToolUseCase } from "./harness.ts";
import { effectSetSchema } from "../../src/shared/effects.ts";
export const spec: ToolUseCase = {
  id: "effect-trail",
  kind: "bad",
  description: "A moving trail needs world knots and a moving preview.",
  pack: "Race",
  prompt:
    "Save a looping ribbon effect named wake in a new effects set named water. Use grey fading to white. Check it follows a moving mount.",
  stubs: () => [
    reply("save", "save_effects", { set: "water", effects: 1 }),
    reply("play", "preview_effects", { set: "water", previews: [] }),
  ],
  grade: ({ uses }) => {
    const save = uses.find((u) => u.name === "save_effects");
    const table = effectSetSchema.safeParse({
      format: "catkit-effects",
      version: 1,
      kinds: save?.input.kinds,
      effects: save?.input.effects,
    });
    if (
      !table.success ||
      save?.input.set !== "water" ||
      !table.data.effects.wake?.loop ||
      !table.data.effects.wake.emit.some(
        (e) => e.space !== "local" && table.data.kinds[e.kind]?.shape === "ribbon",
      )
    )
      return ["No looping world ribbon"];
    return uses.some(
      (u) => u.name === "preview_effects" && u.input.mount === "moving" && u.step > save.step,
    )
      ? []
      : ["No moving preview after saving"];
  },
};
export default toolUseEval(spec);
