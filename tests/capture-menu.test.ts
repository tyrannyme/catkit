import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pack } from "../src/shared/pack.ts";
import { captureLabel, captureMenu } from "../src/renderer/capture-menu.ts";
import { actionTargets, clickSelection, selectAll } from "../src/renderer/tray-selection.ts";

const labels = (count: number) => captureMenu(count).map((entry) => entry?.label ?? "—");

test("one capture gets every action, with the file actions first", () => {
  assert.deepEqual(labels(1), [
    "View",
    "Copy image",
    "Copy path",
    "Save as…",
    "Show in folder",
    "—",
    "Mention in chat",
    "Cite in chat…",
    "Use as pack reference",
    "Use as pack cover",
    "—",
    "Rename…",
    "—",
    "Remove…",
  ]);
});

test("a multi-selection counts its actions and drops the single-image ones", () => {
  assert.deepEqual(labels(3), [
    "Copy 3 paths",
    "—",
    "Mention 3 in chat",
    "Cite 3 in chat…",
    "Use 3 as pack references",
    "—",
    "Remove 3 captures…",
  ]);
  const actions = captureMenu(2).flatMap((entry) => entry?.action ?? []);
  for (const single of ["view", "copy-image", "save-as", "show", "cover", "rename"] as const)
    assert.ok(!actions.includes(single), single);
});

test("captures are named by their own name, else by scene and number", () => {
  const pack = {
    captures: ["captures/a.png", "captures/b.png", "captures/c.png"],
    captureScenes: { "captures/b.png": "s1", "captures/c.png": "gone" },
    captureNames: { "captures/c.png": "Hero shot" },
    scenes: [{ id: "s1", name: "Market" }],
  } as unknown as Pack;
  assert.equal(captureLabel(pack, "captures/a.png"), "Capture 1");
  assert.equal(captureLabel(pack, "captures/b.png"), "Market · Capture 2");
  assert.equal(captureLabel(pack, "captures/c.png"), "Hero shot");
});

test("capture paths select like model cards: ranges in tray order, menus on the selection", () => {
  const order = ["captures/c.png", "captures/b.png", "captures/a.png"];
  let picked = clickSelection(selectAll([]), "captures/c.png", order, {
    toggle: false,
    range: false,
  });
  picked = clickSelection(picked, "captures/a.png", order, { toggle: false, range: true });
  assert.deepEqual(picked.ids, order);
  assert.deepEqual(actionTargets(picked, "captures/b.png", order), order);
  picked = clickSelection(picked, "captures/b.png", order, { toggle: true, range: false });
  assert.deepEqual(picked.ids, ["captures/c.png", "captures/a.png"]);
  // A capture outside the selection acts alone.
  assert.deepEqual(actionTargets(picked, "captures/b.png", order), ["captures/b.png"]);
});

test("the viewer's menu leaves out View, since the capture is already shown", () => {
  const actions = (viewing: boolean) =>
    captureMenu(1, viewing).flatMap((entry) => (entry ? [entry.action] : []));
  assert.equal(actions(false)[0], "view");
  assert.deepEqual(actions(true), actions(false).slice(1));
});
