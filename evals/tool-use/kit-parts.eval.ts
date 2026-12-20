import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { arrangeCalls, playgroundStubs, type Placed } from "./playground-scene.ts";
import { uuid } from "./world.ts";

const kit: Placed["prop"] = { name: "Signs", number: 2, size: [1, 1, 1], slots: [] };
export const spec: ToolUseCase = {
  id: "kit-parts",
  kind: "bad",
  description: "Place individual GLB nodes without building a separate assembly model.",
  pack: "Market Props",
  prompt:
    "Signs is one kit model. In one scene edit put just its East node at [1,0,0] and its West node at [-1,0,0] turned 180 degrees about Y. Leave the other parts out.",
  stubs: (packId) =>
    playgroundStubs({
      packId,
      placed: [],
      models: [kit],
      after: [
        { n: 1, position: [1, 0, 0], prop: kit },
        { n: 2, position: [-1, 0, 0], prop: kit, yaw: Math.PI },
      ],
    }),
  grade: (sample) => {
    const { first, problems } = arrangeCalls(sample);
    const additions = first?.additions ?? [];
    const at = (name: string, x: number) =>
      additions.find(
        (a) =>
          "part" in a && a.part === name && a.modelId === uuid(kit.number) && a.position?.[0] === x,
      );
    return additions.length === 2 &&
      at("East", 1) &&
      Math.abs(Math.abs(at("West", -1)?.rotation?.[1] ?? 0) - Math.PI) < 0.01
      ? problems
      : [...problems, "Missing a named piece or its turn."];
  },
};
export default toolUseEval(spec);
