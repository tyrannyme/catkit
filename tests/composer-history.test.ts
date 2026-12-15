import assert from "node:assert/strict";
import { test } from "node:test";
import {
  caretAtEdge,
  historyEntries,
  stepHistory,
  type HistoryEntry,
  type HistoryPosition,
} from "../src/renderer/composer-history.ts";
import { continuationMessage, resumeMessage } from "../src/shared/chat-continuation.ts";

const message = (id: string, role: "user" | "assistant", text: string) => ({
  id,
  role,
  parts: [{ type: "text", text }],
});
const entry = (id: string, prompt = id): HistoryEntry => ({ id, prompt });

test("history is what the user sent, without CatKit's own messages or repeats", () => {
  const entries = historyEntries([
    message("1", "user", "make a tree"),
    message("2", "assistant", "Done."),
    message("3", "user", continuationMessage([])),
    message("4", "user", "<catkit-context>\n{}\n</catkit-context>\nmake it taller"),
    message("5", "user", resumeMessage),
    message("6", "user", "make it taller"),
    message("7", "user", "  "),
    { id: "8", role: "user" as const, parts: [{ type: "tool" }] },
    message("9", "user", "make a tree"),
  ]);
  assert.deepEqual(entries, [
    { id: "1", prompt: "make a tree" },
    { id: "6", prompt: "make it taller" },
    { id: "9", prompt: "make a tree" },
  ]);
});

const entries = [entry("a"), entry("b"), entry("c")];

test("ArrowUp recalls the latest prompt from an empty composer, then older ones", () => {
  const first = stepHistory({ direction: "back", entries, position: null, current: "" })!;
  assert.equal(first.text, "c");
  const second = stepHistory({
    direction: "back",
    entries,
    position: first.position,
    current: "c",
  })!;
  assert.equal(second.text, "b");
  const oldest = stepHistory({
    direction: "back",
    entries,
    position: { entryId: "a", recalled: "a" },
    current: "a",
  });
  assert.equal(oldest, null);
});

test("ArrowUp leaves a draft the user typed or edited alone", () => {
  assert.equal(stepHistory({ direction: "back", entries, position: null, current: "hi" }), null);
  const position: HistoryPosition = { entryId: "c", recalled: "c" };
  assert.equal(stepHistory({ direction: "back", entries, position, current: "c!" }), null);
  assert.equal(stepHistory({ direction: "forward", entries, position, current: "c!" }), null);
  assert.equal(stepHistory({ direction: "forward", entries, position: null, current: "" }), null);
  assert.equal(stepHistory({ direction: "back", entries: [], position: null, current: "" }), null);
});

test("ArrowDown walks forward and ends on the empty draft", () => {
  const down = stepHistory({
    direction: "forward",
    entries,
    position: { entryId: "a", recalled: "a" },
    current: "a",
  })!;
  assert.equal(down.text, "b");
  const end = stepHistory({
    direction: "forward",
    entries,
    position: { entryId: "c", recalled: "c" },
    current: "c",
  })!;
  assert.deepEqual(end, { position: null, text: "" });
});

test("a recalled prompt is found again if the history grew under it", () => {
  const grown = [entry("a"), entry("b"), entry("d", "c")];
  const step = stepHistory({
    direction: "back",
    entries: grown,
    position: { entryId: "c", recalled: "c" },
    current: "c",
  })!;
  assert.equal(step.text, "b");
});

test("history steps only with the caret at the very start (back) or end (forward)", () => {
  assert.equal(caretAtEdge("one\ntwo", 0, 0, "back"), true);
  assert.equal(caretAtEdge("one\ntwo", 2, 2, "back"), false);
  assert.equal(caretAtEdge("one\ntwo", 7, 7, "forward"), true);
  assert.equal(caretAtEdge("one\ntwo", 5, 5, "forward"), false);
  assert.equal(caretAtEdge("a long wrapped prompt", 3, 3, "forward"), false);
  assert.equal(caretAtEdge("", 0, 0, "back"), true);
  assert.equal(caretAtEdge("", 0, 0, "forward"), true);
  assert.equal(caretAtEdge("one", 0, 3, "back"), false);
  assert.equal(caretAtEdge("one", 0, 3, "forward"), false);
});
