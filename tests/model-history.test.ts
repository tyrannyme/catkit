import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetMeters, reviewHistory, revisionVerdicts } from "../src/renderer/model-history.ts";
import type { GlbComplexity } from "../src/shared/glb-complexity.ts";
import type { PackModel } from "../src/shared/pack.ts";
import { DEFAULT_TRIANGLE_BUDGET, type TriangleBudget } from "../src/shared/triangle-budget.ts";

const review = (revisionId: string, verdict: "ready" | "revise") => ({
  mode: "ready" as const,
  revisionId,
  verdict,
  defects: verdict === "revise" ? ["The slit reads as a raised strip."] : [],
  reviewer: "GPT-6.1 Sol",
  at: "2026-10-08T17:33:46.414Z",
});

const model = {
  revisions: [{ id: "r6" }, { id: "r7" }, { id: "r8" }],
  reviews: [
    review("r6", "revise"),
    review("r7", "revise"),
    review("r7", "revise"),
    review("r8", "ready"),
  ],
  acceptance: { maxMaterials: 1 },
} as unknown as PackModel;

test("each reviewed revision keeps its latest verdict", () => {
  const verdicts = revisionVerdicts(model);
  assert.deepEqual(
    [...verdicts],
    [
      ["r6", "revise"],
      ["r7", "revise"],
      ["r8", "ready"],
    ],
  );
  const changed = { ...model, reviews: [...model.reviews!, review("r7", "ready")] };
  assert.equal(revisionVerdicts(changed).get("r7"), "ready");
});

test("review history is newest first with the version each judged", () => {
  const history = reviewHistory(model);
  assert.deepEqual(
    history.map((entry) => [entry.version, entry.review.verdict]),
    [
      [3, "ready"],
      [2, "revise"],
      [2, "revise"],
      [1, "revise"],
    ],
  );
  const removed = { ...model, revisions: [{ id: "r8" }] } as unknown as PackModel;
  assert.equal(reviewHistory(removed).at(-1)!.version, null);
});

test("triangles are measured against the effective budget; materials against the acceptance", () => {
  const complexity = { triangles: 554, uniqueMaterials: 1 } as GlbComplexity;
  const meters = (triangleBudget: TriangleBudget, subject = model) =>
    budgetMeters(subject, complexity, triangleBudget).map(({ label, value, max, note }) => [
      label,
      value,
      max,
      note,
    ]);
  assert.deepEqual(meters({ triangles: 800, source: "model" }), [
    ["Triangles", 554, 800, undefined],
    ["Materials", 1, 1, undefined],
  ]);
  assert.deepEqual(meters({ triangles: 16_000, source: "pack" })[0], [
    "Triangles",
    554,
    16_000,
    "The pack's triangle budget",
  ]);
  const loose = { ...model, acceptance: undefined } as unknown as PackModel;
  assert.deepEqual(meters({ triangles: DEFAULT_TRIANGLE_BUDGET, source: "default" }, loose), [
    ["Triangles", 554, 25_000, "The default budget; set one on the pack or this model"],
    ["Materials", 1, 1, "Pack default; set a budget in the brief"],
  ]);
});
