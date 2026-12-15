import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { editModels, type BulkModelEdit } from "../../src/main/store.ts";
import { TRIANGLE_BUDGET_RANGE } from "../../src/shared/triangle-budget.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Change any number of models in one call: move them into folders, add or remove tags, or set their release role, triangle budget, collision or provenance. Each edit lists its models and the changes they share; null or omitted fields stay as they are. Edits apply in order, and nothing changes if a model ID is unknown or an edit is invalid. Find IDs with list_models. Names, briefs, status and revisions change per model with edit_model.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    edits: z
      .array(
        z.object({
          modelIds: z.array(z.string().uuid()).min(1),
          folder: z
            .string()
            .nullish()
            .describe('e.g. Props/Market; "" moves to the root, null keeps the current one.'),
          addTags: z.array(z.string()).nullish(),
          removeTags: z.array(z.string()).nullish(),
          role: z.enum(["deliverable", "scene-support"]).nullish(),
          triangleBudget: z
            .number()
            .int()
            .min(0)
            .max(TRIANGLE_BUDGET_RANGE[1])
            .nullish()
            .describe("0 goes back to the pack's budget."),
          collision: z.enum(["auto", "box", "convex", "trimesh", "none"]).nullish(),
          provenance: z
            .object({
              author: z.string().nullish(),
              license: z.string().nullish(),
              sourceUrl: z.string().nullish(),
            })
            .nullish()
            .describe("Replaces each model's whole provenance."),
        }),
      )
      .min(1),
  }),
  execute({ packId, edits }) {
    writablePack(packId);
    // Strict tool schemas make models send null for unused fields; null keeps the value.
    const cleaned = edits.map(({ collision, provenance, ...edit }) => {
      const kept = Object.fromEntries(
        Object.entries(edit).filter(([, value]) => value !== null && value !== undefined),
      ) as unknown as BulkModelEdit;
      if (collision) kept.collision = collision === "auto" ? null : collision;
      if (provenance)
        kept.provenance = Object.fromEntries(
          Object.entries(provenance).filter(([, value]) => typeof value === "string"),
        );
      return kept;
    });
    const pack = editModels(packId, cleaned);
    const folders = new Map<string, number>();
    for (const model of pack.models)
      folders.set(model.folder ?? "", (folders.get(model.folder ?? "") ?? 0) + 1);
    return {
      edited: new Set(edits.flatMap((edit) => edit.modelIds)).size,
      // The pack's folders afterwards, so a regroup can be checked without reading the pack.
      folders: Object.fromEntries([...folders].sort(([a], [b]) => a.localeCompare(b))),
    };
  },
});
