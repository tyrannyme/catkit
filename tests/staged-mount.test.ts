import assert from "node:assert/strict";
import { test } from "node:test";
import { stagedStart } from "../src/renderer/staged-mount.ts";

const ids = Array.from({ length: 30 }, (_, index) => `block-${index}`);

test("a long history mounts newest first, a few blocks per step", () => {
  const mounted = new Set<string>();
  const starts: number[] = [];
  let start = ids.length;
  while (start > 0) {
    start = stagedStart(ids, mounted, 8);
    starts.push(start);
    for (const id of ids.slice(start)) mounted.add(id);
  }
  assert.deepEqual(starts, [22, 14, 6, 0]);
});

test("blocks already on screen stay while new ones join below them", () => {
  const mounted = new Set(ids.slice(10));
  // A live turn adds one block: it shows, nothing above it unmounts, and the rest of
  // the step's budget goes on older blocks.
  assert.equal(stagedStart([...ids, "live"], mounted, 8), 3);
  // All shown: a new block shows with them.
  assert.equal(stagedStart([...ids, "live"], new Set(ids), 8), 0);
});

test("a replay that replaces the saved chat starts again from its newest blocks", () => {
  const saved = new Set(["saved-0", "saved-1"]);
  assert.equal(stagedStart(ids, saved, 8), 22);
  assert.equal(stagedStart([], saved, 8), 0);
});
