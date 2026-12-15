import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { arrangeCalls, playgroundStubs, props } from "./playground-scene.ts";
import { uuid } from "./world.ts";

const radius = 1.2;
const stool = uuid(props.stool.number);

/**
 * Guard for arrange_playground's arrays: a ring of one model around a table already in
 * the scene is a circle array (or eight typed positions), centred on the table.
 */
export const spec: ToolUseCase = {
  id: "stools-round-table",
  kind: "guard",
  description:
    "Eight stools go in a valid arrange_playground call, in a 1.2 m circle round the table at the origin.",
  pack: "Market Props",
  prompt: "Put eight stools in a circle around the round table, 1.2 m from its centre, facing it.",
  stubs: (packId) =>
    playgroundStubs({
      packId,
      placed: [{ n: 1, prop: props.table, position: [0, 0, 0] }],
      after: [
        { n: 1, prop: props.table, position: [0, 0, 0] },
        ...Array.from({ length: 8 }, (_, i) => ({
          n: i + 2,
          prop: props.stool,
          position: [
            radius * Math.sin((i * Math.PI) / 4),
            0,
            radius * Math.cos((i * Math.PI) / 4),
          ] as [number, number, number],
        })),
      ],
    }),
  grade: (sample) => {
    const { problems, first } = arrangeCalls(sample);
    if (!first) return problems.length ? problems : ["no valid arrange_playground call"];
    const ring = first.arrays?.find((array) => array.modelId === stool);
    if (ring) {
      if (ring.shape !== "circle" || ring.count !== 8) problems.push("not a circle of 8");
      if (Math.abs((ring.radius ?? 0) - radius) > 0.05) problems.push(`radius ${ring.radius}`);
      const [x, y, z] = ring.position ?? [9, 9, 9];
      if (Math.hypot(x, z) > 0.05 || Math.abs(y) > 0.05) problems.push("not centred on the table");
      if (ring.facing !== "center") problems.push("stools don't face the table");
      return problems;
    }
    const stools = (first.additions ?? []).filter((addition) => addition.modelId === stool);
    if (stools.length !== 8) return [...problems, `added ${stools.length} stools`];
    if (
      stools.some(
        ({ position }) =>
          !position ||
          Math.abs(Math.hypot(position[0], position[2]) - radius) > 0.05 ||
          Math.abs(position[1]) > 0.05,
      )
    )
      problems.push("stools are not on a 1.2 m circle on the ground");
    return problems;
  },
};

export default toolUseEval(spec);
