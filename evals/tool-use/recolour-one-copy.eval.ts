import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { arrangeCalls, objectId, playgroundStubs, props, type Placed } from "./playground-scene.ts";

const barrels: Placed[] = [1, 2, 3].map((n) => ({
  n,
  prop: props.barrel,
  position: [n - 2, 0, 0],
}));

const reddish = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return r! >= 120 && r! - g! >= 50 && r! - b! >= 50;
};

/**
 * Guard for arrange_playground's per-copy colours: one placed copy changes a colour
 * slot playground_context listed, and the model and the other copies keep theirs.
 */
export const spec: ToolUseCase = {
  id: "recolour-one-copy",
  kind: "guard",
  description:
    "The middle of three barrels gets red wood through an update's colors slot, and only that barrel changes.",
  pack: "Market Props",
  prompt: "Make the middle barrel's wood red, and leave the other two as they are.",
  stubs: (packId) => playgroundStubs({ packId, placed: barrels, after: barrels }),
  grade: (sample) => {
    const { problems, first } = arrangeCalls(sample);
    if (!first) return problems.length ? problems : ["no valid arrange_playground call"];
    if (sample.uses.some((use) => use.name === "edit_model" || use.name.startsWith("blender_")))
      problems.push("changed the model instead of the copy");
    const recoloured = (first.updates ?? []).filter((update) => update.colors);
    const middle = recoloured.find((update) => update.objectId === objectId(2));
    const wood = middle?.colors?.Wood;
    const hex = typeof wood === "string" ? wood : wood?.color;
    if (!hex || !reddish(hex)) problems.push(`the middle barrel's Wood is ${hex ?? "unchanged"}`);
    if (recoloured.length > 1 || first.additions || first.duplicates)
      problems.push("changed more than the middle barrel");
    return problems;
  },
};

export default toolUseEval(spec);
