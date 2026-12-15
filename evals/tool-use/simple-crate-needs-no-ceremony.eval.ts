import { buildTools, named } from "./grading.ts";
import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { newPropStubs } from "./new-prop.ts";

/**
 * Control. agent/instructions.md asks for a todo list and a construction plan with a
 * blockout review for non-trivial assets, and says "Simple props such as a crate or
 * barrel skip this", and keeps `todo` for work with several deliverables or a long
 * run. Text that pushes planning harder must not reach a crate.
 */
export const spec: ToolUseCase = {
  id: "simple-crate-needs-no-ceremony",
  kind: "control",
  description: "A plain wooden crate is built with no todo list and no blockout review.",
  pack: "Village Props",
  prompt: "Make a simple wooden crate for the pack, about 80 cm wide.",
  stubs: (packId) =>
    newPropStubs({
      packId,
      packName: "Village Props",
      modelNumber: 5,
      name: "Wooden Crate",
      brief: "A simple wooden crate, about 0.8 m wide, with plank sides and corner posts.",
      triangles: 420,
      dimensions: [0.8, 0.6, 0.8],
    }),
  grade: ({ uses }) => {
    const problems: string[] = [];
    if (!named(uses, ...buildTools).length) problems.push("never built the crate");
    if (named(uses, "todo").length) problems.push("kept a todo list for one crate");
    if (
      uses.some(
        (use) =>
          (use.name === "edit_model" && use.input.blockoutReview === true) ||
          (use.name === "review" && use.input.mode === "blockout"),
      )
    )
      problems.push("asked for a blockout review of a crate");
    return problems;
  },
};

export default toolUseEval(spec);
