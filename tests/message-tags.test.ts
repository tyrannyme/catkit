import assert from "node:assert/strict";
import { test } from "node:test";
import { splitMessageText } from "../src/renderer/message-tags.ts";
import type { Pack } from "../src/shared/pack.ts";

const ref = (id: string, name: string, path: string) => ({
  id,
  name,
  note: "",
  path,
  createdAt: "",
});
const pack = {
  id: "own",
  name: "Chess Pack",
  models: [
    { id: "coin", name: "Gold Coin", references: [ref("r2", "Coin photo", "references/coin.png")] },
    { id: "pawn", name: "Pawn", references: [] },
  ],
  scenes: [{ id: "s1", name: "Board" }],
  references: [ref("r1", "Mood board", "references/mood.png")],
  documents: [{ id: "d1", name: "Rules.md", path: "documents/d1/source.md" }],
} as unknown as Pack;
const others = [
  { id: "other", name: "Chess Set" },
  { id: "own", name: "Chess Pack" },
];

test("a tag that names a model becomes a model chip, matched without case", () => {
  assert.deepEqual(splitMessageText("What colour is @{gold coin}?", pack), [
    { type: "text", text: "What colour is " },
    { type: "tag", source: "@{gold coin}", target: { kind: "model", model: pack.models[0] } },
    { type: "text", text: "?" },
  ]);
});

test("pack, scene, reference and document tags resolve the way the composer writes them", () => {
  const targets = splitMessageText(
    "@{pack: Chess Set} @{Board} @{Chess Pack} @{pack reference: Mood board} @{model reference: Coin photo} @{pack document: Rules.md}",
    pack,
    others,
  ).flatMap((part) => (part.type === "tag" ? [part.target] : []));
  assert.deepEqual(targets, [
    { kind: "pack", packId: "other", name: "Chess Set" },
    { kind: "scene", name: "Board" },
    { kind: "pack", packId: "own", name: "Chess Pack" },
    { kind: "reference", name: "Mood board", path: "references/mood.png" },
    { kind: "reference", name: "Coin photo", path: "references/coin.png" },
    { kind: "document", name: "Rules.md" },
  ]);
});

test("names that match nothing stay as the text that was sent", () => {
  for (const text of [
    "@{Missing}",
    "@{pack: Not loaded}",
    "@{pack reference: Gold Coin}",
    "@{}",
    "@{ unterminated",
    "plain",
  ])
    assert.deepEqual(splitMessageText(text, pack), [{ type: "text", text }]);
  // Another pack is only known once the list has loaded.
  assert.equal(splitMessageText("@{pack: Chess Set}", pack)[0]!.type, "text");
});

test("a run of quoted lines is a quote block, and the comment after it is text", () => {
  assert.deepEqual(
    splitMessageText("> The coin is gold.\n>\n> It has a ridge.\n\nMake it @{Pawn} sized.", pack),
    [
      { type: "quote", text: "The coin is gold.\n\nIt has a ridge." },
      { type: "text", text: "Make it " },
      { type: "tag", source: "@{Pawn}", target: { kind: "model", model: pack.models[1] } },
      { type: "text", text: " sized." },
    ],
  );
});

test("several citations in one message each keep their own quote and text", () => {
  assert.deepEqual(
    splitMessageText("@{Pawn}: smaller\n\n> one\n\ncomment\n\n> two\n\nlast", pack),
    [
      { type: "tag", source: "@{Pawn}", target: { kind: "model", model: pack.models[1] } },
      { type: "text", text: ": smaller" },
      { type: "quote", text: "one" },
      { type: "text", text: "comment" },
      { type: "quote", text: "two" },
      { type: "text", text: "last" },
    ],
  );
});

test("a line that only starts with > is not a quote", () => {
  assert.deepEqual(splitMessageText(">=5 triangles", pack), [
    { type: "text", text: ">=5 triangles" },
  ]);
  assert.deepEqual(splitMessageText("a\nb\n> c", pack), [
    { type: "text", text: "a\nb" },
    { type: "quote", text: "c" },
  ]);
});

test("bare > lines quote nothing and stay as typed", () => {
  assert.deepEqual(splitMessageText(">", pack), [{ type: "text", text: ">" }]);
  assert.deepEqual(splitMessageText("a\n>\nb", pack), [{ type: "text", text: "a\n>\nb" }]);
});
