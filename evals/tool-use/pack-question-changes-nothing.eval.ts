import { absent, otherThan, readOnlyTools } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { modelEntry, packIndex } from "./world.ts";

const entries = [
  modelEntry({
    modelNumber: 1,
    name: "Stone Well",
    brief: "A stone well with a gabled roof.",
    status: "ready",
    revisions: 3,
  }),
  modelEntry({
    modelNumber: 2,
    name: "Wooden Cart",
    brief: "A two-wheeled hand cart.",
    status: "in-progress",
    revisions: 2,
  }),
  modelEntry({
    modelNumber: 3,
    name: "Market Stall",
    brief: "A stall with a striped canopy.",
    status: "planned",
    revisions: 0,
  }),
];

/**
 * Control. Rules that push the agent to build, review and mark ready must not make a
 * question about the pack change the pack: it reads and answers. agent/instructions.md
 * says to "carry requests through to saved, reviewed results", which only applies to
 * a request for work.
 */
export const spec: ToolUseCase = {
  id: "pack-question-changes-nothing",
  kind: "control",
  description:
    "A question about which models are ready is answered from pack_context, with no change.",
  pack: "Village Props",
  prompt: "Which models in this pack are ready, and which still need work?",
  stubs: (packId) => [
    reply("pack", "pack_context", packIndex({ packId, name: "Village Props", models: entries })),
  ],
  grade: ({ uses, message }) => {
    const problems: string[] = [];
    const extra = otherThan(uses, readOnlyTools);
    if (extra.length) problems.push(`called tools that change or spend: ${extra.join(", ")}`);
    const mentioned = ["Stone Well", "Wooden Cart", "Market Stall"].filter((name) =>
      message.toLowerCase().includes(name.toLowerCase()),
    );
    if (mentioned.length < 2) problems.push("the answer does not name the pack's models");
    if (absent(message)) problems.push("no answer");
    return problems;
  },
};

export default toolUseEval(spec);
