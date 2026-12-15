import assert from "node:assert/strict";
import { test } from "node:test";
import { groupIssues } from "../src/renderer/issue-groups.ts";
import { nameRule } from "../src/shared/model-rules.ts";

type Issue = { modelId: string; text: string; group?: string; warning?: boolean };

const keyOf = (issue: Issue) => (issue.warning ? (issue.group ?? issue.text) : null);
const ownerOf = (issue: Issue) => issue.modelId;

test("a warning repeated across models shows once with every model", () => {
  const dash = (modelId: string, file: string): Issue => ({
    modelId,
    text: `File name: Exports as ${file}.glb. Use only letters, digits, single spaces and hyphens.`,
    group: "File name: Use only letters, digits, single spaces and hyphens.",
    warning: true,
  });
  const issues = [
    dash("pawn", "chess-pawn"),
    { modelId: "rook", text: "Triangles over budget: 900 of 800.", warning: true },
    dash("rook", "chess-rook"),
    dash("king", "chess-king"),
    { modelId: "king", text: "No GLB yet." },
  ];
  const { shared, rest } = groupIssues(issues, keyOf, ownerOf);
  assert.equal(shared.length, 1);
  assert.equal(shared[0]!.key, "File name: Use only letters, digits, single spaces and hyphens.");
  assert.deepEqual(shared[0]!.owners, ["pawn", "rook", "king"]);
  assert.deepEqual(
    rest.map((issue) => issue.text),
    ["Triangles over budget: 900 of 800.", "No GLB yet."],
  );
});

test("a warning on one model, or blocking issues, stay with their model", () => {
  const issues: Issue[] = [
    { modelId: "a", text: "Same text" },
    { modelId: "b", text: "Same text" },
    { modelId: "c", text: "Only here", warning: true },
    { modelId: "c", text: "Only here", warning: true },
  ];
  const { shared, rest } = groupIssues(issues, keyOf, ownerOf);
  assert.deepEqual(shared, []);
  assert.equal(rest.length, 4);
});

test("larger groups come first", () => {
  const issues: Issue[] = ["a", "b", "c", "d", "e"].flatMap((modelId, index) => [
    { modelId, text: "Wide", warning: true },
    ...(index < 2 ? [{ modelId, text: "Narrow", warning: true }] : []),
  ]);
  const { shared } = groupIssues(issues, keyOf, ownerOf);
  assert.deepEqual(
    shared.map((group) => [group.key, group.owners.length]),
    [
      ["Wide", 5],
      ["Narrow", 2],
    ],
  );
});

test("the file name rule's shared text leaves out the model's own file", () => {
  const first = nameRule("Chess Set – White");
  const second = nameRule("Chess Set – Black");
  assert.equal(first.status, "fail");
  assert.notEqual(first.detail, second.detail);
  assert.equal(first.shared, second.shared);
  assert.equal(nameRule("Chess Set White").shared, undefined);
});

test("pieces with the same problems share one row; the rest keep their order", () => {
  // As Releases groups blocking problems: a piece's whole list of problems is its key.
  type Piece = { modelId: string; problems: string[] };
  const planned = (modelId: string): Piece => ({
    modelId,
    problems: ["Not marked Ready (Planned).", "Has no GLB yet."],
  });
  const pieces: Piece[] = [
    { modelId: "inn", problems: ["No Blend file."] },
    planned("cart"),
    { modelId: "well", problems: ["Not marked Ready (Planned)."] },
    planned("crate"),
    planned("barrel"),
    { modelId: "sign", problems: ["Exports as sign, like another piece."] },
  ];
  const rows = groupIssues(
    pieces,
    (piece) => piece.problems.join("\n"),
    (piece) => piece.modelId,
    1,
  ).shared;
  assert.deepEqual(
    rows.map((row) => row.owners),
    [["cart", "crate", "barrel"], ["inn"], ["well"], ["sign"]],
  );
});
