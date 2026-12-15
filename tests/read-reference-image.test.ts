import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { addModel, addModelReference, addReference, createPack } from "../src/main/store.ts";
import readReference from "../agent/tools/read_reference_image.ts";

test("stored references reach vision with their pack or model scope", async () => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-reference-test-"));
  process.env.CATKIT_DATA_DIR = directory;
  const pixel =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  try {
    const pack = createPack("Reference test");
    const updated = addReference(pack.id, "Palette", pixel, "image/png");
    const model = addModel(pack.id, "Lantern", "Warm light");
    const withModelReference = addModelReference(pack.id, model.id, "Handle", pixel, "image/png");
    const references = [
      [updated.references[0]!.id, "pack"],
      [withModelReference.models[0]!.references[0]!.id, "model: Lantern"],
    ];
    assert.ok(readReference.execute);
    assert.ok(readReference.toModelOutput);
    for (const [referenceId, scope] of references) {
      const result = await readReference.execute(
        { packId: pack.id, referenceId: referenceId! },
        {} as never,
      );
      assert.ok("scope" in result, "Expected a single reference result");
      assert.equal(result.scope, scope);
      assert.equal(result.base64, pixel);
      const output = await readReference.toModelOutput(result);
      assert.equal(output.type, "content");
      if (output.type !== "content") throw new Error("Expected multimodal content");
      assert.deepEqual(output.value[1], {
        type: "file",
        data: { type: "data", data: pixel },
        mediaType: "image/png",
      });
    }
    const otherPack = createPack("Other");
    assert.throws(
      () =>
        readReference.execute!(
          { packId: otherPack.id, referenceId: updated.references[0]!.id },
          {} as never,
        ),
      /Reference not found/,
    );
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
