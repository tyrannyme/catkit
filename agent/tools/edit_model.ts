import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, updateModel, updateModelReviews } from "../../src/main/store.ts";
import { acceptanceSchema, cleanAcceptance } from "../../src/shared/model-review.ts";
import type { PackModel } from "../../src/shared/pack.ts";
import { TRIANGLE_BUDGET_RANGE } from "../../src/shared/triangle-budget.ts";
import { reviewModel } from "../lib/ready-review.ts";
import { reviewRequestFor } from "../lib/review-request.ts";
import { modelDetails } from "../lib/model-details.ts";
import { writablePack } from "../lib/pack-access.ts";

function shown(packId: string, model: PackModel | undefined) {
  return model && modelDetails(getPack(packId), model);
}

export default defineTool({
  description:
    "Edit a model's name, visual brief, tags, triangle budget, acceptance criteria, review status, chosen GLB revision, release folder, deliverable/scene-support role, or provenance. Setting status ready reviews this one model the way the review tool does, so nothing becomes ready unreviewed: it is instant when the last review approved the selected revision with the same brief, acceptance and latest request (readyReview.carriedOver), or, once the automatic checks pass, when the selected revision is the last approved one moved as a whole, such as a pivot fix, with the same brief and acceptance (readyReview.moved gives the offset in meters, Z up); otherwise CatKit's automatic checks run first, and any error returns verdict revise from \"CatKit checks\" with no renders or reviewer; when they pass, an independent reviewer judges the renders against the brief and latest user request. If it finds defects, or cannot run and the user keeps unreviewed models in progress, the model stays in progress and readyReview says why. When the user skips review in the agent setup, passing checks mark it ready with readyReview.skipped and blockouts aren't reviewed. To review several models, such as every variant a pack module change rebuilt, use the review tool instead. blockoutReview asks the same reviewer whether a rough blockout and the brief's construction plan match the references before you detail it; status is unchanged.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    modelId: z.string().uuid(),
    name: z.string().optional(),
    brief: z.string().optional(),
    folder: z
      .string()
      .optional()
      .describe(
        "Logical folder for browsing and release exports, e.g. Props/Market. Empty moves to root. To change several models' folders, tags or other shared fields, use edit_models.",
      ),
    role: z
      .enum(["deliverable", "scene-support"])
      .optional()
      .describe("Scene support is included in project backups but excluded from default releases."),
    collision: z
      .enum(["auto", "box", "convex", "trimesh", "none"])
      .nullish()
      .describe(
        "What the model's release GLB collides as in Godot, when the shapes CatKit picks are wrong: a decal needs none, a pile the player only walks around can be a box. auto goes back to the shapes that fit; null or omitted keeps the current one. A moving jointed part gets its own shape that follows it, and a skinned piece one capsule on its root; box and convex apply to these too, but a trimesh can only be static, so moving parts get hulls.",
      ),
    provenance: z
      .object({
        author: z.string().optional(),
        license: z.string().optional(),
        sourceUrl: z.string().optional(),
      })
      .optional()
      .describe(
        "Replaces the model's whole provenance. Credit the user's own work from userProfile in pack_context.",
      ),
    tags: z.array(z.string()).optional(),
    triangleBudget: z
      .number()
      .int()
      .min(0)
      .max(TRIANGLE_BUDGET_RANGE[1])
      .nullish()
      .describe(
        "This model's triangle limit, for a brief that states one. 0 goes back to the pack's budget; null or omitted keeps the current one.",
      ),
    acceptance: acceptanceSchema
      .nullable()
      .optional()
      .describe(
        "Replaces the model's machine-checked acceptance criteria; {} clears them, null keeps them. They run with the automatic checks on every build and gate ready.",
      ),
    status: z.enum(["planned", "in-progress", "ready"]).optional(),
    selectedRevisionId: z
      .string()
      .uuid()
      .nullable()
      .optional()
      .describe("Revision to select. Null or omitted keeps the current selection."),
    blockoutReview: z
      .boolean()
      .optional()
      .describe(
        "Review the selected revision as a blockout against the references and the brief's construction plan, before detailing.",
      ),
  }),
  async execute({ packId, modelId, blockoutReview, acceptance, collision, ...patch }, ctx) {
    ctx?.abortSignal?.throwIfAborted();
    writablePack(packId);
    // Strict tool schemas make models send null for unused fields; null must not deselect.
    const defined = Object.fromEntries(
      Object.entries(patch).filter(
        ([key, value]) =>
          value !== undefined &&
          !((key === "selectedRevisionId" || key === "triangleBudget") && value === null),
      ),
    ) as Parameters<typeof updateModel>[2];
    if (collision) defined.collision = collision === "auto" ? null : collision;
    const reviewReady = defined.status === "ready";
    if (blockoutReview && reviewReady)
      throw new Error("Request a blockout review and ready status in separate edits.");
    const criteria = acceptance && cleanAcceptance(acceptance);
    // Apply the other edits first, so the review sees a new brief or selected revision.
    const { status: _ready, ...rest } = defined;
    updateModel(packId, modelId, blockoutReview || reviewReady ? rest : defined);
    // Saved once the edit has succeeded (an unknown revision fails it), and before a
    // review, which checks the new criteria.
    if (criteria) updateModelReviews(packId, modelId, { acceptance: criteria });
    const edited = shown(
      packId,
      getPack(packId).models.find((model) => model.id === modelId),
    );
    if (!blockoutReview && !reviewReady) return edited;
    const mode = blockoutReview ? "blockout" : "ready";
    const { timingMs, ...review } = await reviewModel(
      packId,
      modelId,
      mode,
      ctx?.abortSignal,
      reviewRequestFor(packId, modelId),
    );
    if (blockoutReview) return { ...edited, blockoutReview: review, timingMs };
    const model = getPack(packId).models.find((item) => item.id === modelId);
    return { ...shown(packId, model), readyReview: review, timingMs };
  },
});
