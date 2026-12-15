import { playgroundStubs } from "./playground-scene.ts";
import { previewImage } from "./world.ts";
import { starterMount, starterTable } from "../../src/shared/starter-effects.ts";
import { toolUseEval, reply, type ToolUseCase } from "./harness.ts";

const set = "battle";
const effects = ["hit_sparks", "energy_bolt"];
export const spec: ToolUseCase = {
  id: "size-effect",
  kind: "bad",
  description:
    "A hit on something 100 m long needs a size far above 1000, and a fast bolt a speed.",
  pack: "Harbour",
  prompt:
    "The battle set in this pack has hit_sparks. In the first scene, put it where a shot lands on the side of the 100 m long freighter, at [40,9,12]. It's the only effect in the scene and must suit the freighter's size. Then preview the set's energy_bolt in red as it flies at 600 m/s.",
  stubs: (packId) => [
    ...playgroundStubs({ packId, placed: [], after: [] }),
    ...effects.map((effect) =>
      reply(
        "row-" + effect,
        "read_effects",
        {
          mount: starterMount(starterTable, effect),
          total: 1,
          offset: 0,
          rows: [{ kind: effect }],
        },
        { effect: { const: effect } },
      ),
    ),
    reply(
      "rows",
      "read_effects",
      {
        version: "0123456789abcdef",
        total: 2,
        offset: 0,
        rows: effects.map((effect) => ({
          effect,
          mount: starterMount(starterTable, effect),
          emitters: starterTable.effects[effect]!.emit.length,
        })),
      },
      { set: { const: set } },
    ),
    reply("sets", "read_effects", { total: 1, offset: 0, rows: [{ set, count: 2 }] }),
    reply("preview", "preview_effects", {
      set,
      previews: [{ effect: "energy_bolt", strip: previewImage(), coverage: 0.01 }],
    }),
  ],
  grade: ({ uses }) => {
    const problems = [];
    const rows = uses
      .filter((u) => u.name === "arrange_playground" && Array.isArray(u.input.effects))
      .flatMap((u) => u.input.effects as { effect?: string; size?: number }[]);
    const size = rows.findLast((row) => row.effect === "hit_sparks")?.size ?? 1000;
    if (size < 15_000 || size > 60_000) problems.push(`A hit of size ${size} on a 100 m freighter`);
    const bolt = uses.find(
      (u) =>
        u.name === "preview_effects" &&
        Array.isArray(u.input.effects) &&
        u.input.effects.includes("energy_bolt"),
    )?.input;
    if (bolt?.speed !== 600) problems.push("The bolt's preview doesn't fly at 600 m/s");
    const [red = 0, green = 0, blue = 0] = String(bolt?.tint ?? "")
      .match(/../g)
      ?.map((part) => parseInt(part, 16)) ?? [0];
    if (red < 150 || red < 1.5 * Math.max(green, blue)) problems.push("The bolt isn't red");
    return problems;
  },
};
export default toolUseEval(spec);
