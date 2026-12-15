import assert from "node:assert/strict";
import { test } from "node:test";
import { familyGrid, familyRows } from "../src/renderer/model-families.ts";

const chess = ["White", "Black", "Pink"].flatMap((family) =>
  ["Pawn", "Rook", "Knight"].map((kind) => `${family} ${kind}`),
);
const byName = (name: string) => name;

test("names split into families by everything before the last word", () => {
  const rows = familyRows(chess, byName);
  assert.deepEqual(
    rows.map((row) => [row.family, row.items.map((item) => item.label)]),
    [
      ["White", ["Pawn", "Rook", "Knight"]],
      ["Black", ["Pawn", "Rook", "Knight"]],
      ["Pink", ["Pawn", "Rook", "Knight"]],
    ],
  );
});

test("a spaced dash names the family on either side", () => {
  const rows = familyRows(["Chess Set - Neon", "Chess Set - White", "Chess Set - Black"], byName);
  assert.deepEqual(
    rows.map((row) => [row.family, row.items.map((item) => item.label)]),
    [["Chess Set", ["Neon", "White", "Black"]]],
  );
});

test("unrelated names stay one ungrouped row", () => {
  const rows = familyRows(["Round tree", "Market cart", "Street lantern", "Large rock"], byName);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.family, null);
  assert.deepEqual(familyRows([], byName), []);
});

test("families sharing kinds become a family × kind grid with gaps", () => {
  const names = chess.filter((name) => name !== "Pink Knight");
  const grid = familyGrid(familyRows(names, byName));
  assert.deepEqual(grid, {
    kinds: ["Pawn", "Rook", "Knight"],
    rows: [
      { family: "White", cells: ["White Pawn", "White Rook", "White Knight"] },
      { family: "Black", cells: ["Black Pawn", "Black Rook", "Black Knight"] },
      { family: "Pink", cells: ["Pink Pawn", "Pink Rook", null] },
    ],
  });
});

test("no grid for one family, repeated kinds, too many kinds or sparse tables", () => {
  assert.equal(familyGrid(familyRows(["White Pawn", "White Rook"], byName)), null);
  assert.equal(
    familyGrid([
      {
        family: "A",
        items: [
          { item: 1, label: "Rock" },
          { item: 2, label: "rock" },
        ],
      },
      { family: "B", items: [{ item: 3, label: "Rock" }] },
    ]),
    null,
  );
  const wide = ["A", "B"].flatMap((family) =>
    Array.from({ length: 9 }, (_, index) => `${family} K${index}`),
  );
  assert.equal(familyGrid(familyRows(wide, byName)), null);
  const sparse = ["A One", "A Two", "B Three", "B Four"];
  assert.equal(familyGrid(familyRows(sparse, byName)), null);
});
