import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { addModels } from "../../src/main/store.ts";
import { standInFile } from "../../src/shared/project-exports.ts";
import { TRIANGLE_BUDGET_RANGE } from "../../src/shared/triangle-budget.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Add up to 100 planned models in one call, such as a whole asset list, each with a short brief and its folder. This does not generate meshes. Returns each new model's id. Nothing is added if any entry is invalid. Declare acceptance criteria later with edit_model when you build a model; use plan_model for one model you are about to build.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    models: z
      .array(
        z.object({
          name: z.string().min(1),
          brief: z.string().nullish(),
          folder: z
            .string()
            .nullish()
            .describe("e.g. Props/Market; null for the root. Subfolders nest under their parent."),
          tags: z.array(z.string()).nullish(),
          triangleBudget: z
            .number()
            .int()
            .min(TRIANGLE_BUDGET_RANGE[0])
            .max(TRIANGLE_BUDGET_RANGE[1])
            .nullish()
            .describe("Only when the brief states a limit; null uses the pack's budget."),
        }),
      )
      .min(1)
      .max(100),
  }),
  execute({ packId, models }) {
    writablePack(packId);
    const added = addModels(
      packId,
      models.map(({ name, brief, folder, tags, triangleBudget }) => ({
        name,
        brief: brief ?? "",
        ...(folder && { folder }),
        ...(tags && { tags }),
        ...(triangleBudget && { triangleBudget }),
      })),
    );
    return {
      planned: added.map(({ id, name, folder }) => {
        const exportsAs = standInFile(name);
        return { id, name, ...(folder && { folder }), ...(exportsAs && { exportsAs }) };
      }),
    };
  },
});
