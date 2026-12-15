import type { Pack, PackModel } from "../../src/shared/pack.ts";
import { effectiveTriangleBudget } from "../../src/shared/triangle-budget.ts";

/** How many of the newest revisions a model's details list, besides the selected one. */
export const shownRevisions = 5;

/**
 * A model as tool results show it. Every revision is about 900 characters, and a
 * model rebuilt 48 times sent 45K with each edit_model call, so the details keep
 * the newest revisions and the selected one and count the rest. The review history
 * is the next reviewer's context; the builder reads each review's result.
 */
export function modelDetails(pack: Pack, model: PackModel) {
  const { reviews: _reviews, revisions, ...rest } = model;
  const newest = revisions.slice(-shownRevisions);
  const selected = revisions.find((revision) => revision.id === model.selectedRevisionId);
  const shown = selected && !newest.includes(selected) ? [selected, ...newest] : newest;
  return {
    ...rest,
    revisionCount: revisions.length,
    revisions: shown,
    ...(revisions.length > shown.length && {
      revisionsOmitted: revisions.length - shown.length,
    }),
    effectiveTriangleBudget: effectiveTriangleBudget(pack, model),
  };
}
