import type { Pack, PackModel } from "./pack.ts";

/**
 * The limit for a pack that sets none: the top of the polished-stylized range
 * (4,000–25,000 triangles). No stylized piece needs more, so it only catches
 * unprocessed output, such as a Tripo mesh of hundreds of thousands of triangles.
 * A pack that wants a tighter limit sets its own.
 */
export const DEFAULT_TRIANGLE_BUDGET = 25_000;

/** A budget is a whole number in this range. */
export const TRIANGLE_BUDGET_RANGE: readonly [number, number] = [1, 1_000_000];

export type BudgetSource = "model" | "pack" | "default";

export interface TriangleBudget {
  triangles: number;
  source: BudgetSource;
}

/** The limit a model is held to: its own budget, else the pack's, else the default. */
export function effectiveTriangleBudget(
  pack: Pick<Pack, "triangleBudget"> | undefined,
  model: Pick<PackModel, "triangleBudget"> | undefined,
): TriangleBudget {
  if (model?.triangleBudget) return { triangles: model.triangleBudget, source: "model" };
  if (pack?.triangleBudget) return { triangles: pack.triangleBudget, source: "pack" };
  return { triangles: DEFAULT_TRIANGLE_BUDGET, source: "default" };
}

/** Where a budget came from, as shown after its number. */
export const budgetSourceLabel: Record<BudgetSource, string> = {
  model: "model budget",
  pack: "pack budget",
  default: "default budget",
};

/** The saved form of an edit: a valid whole number, or null to go back to the level above. */
export function parseTriangleBudget(value: unknown): number | null {
  if (value === null || value === undefined || value === 0) return null;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < TRIANGLE_BUDGET_RANGE[0] ||
    value > TRIANGLE_BUDGET_RANGE[1]
  )
    throw new Error(
      `A triangle budget is a whole number from ${TRIANGLE_BUDGET_RANGE[0]} to ${TRIANGLE_BUDGET_RANGE[1].toLocaleString("en-US")}.`,
    );
  return value;
}
