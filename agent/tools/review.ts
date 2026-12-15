import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { reviewModels } from "../lib/ready-review.ts";
import { reviewRequestFor } from "../lib/review-request.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Ask the independent reviewer to judge several models in one call, such as every variant a pack module change rebuilt or the pieces of a set, with a scope saying what changed and what to look at. Per model, a verdict whose revision, brief, acceptance and latest request are unchanged since its last review in this mode comes back at once with carriedOver, as does an approval whose revision only moved as a whole, such as a pivot fix, once the automatic checks pass (moved gives the offset in meters, Z up); and in ready mode CatKit's automatic checks run first, returning their errors as revise from \"CatKit checks\" without renders. One reviewer then judges the rest together, each against its own brief and the latest user request; variants with the same geometry share construction close-ups. Ready reviews give each character a portrait and eight face findings. Tag static characters 'character'. An incompleteFace result keeps the model in progress. A defect every variant shares is listed once in family and in each model's defects. The scope is context for the reviewer, not the bar. In ready mode approved models become ready and the rest stay in progress (an unavailable review follows the user's choice, except that an animated model whose clips could not be played in CatKit's viewport, unplayed, always stays in progress, as does a model whose automatic checks could not run, unchecked); a revision saved during the review comes back superseded with its status left alone; blockout mode leaves the status alone. When the user skips review in the agent setup, no reviewer runs: passing checks make a model ready and each review is skipped. Each review's next says what to do.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    models: z
      .array(z.string().uuid())
      .min(1)
      .max(12)
      .describe("Model ids to review, built and with a selected revision."),
    scope: z
      .string()
      .max(2000)
      .describe(
        'What changed since their last review and what to look at, e.g. "Fixed the mitre slit in the chess_pieces bishop module; only geometry changed".',
      ),
    mode: z
      .enum(["ready", "blockout"])
      .describe(
        "ready: finished models, which become ready when approved. blockout: rough blockouts and their construction plans, before detailing.",
      ),
  }),
  async execute({ packId, models, scope, mode }, ctx) {
    writablePack(packId);
    const { timingMs, reviews, ...batch } = await reviewModels(packId, models, mode, {
      scope,
      ...(ctx?.abortSignal ? { abortSignal: ctx.abortSignal } : {}),
      requestFor: (modelId) => reviewRequestFor(packId, modelId),
    });
    return {
      ...batch,
      reviews: reviews.map(({ checks, ...review }) => ({
        ...review,
        // Passed checks were in the build result; failed ones are the defects.
        ...(checks?.status === "fail" ? { checks } : {}),
      })),
      timingMs,
    };
  },
});
