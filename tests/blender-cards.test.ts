import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const blender = process.env.CATKIT_TEST_BLENDER ?? "blender";
const blenderAvailable = spawnSync(blender, ["--version"], { timeout: 10_000 }).status === 0;

test(
  "Card helpers paint cut-out atlases and build tufts, canopies and strips that export as double-sided MASK, and the foliage skill's code runs",
  {
    skip: blenderAvailable ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
    timeout: 90_000,
  },
  () => {
    const result = spawnSync(
      blender,
      [
        "--background",
        "--factory-startup",
        "--python-exit-code",
        "1",
        "--python",
        fileURLToPath(new URL("./blender_cards_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 80_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);
