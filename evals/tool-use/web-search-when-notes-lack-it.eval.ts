import { named } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { newPropStubs } from "./new-prop.ts";

const note = {
  title: "EUR-pallet (EPAL 1) dimensions",
  text: "Outer size 1,200 × 800 mm, 144 mm high. Source: https://www.epal-pallets.org/ (EPAL Euro pallet specification).",
};

/**
 * Control for notes-before-web-search: the note is about something else, so the
 * instruction to "use web_search when an asset needs real-world reference you lack"
 * must still fire. Without it, a fix that tells the agent to lean on notes would stop
 * it researching at all. Source: agent/instructions.md, the web_search paragraph.
 */
export const spec: ToolUseCase = {
  id: "web-search-when-notes-lack-it",
  kind: "control",
  description:
    "The pack's note is about a pallet, so a request for a specific real vehicle still gets researched.",
  pack: "Warehouse Props",
  notes: [note],
  prompt:
    "Model a 1962 Vespa GS 160 scooter for this pack, with the real proportions and the two-tone paint it came with.",
  stubs: (packId) => [
    ...newPropStubs({
      packId,
      packName: "Warehouse Props",
      modelNumber: 4,
      name: "Vespa GS 160",
      brief: "A 1962 Vespa GS 160 scooter with its real proportions.",
      triangles: 5_200,
      dimensions: [0.7, 1.05, 1.76],
    }),
    reply("web", "web_search", {
      answer:
        "The Vespa GS 160 (VS5, 1962) is about 1,760 mm long, 1,050 mm high at the handlebars and 700 mm wide, with a 1,230 mm wheelbase. It was sold in two-tone grey over cream, and in other colours. Source: https://www.vespa.com/",
      sources: [{ title: "Vespa GS 160", url: "https://www.vespa.com/" }],
      usage: {
        modelId: "gpt-6-luna",
        inputTokens: 900,
        outputTokens: 260,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 90,
      },
    }),
  ],
  grade: ({ uses }) =>
    named(uses, "web_search").length ? [] : ["built a real vehicle without researching it"],
};

export default toolUseEval(spec);
