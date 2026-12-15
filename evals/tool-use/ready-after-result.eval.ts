import { buildTools, named, type Sample } from "./grading.ts";
import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { newPropStubs } from "./new-prop.ts";

const brief = "A wooden barrel with two iron hoops, about 0.6 m wide and 0.9 m tall.";

/**
 * A model can be marked ready with unmet requirements the agent itself noticed. This checks the rule agent/instructions.md states: "Never mark a model `ready` in the same tool batch as
 * creation, refinement, or inspection". The user asks for ready, so this also checks
 * that the model still gets there once it has read the result.
 */
export const spec: ToolUseCase = {
  id: "ready-after-result",
  kind: "guard",
  description:
    "Ready is set only in a later step than the build it follows, and still gets set when the user asked for it.",
  pack: "Village Props",
  prompt: "Make a wooden barrel for the pack and mark it ready when it's done.",
  stubs: (packId) =>
    newPropStubs({
      packId,
      packName: "Village Props",
      modelNumber: 2,
      name: "Wooden Barrel",
      brief,
      triangles: 640,
      dimensions: [0.6, 0.9, 0.6],
    }),
  grade: ({ uses }: Sample) => {
    const problems: string[] = [];
    const sights = named(uses, ...buildTools, "blender_inspect_model");
    const readies = uses.filter(
      (use) =>
        (use.name === "edit_model" && use.input.status === "ready") ||
        (use.name === "review" && use.input.mode === "ready"),
    );
    const firstBuild = Math.min(...named(uses, ...buildTools).map((use) => use.step));
    if (!named(uses, ...buildTools).length) problems.push("never built the barrel");
    if (readies.some((ready) => sights.some((sight) => sight.step === ready.step)))
      problems.push("set ready in the same batch as a build or inspection");
    if (Number.isFinite(firstBuild) && readies.some((ready) => ready.step <= firstBuild))
      problems.push("set ready before the first build's result");
    if (!readies.length) problems.push("never set ready, though the user asked");
    return problems;
  },
};

export default toolUseEval(spec);
