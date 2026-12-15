import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { codexSignedIn } from "./codex-login.ts";

test("Codex counts as signed in once its auth.json exists", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-codex-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(codexSignedIn(home), false);
  fs.mkdirSync(path.join(home, ".codex"));
  assert.equal(codexSignedIn(home), false);
  fs.writeFileSync(path.join(home, ".codex", "auth.json"), "{}");
  assert.equal(codexSignedIn(home), true);
});
