import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createBlenderPool } from "../src/engine/blender-pool.ts";
import { createScheduler } from "../src/engine/scheduler.ts";

test(
  "Flatpak gets the worker token through the parent pipe",
  { skip: process.platform !== "linux" && "Linux only" },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-flatpak-"));
    const exe = path.join(root, "flatpak");
    fs.writeFileSync(
      exe,
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "Blender 4.5.0"; exit; fi
case "$*" in *CATKIT_BLENDER_TOKEN*) exit 1;; esac
read -r token
echo "$token" > "$0.token"
echo "listening on 127.0.0.1:12345"
read -r line
`,
      { mode: 0o755 },
    );
    const previous = process.env.CATKIT_BLENDER;
    process.env.CATKIT_BLENDER = exe;
    const pool = createBlenderPool({ scheduler: createScheduler({ blender: 1 }) });
    t.after(() => {
      pool.close();
      if (previous === undefined) delete process.env.CATKIT_BLENDER;
      else process.env.CATKIT_BLENDER = previous;
      fs.rmSync(root, { recursive: true, force: true });
    });
    await pool.run({ owner: "test" }, async ({ token }) => {
      assert.ok(token);
      assert.equal(fs.readFileSync(exe + ".token", "utf8").trim(), token);
    });
  },
);
