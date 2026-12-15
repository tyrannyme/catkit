import assert from "node:assert/strict";
import { test } from "node:test";
import {
  actionTargets,
  clickSelection,
  emptySelection,
  selectAll,
  visibleSelection,
} from "../src/renderer/tray-selection.ts";
import { spreadPositions, type Footprint } from "../src/renderer/spread-placement.ts";
import { contextMenuPosition, nextMenuIndex } from "../src/renderer/menu-navigation.ts";

const order = ["a", "b", "c", "d", "e"];
const plain = { toggle: false, range: false };
const toggle = { toggle: true, range: false };
const range = { toggle: false, range: true };

test("a plain click selects one card and sets the range anchor", () => {
  const picked = clickSelection(selectAll(order), "c", order, plain);
  assert.deepEqual(picked, { ids: ["c"], anchor: "c" });
});

test("Ctrl/Cmd+click toggles cards and keeps tray order", () => {
  let picked = clickSelection(emptySelection, "d", order, plain);
  picked = clickSelection(picked, "b", order, toggle);
  assert.deepEqual(picked, { ids: ["b", "d"], anchor: "b" });
  picked = clickSelection(picked, "d", order, toggle);
  assert.deepEqual(picked, { ids: ["b"], anchor: "d" });
});

test("Shift+click selects the range from the anchor in either direction", () => {
  const start = clickSelection(emptySelection, "d", order, plain);
  assert.deepEqual(clickSelection(start, "b", order, range).ids, ["b", "c", "d"]);
  const next = clickSelection(start, "e", order, range);
  assert.deepEqual(next, { ids: ["d", "e"], anchor: "d" });
});

test("Ctrl+Shift+click adds the range to the selection", () => {
  let picked = clickSelection(emptySelection, "a", order, plain);
  picked = clickSelection(picked, "d", order, toggle);
  picked = clickSelection(picked, "e", order, { toggle: true, range: true });
  assert.deepEqual(picked.ids, ["a", "d", "e"]);
});

test("Shift+click falls back to toggling when the anchor is filtered out", () => {
  const picked = clickSelection({ ids: ["z"], anchor: "z" }, "b", order, range);
  assert.deepEqual(picked, { ids: ["b"], anchor: "b" });
});

test("actions use the whole selection only when the card is part of it", () => {
  const picked = { ids: ["b", "x", "d"], anchor: "b" };
  assert.deepEqual(visibleSelection(picked, order), ["b", "d"]);
  assert.deepEqual(actionTargets(picked, "d", order), ["b", "d"]);
  assert.deepEqual(actionTargets(picked, "a", order), ["a"]);
  assert.deepEqual(actionTargets({ ids: ["b"], anchor: "b" }, "b", order), ["b"]);
});

const square = (size: number): Footprint => ({ width: size, depth: size, centerX: 0, centerZ: 0 });

test("one model lands on the centre", () => {
  assert.deepEqual(spreadPositions([square(1)], [2, -3]), [[2, -3]]);
});

test("models are spaced by their own widths plus the gap", () => {
  const positions = spreadPositions([square(1), square(2)], [0, 0], 0.5);
  // Row width 1 + 0.5 + 2 = 3.5, centred on 0.
  assert.deepEqual(positions, [
    [-1.25, 0],
    [0.75, 0],
  ]);
  const gap = positions[1][0] - 1 - (positions[0][0] + 0.5);
  assert.equal(gap, 0.5);
});

test("many models form a compact grid centred on the drop point", () => {
  const positions = spreadPositions(
    Array.from({ length: 5 }, () => square(1)),
    [0, 0],
    1,
  );
  // Three columns, two rows: 1 + 1 + 1 deep.
  assert.deepEqual(positions, [
    [-2, -1],
    [0, -1],
    [2, -1],
    [-1, 1],
    [1, 1],
  ]);
});

test("rows are as deep as their deepest model and offsets centre the bounds", () => {
  const positions = spreadPositions(
    [
      { width: 1, depth: 3, centerX: 0, centerZ: 0 },
      { width: 1, depth: 1, centerX: 0.25, centerZ: -0.5 },
    ],
    [0, 0],
    0,
  );
  assert.deepEqual(positions, [
    [-0.5, 0],
    [0.25, 0.5],
  ]);
});

test("empty bounds still get a minimum slot", () => {
  const [first, second] = spreadPositions([square(0), square(0)], [0, 0], 0);
  assert.ok(second[0] - first[0] >= 0.1);
});

test("a context menu flips and clamps to stay inside the window", () => {
  const viewport = { width: 800, height: 600 };
  const menu = { width: 200, height: 300 };
  assert.deepEqual(contextMenuPosition({ x: 100, y: 100 }, menu, viewport), {
    left: 100,
    top: 100,
  });
  assert.deepEqual(contextMenuPosition({ x: 750, y: 550 }, menu, viewport), {
    left: 550,
    top: 250,
  });
  assert.deepEqual(contextMenuPosition({ x: 100, y: 200 }, menu, { width: 800, height: 320 }), {
    left: 100,
    top: 6,
  });
});

test("menu keys wrap around the items", () => {
  assert.equal(nextMenuIndex(-1, 4, "ArrowDown"), 0);
  assert.equal(nextMenuIndex(3, 4, "ArrowDown"), 0);
  assert.equal(nextMenuIndex(0, 4, "ArrowUp"), 3);
  assert.equal(nextMenuIndex(2, 4, "Home"), 0);
  assert.equal(nextMenuIndex(0, 4, "End"), 3);
  assert.equal(nextMenuIndex(0, 4, "Enter"), null);
  assert.equal(nextMenuIndex(0, 0, "ArrowDown"), null);
});
