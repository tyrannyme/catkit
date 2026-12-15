import assert from "node:assert/strict";
import { test } from "node:test";
import { imageModelInfo } from "../src/shared/image-models.ts";
import {
  generationPlan,
  startingFaceLimit,
  tripoFaceLimitRange,
} from "../src/shared/tripo-generation.ts";
import { effectiveTriangleBudget } from "../src/shared/triangle-budget.ts";

const text = { source: "text", prompt: "A fox" } as const;

test("the starting triangle limit is the budget, held within the version's range", () => {
  assert.equal(startingFaceLimit(25_000, "v3.1-20260211"), 25_000);
  assert.equal(startingFaceLimit(25_000, "P1-20260311"), 20_000);
  assert.equal(startingFaceLimit(25_000, "P2-20260801"), 25_000);
  assert.equal(startingFaceLimit(10, "P2-20260801"), 48);
  assert.equal(startingFaceLimit(2_000_000, "v3.1-20260211"), 1_500_000);
  assert.equal(startingFaceLimit(2_000_000, "v3.0-20250812"), 1_000_000);
  assert.equal(startingFaceLimit(100, "P1-20260311", true), 500);
  assert.deepEqual(tripoFaceLimitRange("v2.5-20250123", false), [1, 500_000]);
});

test("the dialog and the tool plan a generation the same way", () => {
  const model = effectiveTriangleBudget({ triangleBudget: 4_000 }, undefined);
  const plan = generationPlan({ ...text, model: "P1-20260311" }, model);
  assert.equal(plan.faceLimit, 4_000);
  assert.equal(plan.estimate, 110);
  assert.equal(plan.note, undefined);
  const clamped = generationPlan(
    { ...text, model: "P1-20260311" },
    effectiveTriangleBudget({ triangleBudget: 30_000 }, undefined),
  );
  assert.equal(clamped.faceLimit, 20_000);
  assert.match(clamped.note ?? "", /pack budget is 30,000 triangles, outside P1-20260311's range/);
  assert.throws(
    () => generationPlan({ ...text, faceLimit: 60_000, model: "P2-20260801" }, model),
    /48–50,000/,
  );
  assert.throws(() => generationPlan({ source: "text" }, model), /needs a prompt/);
  assert.throws(
    () =>
      generationPlan({ source: "multiview", views: [{ view: "front", referenceId: "a" }] }, model),
    /front view and at least one other/,
  );
  assert.throws(
    () => generationPlan({ ...text, model: "v2.5-20250123", textureQuality: "detailed" }, model),
    /v3.0 or later/,
  );
  assert.equal(
    generationPlan({ ...text, model: "v3.1-20260211", texture: false }, model).estimate,
    10,
  );
  // P2, the game-topology model, is the default.
  assert.equal(generationPlan(text, model).model, "P2-20260801");
});

test("an image model's aspect ratios come from its supported parameters", () => {
  const model = {
    id: "a/b",
    name: "B",
    supported_parameters: { aspect_ratio: { type: "enum", values: ["1:1", "16:9", "auto", 3] } },
  };
  assert.deepEqual(imageModelInfo(model).aspectRatios, ["1:1", "16:9"]);
  assert.deepEqual(imageModelInfo({ id: "a/c", name: "C" }).aspectRatios, []);
});
