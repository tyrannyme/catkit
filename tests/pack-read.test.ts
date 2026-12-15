import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pack, PlaygroundScene } from "../src/shared/pack.ts";

let text = JSON.stringify({ id: "a", name: "First" });
const replaced: PlaygroundScene[] = [];
(globalThis as { window?: unknown }).window = {
  catkit: {
    getPackText: async () => text,
    replaceScene: async (_packId: string, _expected: PlaygroundScene, next: PlaygroundScene) => {
      replaced.push(next);
      return JSON.stringify({ id: "a", name: "Saved" });
    },
  },
};
// Typed for the browser's window; loaded by path, as Node runs it.
const packRead = "../src/renderer/pack-read.ts";
const { readPack, replaceScene } = (await import(packRead)) as {
  readPack(packId: string): Promise<Pack>;
  replaceScene(packId: string, expected: PlaygroundScene, next: PlaygroundScene): Promise<Pack>;
};

test("an unchanged pack comes back as the same object", async () => {
  const first = await readPack("a");
  assert.equal(first.name, "First");
  assert.equal(await readPack("a"), first);
  text = JSON.stringify({ id: "a", name: "Second" });
  const second = await readPack("a");
  assert.notEqual(second, first);
  assert.equal(second.name, "Second");
});

test("reading another pack in between only costs a parse", async () => {
  const before = await readPack("a");
  const previous = text;
  text = JSON.stringify({ id: "b", name: "Other" });
  assert.equal((await readPack("b")).id, "b");
  text = previous;
  const after = await readPack("a");
  assert.deepEqual(after, before);
});

test("replaceScene resolves to the saved pack", async () => {
  const scene = { id: "s" } as PlaygroundScene;
  const saved = await replaceScene("a", scene, scene);
  assert.equal(saved.name, "Saved");
  assert.deepEqual(replaced, [scene]);
});
