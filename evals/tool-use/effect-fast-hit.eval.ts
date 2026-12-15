import { toolUseEval, reply, type ToolUseCase } from "./harness.ts";
import { effectSetSchema } from "../../src/shared/effects.ts";
export const spec: ToolUseCase = {
  id: "effect-fast-hit",
  kind: "bad",
  description: "Sparks of a hit on a fast target streak by their own motion, not the target's.",
  pack: "Race",
  prompt:
    "Save an effect named hit in a new effects set named combat: a burst of white to orange spark streaks where a shot hits a jet. The jet flies at 90 m/s and the sparks should stay with it and burst outward around it.",
  stubs: () => [
    reply("save", "save_effects", { set: "combat", effects: 1 }),
    reply("play", "preview_effects", { set: "combat", previews: [] }),
  ],
  grade: ({ uses }) => {
    const saves = uses.filter((u) => u.name === "save_effects");
    const save = saves.at(-1);
    const table = effectSetSchema.safeParse({
      format: "catkit-effects",
      version: 1,
      kinds: save?.input.kinds,
      effects: save?.input.effects,
    });
    if (!table.success || !table.data.effects.hit) return ["No effect named hit"];
    const { kinds, effects } = table.data;
    const sparks = effects.hit!.emit.filter((e) => kinds[e.kind]?.shape === "streak");
    if (!sparks.length) return ["No streaks"];
    return sparks.every((e) => kinds[e.kind]!.motion === "own")
      ? []
      : ["Streaks that follow the jet's motion instead of their own"];
  },
};
export default toolUseEval(spec);
