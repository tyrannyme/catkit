import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chooseSavePath } from "./save-path.ts";

const options = {
  title: "Build store ZIP",
  defaultPath: "MiniPack_v1.0.zip",
  filters: [{ name: "ZIP archive", extensions: ["zip"] }],
};

test("development builds save into CATKIT_SAVE_DIR without a dialog", async () => {
  const directory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "catkit-save-")), "exports");
  let shown = 0;
  const show = async () => {
    shown += 1;
    return { canceled: false, filePath: "/chosen/MiniPack_v1.0.zip" };
  };
  try {
    assert.equal(
      await chooseSavePath(options, { packaged: false, show }, directory),
      path.join(directory, "MiniPack_v1.0.zip"),
    );
    assert.ok(fs.statSync(directory).isDirectory());
    assert.equal(shown, 0);
    // A packaged app always asks, and so does a development build without the folder.
    assert.equal(
      await chooseSavePath(options, { packaged: true, show }, directory),
      "/chosen/MiniPack_v1.0.zip",
    );
    assert.equal(
      await chooseSavePath(options, { packaged: false, show }, ""),
      "/chosen/MiniPack_v1.0.zip",
    );
    assert.equal(shown, 2);
    assert.equal(
      await chooseSavePath(options, {
        packaged: true,
        show: async () => ({ canceled: true }),
      }),
      null,
    );
  } finally {
    fs.rmSync(path.dirname(directory), { recursive: true, force: true });
  }
});
