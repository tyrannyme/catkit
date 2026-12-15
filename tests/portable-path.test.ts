import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeModelFolder, releaseSlug } from "../src/shared/project-exports.ts";
import { safeArchivePath } from "../src/main/project-archives.ts";

test("archives and release folders reject Windows devices and aliased filenames", () => {
  for (const name of [
    "CON",
    "nul.png",
    "COM1",
    "LPT9.txt",
    "COM¹",
    "trailing.",
    "trailing ",
    "bad?name",
    "bad|name",
  ]) {
    assert.throws(() => safeArchivePath(`models/${name}/asset.glb`), /Unsafe archive path/);
    assert.throws(() => normalizeModelFolder(`Models/${name}/Child`), /Choose another name/);
  }
  assert.equal(normalizeModelFolder("Props\\Wood"), "Props/Wood");
  assert.equal(safeArchivePath("models/wood.glb"), "models/wood.glb");
  assert.equal(releaseSlug("CON"), "con-asset");
  assert.equal(releaseSlug("console"), "console");
});
