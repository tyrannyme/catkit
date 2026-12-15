import assert from "node:assert/strict";
import { test } from "node:test";
import {
  captureCitation,
  captureLink,
  citationSummary,
  modelTag,
  citationText,
  maxQuoteLength,
  modelCitation,
  quoteCitation,
  readCitations,
  withCitations,
} from "../src/renderer/citations.ts";

test("a model citation sends the agent's tags followed by the comment", () => {
  const cited = modelCitation("c1", ["Lantern"], "  the handle is too thin \n");
  assert.equal(cited.comment, "the handle is too thin");
  assert.equal(citationText(cited), "@{Lantern}: the handle is too thin");
});

test("a multi-model citation tags every model", () => {
  const cited = modelCitation("c1", ["Lantern", "Crate", "Market Stall"], "match their trims");
  assert.equal(citationText(cited), "@{Lantern} @{Crate} @{Market Stall}: match their trims");
  assert.equal(citationSummary(cited), "Lantern, Crate, Market Stall · match their trims");
});

test("an empty comment works like a pinned mention", () => {
  const cited = modelCitation("c1", ["Lantern", "Crate"], "   ");
  assert.equal(citationText(cited), "@{Lantern} @{Crate}");
  assert.equal(citationSummary(cited), "Lantern, Crate");
});

test("citations come before the typed text, one paragraph each", () => {
  const citations = [
    modelCitation("c1", ["Lantern"], "too thin"),
    modelCitation("c2", ["Crate"], ""),
  ];
  assert.equal(
    withCitations("  Make both match the palette. ", citations),
    "@{Lantern}: too thin\n\n@{Crate}\n\nMake both match the palette.",
  );
  assert.equal(withCitations("", citations), "@{Lantern}: too thin\n\n@{Crate}");
  assert.equal(withCitations("Just text"), "Just text");
  assert.equal(withCitations("  ", []), "");
});

test("multi-line comments stay intact and summaries fit on one line", () => {
  const cited = modelCitation("c1", ["Lantern"], "taller\nand warmer light");
  assert.equal(citationText(cited), "@{Lantern}: taller\nand warmer light");
  assert.equal(citationSummary(cited), "Lantern · taller and warmer light");
});

test("a quote becomes a Markdown blockquote followed by the comment", () => {
  const quoted = quoteCitation(
    "q1",
    "\n The lantern now uses four materials.\n\nIron, glass, wood and flame. ",
    " Why four? ",
  );
  assert.equal(
    citationText(quoted),
    "> The lantern now uses four materials.\n>\n> Iron, glass, wood and flame.\n\nWhy four?",
  );
  assert.equal(
    citationSummary(quoted),
    "“The lantern now uses four materials. Iron, glass, wood and flame.” · Why four?",
  );
  assert.equal(citationText(quoteCitation("q2", "Just this.", "")), "> Just this.");
});

test("long quotes are capped for the agent", () => {
  const quoted = quoteCitation("q1", "word ".repeat(1000), "");
  assert.equal(quoted.kind, "quote");
  assert.ok(quoted.kind === "quote" && quoted.text.length <= maxQuoteLength);
  assert.ok(quoted.kind === "quote" && quoted.text.endsWith("word…"));
  const short = "x".repeat(maxQuoteLength);
  assert.deepEqual(quoteCitation("q2", short, ""), {
    id: "q2",
    kind: "quote",
    text: short,
    comment: "",
  });
});

test("model and quote citations mix in one message", () => {
  assert.equal(
    withCitations("Fix both.", [
      quoteCitation("q1", "The cart is finished.", "It still has no wheels"),
      modelCitation("c1", ["Market cart"], ""),
    ]),
    "> The cart is finished.\n\nIt still has no wheels\n\n@{Market cart}\n\nFix both.",
  );
});

test("stored citations are read back and malformed ones dropped", () => {
  const kept = modelCitation("c1", ["Lantern"], "note");
  const quoted = quoteCitation("q1", "Some words", "");
  assert.deepEqual(
    readCitations([
      kept,
      quoted,
      { id: "q2", kind: "quote", text: "  ", comment: "" },
      { id: "c2", kind: "models", names: [], comment: "" },
      { id: "c3", kind: "models", names: ["A", 4], comment: "" },
      { id: "c4", kind: "unknown", comment: "" },
      { kind: "models", names: ["A"], comment: "" },
      null,
    ]),
    [kept, quoted],
  );
  assert.deepEqual(readCitations("nope"), []);
});

test("captures cite as links to their exact paths, then the comment", () => {
  const cited = captureCitation(
    "k1",
    [
      { label: "Market · Capture 2", path: "captures/b.png" },
      { label: "Hero [final]", path: "captures/c.png" },
    ],
    " too dark ",
  );
  assert.equal(
    citationText(cited),
    "[Market · Capture 2](captures/b.png) [Hero final](captures/c.png): too dark",
  );
  assert.equal(citationSummary(cited), "Market · Capture 2, Hero [final] · too dark");
  assert.equal(captureLink({ label: "  ", path: "captures/a.png" }), "[Capture](captures/a.png)");
  assert.equal(
    captureLink({ label: "Two\nlines", path: "captures/a.png" }),
    "[Two lines](captures/a.png)",
  );
  assert.equal(modelTag("Lantern"), "@{Lantern}");
});

test("stored capture citations are read back and malformed ones dropped", () => {
  const kept = captureCitation("k1", [{ label: "Capture 1", path: "captures/a.png" }], "");
  assert.deepEqual(
    readCitations([
      { ...kept, captures: [{ label: "Capture 1", path: "captures/a.png", extra: 1 }] },
      { id: "k2", kind: "captures", captures: [], comment: "" },
      { id: "k3", kind: "captures", captures: [{ label: "A" }], comment: "" },
    ]),
    [kept],
  );
});
