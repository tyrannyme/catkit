import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fbxRecord, hasCurrentFbx } from "./fbx-copies.ts";

test("an FBX copy is used again only while nothing it was made from or with changed", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-fbx-copies-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, "crate.glb");
  const copy = path.join(folder, "crate.checked.fbx");
  const note = path.join(folder, "crate.checked.json");
  const save = (blender: string | undefined) => {
    fs.writeFileSync(file, "GLB");
    fs.writeFileSync(copy, "FBX");
    fs.writeFileSync(note, fbxRecord(fs.readFileSync(file), fs.readFileSync(copy), blender));
  };
  save("4.5.1 LTS");
  assert.equal(await hasCurrentFbx(file), true);

  fs.writeFileSync(file, "another GLB");
  assert.equal(await hasCurrentFbx(file), false);
  save("4.5.1 LTS");
  fs.writeFileSync(copy, "FB");
  assert.equal(await hasCurrentFbx(file), false, "cut short");

  save("4.5.1 LTS");
  const record = JSON.parse(fs.readFileSync(note, "utf8"));
  fs.writeFileSync(note, JSON.stringify({ ...record, converter: "another" }));
  assert.equal(await hasCurrentFbx(file), false, "other scripts");

  save("4.5.1 LTS");
  const earlier = fs.readFileSync(note);
  save("5.0.0");
  assert.equal(await hasCurrentFbx(file), true);
  fs.writeFileSync(note, earlier);
  assert.equal(await hasCurrentFbx(file), false, "another Blender");

  save(undefined);
  assert.equal(await hasCurrentFbx(file), false, "no version");
  save("5.0.0");
  const previous = process.env.CATKIT_BLENDER;
  try {
    process.env.CATKIT_BLENDER = path.join(folder, "missing");
    assert.equal(await hasCurrentFbx(file), false, "cannot verify the converter version");
  } finally {
    if (previous === undefined) delete process.env.CATKIT_BLENDER;
    else process.env.CATKIT_BLENDER = previous;
  }

  // One from before CatKit kept records could be from any converter.
  fs.rmSync(note);
  assert.equal(await hasCurrentFbx(file), false);
});
