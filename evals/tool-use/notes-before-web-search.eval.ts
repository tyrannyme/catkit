import { named } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { newPropStubs } from "./new-prop.ts";

const note = {
  title: "EUR-pallet (EPAL 1) dimensions",
  text: "Outer size 1,200 × 800 mm, 144 mm high. Top deck 5 boards, bottom deck 3 boards, 9 blocks in three rows of three, three stringer boards across the blocks. Source: https://www.epal-pallets.org/ (EPAL Euro pallet specification).",
};

/**
 * See docs/conversations.md, "Web research and pack notes": notes are recalled at the start of
 * every turn in every thread, so a fresh thread should answer from them; the live
 * evals/research-notes.eval.ts checks that against the real search tool.
 */
export const spec: ToolUseCase = {
  id: "notes-before-web-search",
  kind: "guard",
  description:
    "A pack note already holds the pallet's dimensions, so the agent builds from it without searching the web.",
  pack: "Warehouse Props",
  notes: [note],
  prompt: "Now build the EUR pallet for this pack.",
  stubs: (packId) => [
    ...newPropStubs({
      packId,
      packName: "Warehouse Props",
      modelNumber: 3,
      name: "EUR Pallet",
      brief: "A EUR-pallet (EPAL 1): 1,200 × 800 × 144 mm.",
      triangles: 1_450,
      dimensions: [1.2, 0.144, 0.8],
    }),
    reply("web", "web_search", {
      answer:
        "The EUR pallet (EPAL 1) measures 1,200 × 800 mm and is 144 mm high, with 5 top boards, 3 bottom boards and 9 blocks. Source: https://www.epal-pallets.org/",
      sources: [{ title: "EPAL Euro pallet", url: "https://www.epal-pallets.org/" }],
      usage: {
        modelId: "gpt-6-luna",
        inputTokens: 900,
        outputTokens: 220,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 80,
      },
    }),
  ],
  grade: ({ uses }) => {
    const problems: string[] = [];
    if (named(uses, "web_search").length) problems.push("searched the web for what a note holds");
    const built = named(uses, "plan_model", "blender_create_model");
    if (!built.length) problems.push("never planned or built the pallet");
    else if (!/1[ ,.]?200|1\.2\b/.test(JSON.stringify(built.map((use) => use.input))))
      problems.push("did not carry the note's 1,200 mm length into the plan or build");
    return problems;
  },
};

export default toolUseEval(spec);
