import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { arrangeCalls, playgroundStubs, type Placed } from "./playground-scene.ts";
import { uuid } from "./world.ts";
const grass: Placed["prop"] = { name: "Grass", number: 2, size: [1, 0, 1], slots: [] };
const bank: Placed["prop"] = { name: "Bank", number: 1, size: [1, 1, 1], slots: [] };
const rows = ["g g b1 .", "g b b1 ."];
export const spec: ToolUseCase = {
  id: "tile-map",
  kind: "bad",
  description: "A text map uses the declared tile grid and keeps turns and holes.",
  pack: "Market Props",
  prompt:
    "Lay this ground map starting at the origin in one call. Grass and Bank are ground tiles on a 1 m grid, g is Grass and b is Bank. 1 means one quarter turn, . is empty. Rows are g g b1 . and g b b1 .",
  stubs: (packId) =>
    playgroundStubs({
      packId,
      placed: [],
      models: [grass, bank],
      after: rows.flatMap((line, z) =>
        line
          .split(" ")
          .slice(0, 3)
          .map((symbol, x): Placed => ({
            n: 1 + 3 * z + x,
            position: [x, 0, z],
            prop: symbol === "g" ? grass : bank,
            yaw: symbol === "b1" ? Math.PI / 2 : 0,
          })),
      ),
    }),
  grade: (sample) => {
    const { first, problems } = arrangeCalls(sample);
    const a = first?.arrays?.find((a) => a.shape === "map");
    return a?.position?.every((v) => v === 0) &&
      a.rows?.join(" ") === rows.join(" ") &&
      a.legend?.g === uuid(grass.number) &&
      a.legend.b === uuid(bank.number)
      ? problems
      : [...problems, "No matching map array."];
  },
};
export default toolUseEval(spec);
