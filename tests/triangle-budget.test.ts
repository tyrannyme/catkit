import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  addModel,
  createPack,
  getPack,
  releaseCheck,
  updateModel,
  updatePack,
} from "../src/main/store.ts";
import {
  DEFAULT_TRIANGLE_BUDGET,
  effectiveTriangleBudget,
  parseTriangleBudget,
} from "../src/shared/triangle-budget.ts";

const withData = (t: { after(callback: () => void): void }) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-budget-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
};

test("a model's budget beats the pack's, which beats the default", () => {
  assert.deepEqual(effectiveTriangleBudget({}, {}), {
    triangles: DEFAULT_TRIANGLE_BUDGET,
    source: "default",
  });
  assert.deepEqual(effectiveTriangleBudget(undefined, undefined), {
    triangles: 25_000,
    source: "default",
  });
  assert.deepEqual(effectiveTriangleBudget({ triangleBudget: 16_000 }, {}), {
    triangles: 16_000,
    source: "pack",
  });
  assert.deepEqual(effectiveTriangleBudget({ triangleBudget: 16_000 }, { triangleBudget: 2_600 }), {
    triangles: 2_600,
    source: "model",
  });
  // A model with no override of its own follows a change to the pack's.
  assert.equal(effectiveTriangleBudget({ triangleBudget: 4_000 }, {}).triangles, 4_000);
});

test("a budget is a whole number in range; 0 and null clear it", () => {
  assert.equal(parseTriangleBudget(12_000), 12_000);
  assert.equal(parseTriangleBudget(null), null);
  assert.equal(parseTriangleBudget(undefined), null);
  assert.equal(parseTriangleBudget(0), null);
  for (const bad of [-5, 1.5, 1_000_001, Number.NaN, "5000"])
    assert.throws(() => parseTriangleBudget(bad), /whole number from 1 to 1,000,000/);
});

test("pack and model budgets save, validate and clear through the store", (t) => {
  withData(t);
  const pack = createPack("Golems");
  const model = addModel(pack.id, "Golem");
  assert.equal(updatePack(pack.id, { triangleBudget: 16_000 }).triangleBudget, 16_000);
  assert.equal(getPack(pack.id).triangleBudget, 16_000);
  const saved = updateModel(pack.id, model.id, { triangleBudget: 2_600 });
  assert.equal(saved.models[0]!.triangleBudget, 2_600);
  assert.throws(() => updatePack(pack.id, { triangleBudget: 12.5 }), /whole number/);
  assert.throws(() => updateModel(pack.id, model.id, { triangleBudget: -1 }), /whole number/);
  assert.equal(getPack(pack.id).models[0]!.triangleBudget, 2_600);
  // An empty field goes back to the level above.
  assert.equal(
    updateModel(pack.id, model.id, { triangleBudget: null }).models[0]!.triangleBudget,
    undefined,
  );
  assert.equal("triangleBudget" in getPack(pack.id).models[0]!, false);
  assert.equal("triangleBudget" in updatePack(pack.id, { triangleBudget: null }), false);
  assert.equal(releaseCheck(pack.id).pieces.length, 1);
});
