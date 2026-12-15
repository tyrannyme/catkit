import assert from "node:assert/strict";
import { test } from "node:test";
import { committedValue } from "../src/renderer/number-commit.ts";

test("a field that shows a rounded value saves nothing when left unchanged", () => {
  // A gizmo rotation in degrees has more decimals than the field shows.
  assert.equal(committedValue(37.163, 37.16314159), null);
  assert.equal(committedValue(0, 0.0000004), null);
  assert.equal(committedValue(37.2, 37.16314159), 37.2);
});

test("clearing a field or entering nothing saves nothing", () => {
  assert.equal(committedValue(null, 1.5), null);
  assert.equal(committedValue(Number.NaN, 1.5), null);
});
