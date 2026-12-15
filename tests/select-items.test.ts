import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { itemsSignature } from "../src/renderer/components/ui/select-items.ts";

test("Select items keep one signature until what they show changes", () => {
  const label = (title: string, status: string) =>
    createElement("span", null, createElement("span", null, title), createElement("i", { status }));
  const items = (title: string, status = "running") => [
    { value: "a", label: label(title, status) },
    { value: "b", label: "Plain" },
  ];
  assert.equal(itemsSignature(items("Terrain")), itemsSignature(items("Terrain")));
  assert.notEqual(itemsSignature(items("Terrain")), itemsSignature(items("Rocks")));
  assert.notEqual(itemsSignature(items("Terrain")), itemsSignature(items("Terrain", "finished")));
});
