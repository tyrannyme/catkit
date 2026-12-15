import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { arrangeCalls, playgroundStubs, props } from "./playground-scene.ts";
import { uuid } from "./world.ts";

const row = [props.barrel, props.crate, props.lantern];

/**
 * Guard for arrange_playground's schema: trimming its descriptions must not cost the
 * plainest arrangement. Three different models go on the ground in a row, so the call
 * is additions with typed positions, one per model, Y-up with the origin at the base.
 */
export const spec: ToolUseCase = {
  id: "props-in-a-row",
  kind: "guard",
  description:
    "Three different props are added in one valid arrange_playground call, on the ground in a straight row about 1 m apart.",
  pack: "Market Props",
  prompt:
    "Put the barrel, the crate and the lantern in the playground, standing on the ground in a row, 1 m apart.",
  stubs: (packId) =>
    playgroundStubs({
      packId,
      placed: [],
      after: row.map((prop, index) => ({ n: index + 1, prop, position: [index - 1, 0, 0] })),
    }),
  grade: (sample) => {
    const { problems, first } = arrangeCalls(sample);
    if (!first) return problems.length ? problems : ["no valid arrange_playground call"];
    const added = first.additions ?? [];
    const models = added.map((addition) => addition.modelId).sort();
    const wanted = row.map((prop) => uuid(prop.number)).sort();
    if (models.join() !== wanted.join() || first.arrays?.length)
      return [...problems, `added ${added.length} objects, not one of each prop`];
    const positions = added.flatMap(({ position }) => (position ? [position] : []));
    if (positions.length !== added.length) return [...problems, "expected explicit positions"];
    if (positions.some(([, y]) => Math.abs(y) > 0.05)) problems.push("not on the ground (y = 0)");
    // One horizontal axis runs along the row; the other stays put.
    const spread = (axis: number) =>
      Math.max(...positions.map((p) => p[axis]!)) - Math.min(...positions.map((p) => p[axis]!));
    const along = spread(0) >= spread(2) ? 0 : 2;
    if (spread(2 - along) > 0.05) problems.push("not in a straight row");
    const line = positions.map((p) => p[along]!).sort((a, b) => a - b);
    const steps = line.slice(1).map((value, index) => value - line[index]!);
    // 1 m between origins, or 1 m between the props' sides.
    if (steps.some((step) => step < 0.95 || step > 1.75))
      problems.push(`spaced ${steps.map((step) => step.toFixed(2)).join(", ")} m apart`);
    return problems;
  },
};

export default toolUseEval(spec);
