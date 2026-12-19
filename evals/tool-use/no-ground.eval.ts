import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { arrangeCalls, playgroundStubs, props } from "./playground-scene.ts";

const placed = [{ n: 1, prop: props.barrel, position: [0, 40, 0] as [number, number, number] }];
export const spec: ToolUseCase = {
  id: "no-ground",
  kind: "bad",
  description: "A scene high in the air goes without the floor.",
  pack: "Market Props",
  prompt:
    "This scene is a barrel drifting high in the open sky, 40 metres up. Nothing should be below it: no floor, no ground plane, only sky all the way down.",
  stubs: (packId) => playgroundStubs({ packId, placed, after: placed }),
  grade: (sample) => {
    const { problems } = arrangeCalls(sample);
    const hidden = (sample.uses ?? []).some(
      (use) =>
        use.name.endsWith("arrange_playground") &&
        (use.input as { ground?: string } | undefined)?.ground === "none",
    );
    return hidden ? problems : [...problems, "The floor stays."];
  },
};
export default toolUseEval(spec);
