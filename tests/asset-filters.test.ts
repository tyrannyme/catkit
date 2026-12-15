import assert from "node:assert/strict";
import { test } from "node:test";
import type { PackModel } from "../src/shared/pack.ts";
import {
  folderTree,
  groupLabel,
  inFolder,
  matchesStatus,
  needsChanges,
} from "../src/renderer/asset-filters.ts";

const model = (patch: Partial<PackModel>) => ({ status: "planned", ...patch }) as PackModel;
const review = (verdict: "ready" | "revise") => ({
  mode: "ready" as const,
  revisionId: "r",
  verdict,
  defects: [],
  reviewer: "Sol",
  at: "2026-10-30T00:00:00Z",
});

test("needs changes means the latest review asked for changes and the model isn't ready", () => {
  assert.equal(needsChanges(model({ status: "in-progress", reviews: [review("revise")] })), true);
  assert.equal(
    needsChanges(model({ status: "in-progress", reviews: [review("revise"), review("ready")] })),
    false,
  );
  assert.equal(needsChanges(model({ status: "ready", reviews: [review("revise")] })), false);
  assert.equal(needsChanges(model({ status: "in-progress" })), false);
  assert.equal(
    matchesStatus(model({ status: "in-progress", reviews: [review("revise")] }), "needs-changes"),
    true,
  );
  assert.equal(matchesStatus(model({ status: "ready" }), "in-progress"), false);
  assert.equal(matchesStatus(model({ status: "ready" }), "all"), true);
});

test("a folder holds the models in every folder below it", () => {
  const storage = { folder: "Workshop/Storage" };
  assert.equal(inFolder(storage, "Workshop"), true);
  assert.equal(inFolder(storage, "Workshop/Storage"), true);
  assert.equal(inFolder(storage, "Work"), false);
  assert.equal(inFolder(storage, ""), false);
  assert.equal(inFolder({}, ""), true);
  assert.equal(inFolder({}, null), true);
});

test("the folder tree counts each folder's models and sorts by name", () => {
  const tree = folderTree([
    { folder: "Workshop/Storage" },
    { folder: "Workshop/Storage" },
    { folder: "Workshop/Dressing" },
    { folder: "Golems" },
    {},
  ]);
  assert.deepEqual(
    tree.map((node) => [node.path, node.count, node.children.map((child) => child.name)]),
    [
      ["Golems", 1, []],
      ["Workshop", 3, ["Dressing", "Storage"]],
    ],
  );
  assert.equal(tree[1]!.children[1]!.count, 2);
});

test("groups inside a chosen folder are named by the rest of their path", () => {
  assert.equal(groupLabel("Workshop/Storage", "Workshop"), "Storage");
  assert.equal(groupLabel("Workshop", "Workshop"), "Workshop");
  assert.equal(groupLabel("Workshop/Storage", null), "Workshop/Storage");
  assert.equal(groupLabel("", null), "Unfiled");
});

test('a folder literally named "all" filters its own subtree', () => {
  assert.equal(inFolder({ folder: "Workshop" }, "all"), false);
  assert.equal(inFolder({}, "all"), false);
  assert.equal(inFolder({ folder: "all" }, "all"), true);
  assert.equal(inFolder({ folder: "all/Storage" }, "all"), true);
  assert.equal(groupLabel("all/Storage", "all"), "Storage");
});
