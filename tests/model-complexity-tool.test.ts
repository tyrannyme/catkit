import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tool from "../agent/tools/model_complexity.ts";
import { createPack, addModel, addRevision, getPack } from "../src/main/store.ts";
import { inspectGlbComplexity } from "../src/shared/glb-complexity.ts";
import { comparisonRevision } from "../src/shared/model-comparison.ts";

test("agent reads identical UI metrics and branches without changing selected revision", async () => {
  const original = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-complexity-"));
  process.env.CATKIT_DATA_DIR = directory;
  try {
    const pack = createPack("Complexity fixture");
    const model = addModel(pack.id, "Tree");
    const bytes = fs.readFileSync(new URL("../fixtures/tree.glb", import.meta.url));
    const first = addRevision(pack.id, model.id, bytes, "import", "Base").models[0]!.revisions[0]!;
    const second = addRevision(pack.id, model.id, bytes, "blender", "Branch", {
      parentRevisionId: first.id,
    }).models[0]!.revisions[1]!;
    const third = addRevision(pack.id, model.id, bytes, "blender", "Earlier base", {
      parentRevisionId: first.id,
    }).models[0]!.revisions[2]!;
    const input = { packId: pack.id, modelId: model.id, partLimit: 3 };
    const result = await tool.execute!(input, {} as never);
    assert.ok("triangles" in result);
    const ui = inspectGlbComplexity(bytes);
    assert.equal(result.triangles, ui.triangles);
    assert.equal(result.exportedVertices, ui.exportedVertices);
    assert.equal(result.totalParts, ui.parts.length);
    assert.deepEqual(result.heaviestParts, ui.parts.slice(0, 3));
    assert.equal(result.comparison?.revisionId, first.id);
    assert.equal(result.comparison?.triangleDelta, 0);
    const previous = await tool.execute!({ ...input, revisionId: second.id }, {} as never);
    assert.ok("revisionId" in previous);
    assert.equal(previous.revisionId, second.id);
    assert.equal(getPack(pack.id).models[0]!.selectedRevisionId, third.id);
    assert.equal(comparisonRevision(getPack(pack.id).models[0]!, third)?.id, first.id);
    assert.throws(
      () => tool.execute!({ ...input, revisionId: crypto.randomUUID() }, {} as never),
      /revision not found/,
    );
    assert.throws(
      () => tool.execute!({ ...input, compareToRevisionId: crypto.randomUUID() }, {} as never),
      /Comparison revision/,
    );
  } finally {
    if (original === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = original;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
