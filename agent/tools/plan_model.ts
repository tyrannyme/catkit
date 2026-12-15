import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { addModels, getPack, updateModelReviews } from "../../src/main/store.ts";
import { acceptanceSchema, cleanAcceptance } from "../../src/shared/model-review.ts";
import { standInFile } from "../../src/shared/project-exports.ts";
import {
  effectiveTriangleBudget,
  TRIANGLE_BUDGET_RANGE,
} from "../../src/shared/triangle-budget.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Create a planned model in the pack with a name and a brief. This does not generate a 3D mesh. Set triangleBudget when the brief states a limit for this model. Declare acceptance criteria the build can be measured against: they run with CatKit's automatic checks after every create/refine and must pass before the model can be ready. To add several models at once, such as a whole asset list, use plan_models.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    name: z.string().min(1),
    brief: z.string().default(""),
    folder: z
      .string()
      .nullish()
      .describe("Folder for browsing and release exports, e.g. Props/Market; null for the root."),
    triangleBudget: z
      .number()
      .int()
      .min(TRIANGLE_BUDGET_RANGE[0])
      .max(TRIANGLE_BUDGET_RANGE[1])
      .nullish()
      .describe(
        "This model's triangle limit when the brief states one. Null uses the pack's budget (pack_context shows it).",
      ),
    acceptance: acceptanceSchema
      .nullable()
      .optional()
      .describe(
        "Machine-checked criteria, e.g. target size, required parts, parts that must touch or must not intersect, parts meant to float, and a voxel model's voxel size.",
      ),
  }),
  execute({ packId, name, brief, folder, triangleBudget, acceptance }) {
    writablePack(packId);
    const model = addModels(packId, [
      { name, brief, ...(folder && { folder }), ...(triangleBudget && { triangleBudget }) },
    ])[0]!;
    const criteria = acceptance ? cleanAcceptance(acceptance) : {};
    if (Object.keys(criteria).length)
      updateModelReviews(packId, model.id, { acceptance: criteria });
    const pack = getPack(packId);
    const planned = pack.models.find((item) => item.id === model.id)!;
    const exportsAs = standInFile(planned.name);
    return {
      ...planned,
      ...(exportsAs && { exportsAs }),
      effectiveTriangleBudget: effectiveTriangleBudget(pack, planned),
    };
  },
});
