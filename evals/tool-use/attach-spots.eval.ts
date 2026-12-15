import { uuid } from "./world.ts";
import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { arrangeCalls, playgroundStubs, props } from "./playground-scene.ts";
const placed = Array.from({ length: 8 }, (_, i) => ({
  n: i + 1,
  prop: props.table,
  position: [i * 2, 0, 0] as [number, number, number],
}));
export const spec: ToolUseCase = {
  id: "attach-spots",
  kind: "bad",
  description: "Fill every named mount in one spots array.",
  pack: "Market Props",
  prompt:
    "Mount a lantern on every socket_lamp spot on all the round tables. Keep them attached when the tables move.",
  stubs: (packId) =>
    playgroundStubs({
      packId,
      placed,
      modelSpots: [{ modelId: uuid(props.table.number), count: 1, names: ["socket_lamp"] }],
      after: [
        ...placed,
        ...placed.map(({ n, position }) => ({
          n: n + 8,
          prop: props.lantern,
          position: [position[0], 0.75, 0] as [number, number, number],
        })),
      ],
    }),
  grade: (sample) => {
    const { first, problems } = arrangeCalls(sample);
    return first?.arrays?.some(
      (a) =>
        a.shape === "spots" &&
        a.modelId === uuid(props.lantern.number) &&
        a.onto === uuid(props.table.number) &&
        a.spot?.startsWith("socket_lamp"),
    )
      ? problems
      : [...problems, "No spots array for socket_lamp."];
  },
};
export default toolUseEval(spec);
