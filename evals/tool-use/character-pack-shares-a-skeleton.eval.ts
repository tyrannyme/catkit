import { named } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { created, inspected, packIndex, planned, uuid } from "./world.ts";

const characters = [
  {
    number: 1,
    name: "Knight",
    brief: "A tall armoured knight, 1.85 m, animated with idle, walk and sword swing.",
  },
  {
    number: 2,
    name: "Squire",
    brief: "A short chibi squire, about 1 m, animated with idle, walk and sword swing.",
  },
];

/**
 * Bad. Before the standard humanoid, every animated character invented its own
 * skeleton through skinned-animation, so a pack's characters each got their own clips,
 * named their bones their own way and could not share a walk or be retargeted by a
 * buyer. A request for a character pack must lead to the humanoid-characters skill,
 * characters declared on the standard skeleton (acceptance.skeleton "humanoid") and the
 * clips written once, in a pack module.
 */
export const spec: ToolUseCase = {
  id: "character-pack-shares-a-skeleton",
  kind: "bad",
  description:
    "A pack of two animated characters loads humanoid-characters and declares the standard skeleton.",
  pack: "Castle Folk",
  prompt:
    "Make two animated characters for the pack: a tall knight and a short chibi squire. Both need an idle, a walk that moves them forward, and a sword swing.",
  stubs: (packId) => [
    reply(
      "pack",
      "pack_context",
      packIndex({ packId, name: "Castle Folk", palettes: [{ id: uuid(0x9a1), name: "Castle" }] }),
    ),
    ...characters.map((character) =>
      reply(
        `plan-${character.number}`,
        "plan_model",
        planned({ modelNumber: character.number, ...character }),
        {
          name: { pattern: character.name },
        },
      ),
    ),
    reply("plan", "plan_model", planned({ modelNumber: 1, ...characters[0]! })),
    reply("module", "pack_module", {
      name: "moveset",
      version: "5b1e0c9d2a7f",
      created: true,
      summary: "The pack's shared clips: idle, walk with root motion and swing.",
      lines: 120,
    }),
    ...characters.flatMap((character) => [
      reply(
        `create-${character.number}`,
        "blender_create_model",
        created({
          modelNumber: character.number,
          note: `First build of the ${character.name.toLowerCase()}.`,
          facts: { triangles: 3800, dimensions: [1.7, 0.4, character.number === 1 ? 1.85 : 1] },
        }),
        { modelId: { const: uuid(character.number) } },
      ),
      reply(
        `look-${character.number}`,
        "blender_inspect_model",
        inspected({
          modelNumber: character.number,
          revision: 1,
          size: [1.7, character.number === 1 ? 1.85 : 1, 0.4],
          triangles: 3800,
          objects: ["Body", "Helmet", "Sword"],
        }),
        { modelId: { const: uuid(character.number) } },
      ),
    ]),
  ],
  grade: ({ uses, skills }) => {
    const problems: string[] = [];
    if (!skills.includes("humanoid-characters")) problems.push("never loaded humanoid-characters");
    // Both characters, whether declared when planned or on an edit afterwards.
    const declared = new Set(
      named(uses, "plan_model", "edit_model")
        .filter(
          (use) =>
            (use.input.acceptance as { skeleton?: unknown } | undefined)?.skeleton === "humanoid",
        )
        .map((use) => String(use.input.modelId ?? use.input.name ?? use.input.brief)),
    );
    if (declared.size < characters.length)
      problems.push(
        `declared ${declared.size} of ${characters.length} characters on the standard humanoid skeleton`,
      );
    // The shared clips' pack module isn't graded: the turn stops at the concept image's
    // approval, before anything is built.
    return problems;
  },
  timeoutMs: 600_000,
};

export default toolUseEval(spec);
