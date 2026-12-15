import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { testEngine } from "./fake-worker.ts";
import { colourStarts } from "../src/main/colour-starts.ts";

test("a pack's colour starts stay the same, differ from each other and from other packs'", () => {
  const ids = Array.from({ length: 200 }, () => randomUUID());
  for (const id of ids) {
    const starts = colourStarts(id);
    assert.deepEqual(colourStarts(id), starts);
    assert.equal(new Set(starts.map(({ main }) => main)).size, 3);
    const words = starts.map(({ character }) => character.split(", "));
    for (const at of [0, 1]) assert.equal(new Set(words.map((pair) => pair[at])).size, 3);
    for (const { character, ...colors } of starts)
      for (const color of Object.values(colors)) assert.match(color, /^#[0-9a-f]{6}$/, character);
  }
  assert.ok(new Set(ids.map((id) => colourStarts(id)[0]!.main)).size > 150);
});

test("only a pack without a look is offered colours to start from", async (t) => {
  const { ok } = testEngine(t);
  const created = await ok("create_pack", { name: "Bare" });
  assert.equal(created.colourStarts.length, 3);
  const bare = await ok("pack_context", { packId: "Bare" });
  assert.deepEqual(bare.colourStarts, created.colourStarts);
  await ok("update_pack", { packId: "Bare", style: "Painted tin toys" });
  assert.equal((await ok("pack_context", { packId: "Bare" })).colourStarts, undefined);
  assert.equal(
    (await ok("create_pack", { name: "Styled", style: "Painted tin toys" })).colourStarts,
    undefined,
  );
});
