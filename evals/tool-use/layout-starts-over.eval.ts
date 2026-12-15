import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { arrangeCalls, playgroundStubs, props, type Placed } from "./playground-scene.ts";
import { uuid } from "./world.ts";

const row = [props.barrel, props.crate, props.lantern];
const placed: Placed[] = Array.from({ length: 40 }, (_, index) => ({
  n: index + 1,
  prop: index % 2 ? props.stool : props.table,
  position: [(index % 8) * 2, 0, Math.floor(index / 8) * 2],
}));

/**
 * Laying a filled scene out anew once took the ID of every object in `removals`, which
 * grows with the scene. `clear` does it in a word, in the same call as the new layout.
 */
export const spec: ToolUseCase = {
  id: "layout-starts-over",
  kind: "bad",
  description:
    "A scene of 40 objects is replaced by three props in one arrange_playground call with clear, without listing what goes.",
  pack: "Market Props",
  prompt:
    "I don't like the layout in the playground. Throw out everything in it and start over with just the barrel, the crate and the lantern, on the ground in a row, 1 m apart.",
  stubs: (packId) =>
    playgroundStubs({
      packId,
      placed,
      after: row.map((prop, index) => ({ n: 101 + index, prop, position: [index - 1, 0, 0] })),
    }),
  grade: (sample) => {
    const { problems, first } = arrangeCalls(sample);
    if (!first) return problems.length ? problems : ["no valid arrange_playground call"];
    if (!first.clear) problems.push(`${first.removals?.length ?? 0} removals instead of clear`);
    const models = (first.additions ?? []).map((addition) => addition.modelId).sort();
    if (
      models.join() !==
      row
        .map((prop) => uuid(prop.number))
        .sort()
        .join()
    )
      problems.push(`added ${models.length} objects, not one of each prop`);
    return problems;
  },
};

export default toolUseEval(spec);
