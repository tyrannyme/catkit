import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import complexity from "../agent/tools/model_complexity.ts";
import release from "../agent/tools/prepare_release.ts";
import create from "../agent/tools/blender_create_model.ts";
import refine from "../agent/tools/blender_refine_model.ts";

function schema(tool: { inputSchema: unknown }) {
  assert.ok(tool.inputSchema instanceof z.ZodType);
  return tool.inputSchema;
}

test("strict providers can explicitly mark unused lookup and palette fields as null", () => {
  const packId = crypto.randomUUID();
  const modelId = crypto.randomUUID();
  assert.ok(
    schema(complexity).safeParse({
      packId,
      modelId,
      revisionId: null,
      compareToRevisionId: null,
      partLimit: 10,
    }).success,
  );
  // The release check only reads the pack.
  assert.ok(schema(release).safeParse({ packId }).success);
  const job = {
    packId,
    modelId,
    paletteId: null,
    note: "Fixture",
    userPrompt: "Make a barrel",
    code: "pass",
    referenceIds: [],
    preview: true,
  };
  assert.ok(schema(create).safeParse(job).success);
  assert.ok(schema(refine).safeParse(job).success);
  assert.ok(
    schema(refine).safeParse({
      ...job,
      code: null,
      edits: [{ oldText: "pass", newText: "print()" }],
      rebuild: null,
    }).success,
  );
  assert.equal(
    schema(complexity).safeParse({ packId: null, modelId }).success,
    false,
    "Required identity stays required",
  );
});
