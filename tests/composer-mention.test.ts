import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeMentionId,
  detectMentionTrigger,
  filterMentions,
  replaceMention,
  stepMention,
} from "../src/renderer/composer-mention.ts";

test("an @ word under the caret is a mention, with what follows the @ as its query", () => {
  assert.deepEqual(detectMentionTrigger("@", 1), { query: "", rangeStart: 0, rangeEnd: 1 });
  assert.deepEqual(detectMentionTrigger("make @tre bigger", 9), {
    query: "tre",
    rangeStart: 5,
    rangeEnd: 9,
  });
  // Typing in the middle of a word replaces the whole word, but filters by what is before the caret.
  assert.deepEqual(detectMentionTrigger("make @tree bigger", 8), {
    query: "tr",
    rangeStart: 5,
    rangeEnd: 10,
  });
  assert.equal(detectMentionTrigger("@{Big", 5)?.query, "Big");
});

test("only a word that starts with @ is a mention", () => {
  assert.equal(detectMentionTrigger("mail me@home", 12), null);
  assert.equal(detectMentionTrigger("make it bigger", 4), null);
  assert.equal(detectMentionTrigger("@tree ", 6), null);
  assert.equal(detectMentionTrigger("@{Tree} ", 7), null);
  assert.equal(detectMentionTrigger("@{Tree}", 7), null);
  assert.equal(detectMentionTrigger("", 0), null);
});

test("a finished tag is not a mention wherever the caret is in it, spaces or not", () => {
  const two = "make @{Wooden Barrel} red";
  for (let caret = 5; caret <= 21; caret += 1)
    assert.equal(detectMentionTrigger(two, caret), null, `caret ${caret}`);
  const reference = "see @{pack reference: Oak Tree} now";
  for (let caret = 4; caret <= 31; caret += 1)
    assert.equal(detectMentionTrigger(reference, caret), null, `caret ${caret}`);
  assert.equal(detectMentionTrigger("@{pack document: Brief v2} ok", 10), null);
  // An unfinished tag still filters, even with finished ones elsewhere or on other lines.
  assert.equal(detectMentionTrigger("@{Wooden Bar", 8)?.query, "Wooden");
  assert.equal(detectMentionTrigger("@{Wood\n@{Lamp}", 6)?.query, "Wood");
  assert.equal(detectMentionTrigger("@{Wood @{Lamp Post}", 4)?.query, "Wo");
  assert.equal(detectMentionTrigger("@{Wood @{Lamp Post}", 14), null);
});

test("a mention is replaced where it was typed, with the caret after the tag", () => {
  const trigger = detectMentionTrigger("make @tre bigger", 9)!;
  assert.deepEqual(replaceMention("make @tre bigger", trigger, "@{Tree}"), {
    text: "make @{Tree} bigger",
    caret: 13,
  });
  const atEnd = detectMentionTrigger("make @tre", 9)!;
  assert.deepEqual(replaceMention("make @tre", atEnd, "@{Tree}"), {
    text: "make @{Tree} ",
    caret: 13,
  });
  // Choosing a pack chip removes the typed @word and leaves the sentence as it was.
  assert.deepEqual(replaceMention("see @oth", detectMentionTrigger("see @oth", 8)!, ""), {
    text: "see ",
    caret: 4,
  });
});

test("filtering ranks name starts, then words, then anywhere, and keeps the given order for ties", () => {
  const items = [
    { id: "1", label: "Oak tree", detail: "Model" },
    { id: "2", label: "Tree stump", detail: "Model" },
    { id: "3", label: "Forest", detail: "Scene" },
    { id: "4", label: "Street", detail: "Model" },
  ];
  assert.deepEqual(
    filterMentions(items, "tree").map((item) => item.id),
    ["2", "1", "4"],
  );
  assert.deepEqual(
    filterMentions(items, "scene").map((item) => item.id),
    ["3"],
  );
  assert.equal(filterMentions(items, "").length, 4);
  assert.deepEqual(filterMentions(items, "zzz"), []);
});

test("the highlight holds while the query is the same and resets when it changes", () => {
  const ids = ["a", "b", "c"];
  const base = { ids, query: "t", highlightedQuery: "t" };
  assert.equal(activeMentionId({ ...base, highlighted: "b" }), "b");
  assert.equal(activeMentionId({ ...base, highlighted: null }), "a");
  assert.equal(activeMentionId({ ...base, highlighted: "gone" }), "a");
  assert.equal(activeMentionId({ ...base, highlighted: "b", query: "tr" }), "a");
  assert.equal(activeMentionId({ ...base, ids: [], highlighted: "b" }), null);
});

test("arrows step the highlight and wrap", () => {
  const ids = ["a", "b", "c"];
  assert.equal(stepMention(ids, "a", "down"), "b");
  assert.equal(stepMention(ids, "c", "down"), "a");
  assert.equal(stepMention(ids, "a", "up"), "c");
  assert.equal(stepMention(ids, null, "up"), "c");
  assert.equal(stepMention([], null, "down"), null);
});
