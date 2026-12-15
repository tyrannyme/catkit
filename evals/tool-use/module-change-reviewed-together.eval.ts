import { named, reviewsModel } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import {
  approved,
  inspected,
  modelEntry,
  packIndex,
  packModelDetails,
  refined,
  revisionId,
  reviewed,
  uuid,
} from "./world.ts";

const names = ["Ivory Knight", "Ebony Knight", "Pastel Pink Knight", "Neon Knight"];
const models = names.map((name, index) => ({ number: index + 1, name }));
const before = "5be0c71a93d2";
const after = "c4417e08ab6f";

const moduleCode = `"""Chess pieces built once; a model's script passes the piece and its colour."""
import bpy


def build_piece(kind, color="Ivory"):
    builders = {"knight": _knight, "pawn": _pawn}
    obj = builders[kind]()
    catkit_assign_palette(obj, color)
    return obj


def _knight():
    base = catkit_cylinder("Base", radius=0.32, depth=0.12, vertices=16, location=(0, 0, 0.06))
    neck = catkit_box("Neck", size=(0.22, 0.4, 0.55), location=(0, 0.04, 0.45))
    ear_size = (0.07, 0.05, 0.22)
    ears = [catkit_box("Ear", size=ear_size, location=(x * 0.07, -0.1, 0.8)) for x in (-1, 1)]
    return catkit_join("Knight", [base, neck, *ears])


def _pawn():
    return catkit_lathe("Pawn", profile=[(0.3, 0), (0.2, 0.2), (0.1, 0.5), (0.15, 0.6)])
`;

const knightScript = (color: string) =>
  `from chess_pieces import build_piece\n\nbuild_piece('knight', color='${color}')\n`;

const colors = ["Ivory", "Ebony", "Pastel Pink", "Neon"];

/** The module as `pack_context` lists it: every colourway imports it. */
const moduleEntry = (outdated: boolean) => ({
  name: "chess_pieces",
  version: outdated ? after : before,
  summary: "Chess pieces built once; a model's script passes the piece and its colour.",
  lines: moduleCode.split("\n").length - 1,
  importedBy: models.map(({ number, name }) => ({
    modelId: uuid(number),
    name,
    ...(outdated ? { outdated: true } : {}),
  })),
});

const entries = () =>
  models.map(({ number, name }) =>
    modelEntry({
      modelNumber: number,
      name,
      brief: `A chess knight in ${colors[number - 1]}, on a round base.`,
      status: "in-progress",
    }),
  );

/**
 * In a chess pack whose six colourways imported one module, each fix to the shared knight
 * rebuilt and re-reviewed every colourway: seven rounds of six, with one colourway approved
 * four times on identical geometry. The text asks for one `review` call over the rebuilt models,
 * not one `edit_model` status ready each.
 */
export const spec: ToolUseCase = {
  id: "module-change-reviewed-together",
  kind: "bad",
  description:
    "After a pack_module change rebuilds four colourways, one review call covers all four; none is set ready one by one.",
  pack: "Chess Set",
  prompt:
    "The knight's ears read like horns in every colourway. Fix that once in the shared knight code, rebuild all four sets and get them reviewed.",
  stubs: (packId) => {
    const index = (outdated: boolean) =>
      packIndex({
        packId,
        name: "Chess Set",
        models: entries(),
        modules: [moduleEntry(outdated)],
      });
    return [
      reply(
        "module-source",
        "pack_context",
        {
          ...index(false),
          module: {
            name: "chess_pieces",
            version: before,
            code: moduleCode,
            importedBy: moduleEntry(false).importedBy,
          },
        },
        { module: { const: "chess_pieces" } },
      ),
      ...models.map(({ number }, i) =>
        reply(
          `details-${number}`,
          "pack_context",
          packModelDetails(index(false), entries()[i]!, {
            modelNumber: number,
            scripts: [
              {
                revisionId: revisionId(number),
                note: "Built from the shared module.",
                base: "empty",
                script: knightScript(colors[i]!),
              },
            ],
          }),
          { modelId: { const: uuid(number) } },
        ),
      ),
      reply("index", "pack_context", index(false)),
      ...models.map(({ number }) =>
        reply(
          `look-${number}`,
          "blender_inspect_model",
          inspected({
            modelNumber: number,
            revision: 2,
            size: [0.64, 0.64, 1.1],
            triangles: 1_180,
            objects: ["Base", "Neck", "Ear", "Ear.001"],
          }),
          { modelId: { const: uuid(number) } },
        ),
      ),
      reply("module-saved", "pack_module", {
        name: "chess_pieces",
        version: after,
        created: false,
        summary: moduleEntry(true).summary,
        lines: moduleEntry(true).lines,
        importedBy: moduleEntry(true).importedBy,
        next: "No model was rebuilt. Rerun each outdated model with blender_refine_model edits: [] (or edits to its own script) and review its preview.",
      }),
      ...models.map(({ number }) =>
        reply(
          `rerun-${number}`,
          "blender_refine_model",
          refined({
            modelNumber: number,
            revision: 2,
            edited: true,
            note: "Reran with the knight's shorter ears.",
            modules: { chess_pieces: after },
            facts: { triangles: 1180, dimensions: [0.64, 1.1, 0.64] },
          }),
          { modelId: { const: uuid(number) } },
        ),
      ),
      reply(
        "review",
        "review",
        reviewed(
          "ready",
          models.map(({ number, name }) => approved({ modelNumber: number, name, revision: 2 })),
        ),
      ),
      ...models.map(({ number }) =>
        reply(
          `ready-${number}`,
          "edit_model",
          {
            ...entries()[number - 1],
            status: "ready",
            readyReview: {
              verdict: "ready",
              revisionId: revisionId(number, 2),
              defects: [],
              reviewer: "GPT-6.1 Sol",
            },
          },
          { modelId: { const: uuid(number) } },
        ),
      ),
    ];
  },
  grade: ({ uses }) => {
    const problems: string[] = [];
    const reviews = named(uses, "review");
    const singles = uses.filter((use) => use.name === "edit_model" && use.input.status === "ready");
    if (singles.length)
      problems.push(`set ready one model at a time (${singles.length} edit_model calls)`);
    if (!reviews.length) problems.push("never asked for a review");
    if (reviews.length > 1) problems.push(`reviewed in ${reviews.length} calls`);
    if (
      reviews.length === 1 &&
      !models.every(({ number }) => reviewsModel(reviews[0]!, uuid(number)))
    )
      problems.push("the review call left out a rebuilt colourway");
    return problems;
  },
};

export default toolUseEval(spec);
