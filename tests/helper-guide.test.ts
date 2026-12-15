import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { noBlender as skip } from "./shell.ts";

const file = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url));

test(
  "the guide's helpers are the ones a script gets, with their real parameters",
  {
    skip,
  },
  (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit helpers "));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const written = path.join(folder, "helpers.md");
    const { status, stdout, stderr } = spawnSync(
      process.env.CATKIT_BLENDER || "blender",
      [
        "--background",
        "--factory-startup",
        "--python-exit-code",
        "1",
        "--python",
        file("scripts/helper_guide.py"),
        "--",
        written,
      ],
      { encoding: "utf8" },
    );
    assert.equal(status, 0, `${stdout}\n${stderr}`);
    const text = (name: string) => fs.readFileSync(name, "utf8").replaceAll("\r\n", "\n");
    assert.equal(text(written), text(file("guide/helpers.md")), "Run pnpm guide:helpers.");
    // What the skills teach exists, under the name they use.
    const known = new Set(text(written).match(/\bcatkit_\w+/g));
    const pages = [file("guide"), file("agent/skills")].flatMap((folder) =>
      fs
        .readdirSync(folder, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".md"))
        .map((name) => path.join(folder, name)),
    );
    for (const page of pages)
      for (const name of text(page).match(/\bcatkit_\w+(?=\()/g) ?? [])
        assert.ok(known.has(name), `${path.relative(file("."), page)} names ${name}`);
  },
);
