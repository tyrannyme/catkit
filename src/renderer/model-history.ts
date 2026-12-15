import type { PackModel } from "@shared/pack.ts";
import type { ModelReviewRecord } from "@shared/model-review.ts";
import type { GlbComplexity } from "@shared/glb-complexity.ts";
import type { TriangleBudget } from "../shared/triangle-budget.ts";

export type Verdict = ModelReviewRecord["verdict"];

/** The latest review verdict of each reviewed revision. */
export function revisionVerdicts(model: PackModel): Map<string, Verdict> {
  const verdicts = new Map<string, Verdict>();
  // Reviews are kept oldest first, so later ones win.
  for (const review of model.reviews ?? []) verdicts.set(review.revisionId, review.verdict);
  return verdicts;
}

export type ReviewEntry = {
  review: ModelReviewRecord;
  /** The 1-based version it judged, or null when that revision is gone. */
  version: number | null;
};

/** The model's reviews, newest first, with the version each one judged. */
export function reviewHistory(model: PackModel): ReviewEntry[] {
  return [...(model.reviews ?? [])].reverse().map((review) => {
    const index = model.revisions.findIndex((revision) => revision.id === review.revisionId);
    return { review, version: index < 0 ? null : index + 1 };
  });
}

export type Meter = {
  label: string;
  value: number;
  /** The limit it is measured against; null when there is none to fill a bar. */
  max: number | null;
  /** Where a limit that is not the model's own comes from, shown on hover. */
  note?: string;
};

/** Triangles against the effective budget, and materials against the acceptance or the pack's one. */
export function budgetMeters(
  model: PackModel,
  complexity: GlbComplexity,
  triangleBudget: TriangleBudget,
): Meter[] {
  const materials = model.acceptance?.maxMaterials;
  return [
    {
      label: "Triangles",
      value: complexity.triangles,
      max: triangleBudget.triangles,
      ...(triangleBudget.source === "pack" ? { note: "The pack's triangle budget" } : {}),
      ...(triangleBudget.source === "default"
        ? { note: "The default budget; set one on the pack or this model" }
        : {}),
    },
    {
      label: "Materials",
      value: complexity.uniqueMaterials,
      // The pack rules want one palette-atlas material.
      max: materials ?? 1,
      ...(materials === undefined ? { note: "Pack default; set a budget in the brief" } : {}),
    },
  ];
}
