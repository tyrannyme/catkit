import type { ModelRevision, PackModel } from "./pack.ts";

/** Compare an edit to its actual base; older imports fall back to the preceding saved version. */
export function comparisonRevision(
  model: PackModel,
  revision: ModelRevision,
): ModelRevision | undefined {
  if (revision.parentRevisionId)
    return model.revisions.find((item) => item.id === revision.parentRevisionId);
  const index = model.revisions.findIndex((item) => item.id === revision.id);
  return index > 0 ? model.revisions[index - 1] : undefined;
}
