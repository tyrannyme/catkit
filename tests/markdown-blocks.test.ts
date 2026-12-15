import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { chatUrl, splitMarkdownBlocks } from "../src/renderer/markdown-blocks.ts";

// Whitespace between top-level blocks collapses in the rendered message.
const html = (source: string) =>
  renderToStaticMarkup(
    createElement(Markdown, { urlTransform: chatUrl, remarkPlugins: [remarkGfm] }, source),
  )
    .replace(/>\s+</g, "><")
    .trim();

test("chat pictures stay local and ordinary links still work", () => {
  for (const src of [
    "http://127.0.0.1:1234/picture",
    "//localhost/picture",
    "/picture",
    "https://example.com/picture",
  ])
    assert.doesNotMatch(html(`![sample](${src})`), /src=/);
  for (const src of ["catkit-asset://pack/path", "data:image/png;base64,AA", "blob:photo"])
    assert.ok(html(`![sample](${src})`).includes(`src="${src}"`));
  assert.match(html("[site](https://example.com)"), /href="https:\/\/example.com"/);
});

const samples = [
  "# Title\n\nFirst paragraph with `code` and **bold**.\n\nSecond [link](https://example.com).",
  "- one\n- two\n\n- loose three\n\n  continued\n\nAfter the list.",
  "1. first\n\n2. second\n\nText\n\n3) restarted",
  "```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\nafter\n\n~~~\nx\n\n~~~~\n\ny\n~~~\n\nend",
  "> quote\n\n> another quote",
  "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter the table.\n\n| c |\n| - |\n| 3 |",
  "para\n\n    indented code\n\nnext",
  "Setext\n===\n\nnext\n---\n\n- [ ] task\n- [x] done",
  "- a\n\n  ```\n  x\n\n```\n\nb",
  "- a\n\n  ```\n  x\n\ny\n\n  ```\n\nb",
  "See [View capture](#catkit-artifact-1) and [model](#catkit-artifact-3).\n\n- [Front](#catkit-artifact-5)\n\nDone.",
  "A ~~strike~~ and https://example.com autolink.\n\n***\n\nEnd",
];

for (const sample of samples)
  test(`each block renders as the whole text does, at every streamed prefix: ${JSON.stringify(sample.slice(0, 30))}`, () => {
    for (let end = 0; end <= sample.length; end++) {
      const source = sample.slice(0, end);
      const blocks = splitMarkdownBlocks(source);
      assert.ok(blocks);
      assert.equal(blocks.join(""), source);
      assert.equal(blocks.map(html).join(""), html(source), JSON.stringify(source));
    }
  });

test("cuts only between closed blocks and keeps fences whole", () => {
  assert.deepEqual(splitMarkdownBlocks("a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf"), [
    "a\n\n",
    "```\nb\n\nc\n```\n\n- d\n\n- e\n\n",
    "f",
  ]);
  assert.deepEqual(splitMarkdownBlocks("one\n\ntwo\n\n"), ["one\n\n", "two\n\n"]);
});

test("completed blocks stay the same strings while the last one grows", () => {
  const first = splitMarkdownBlocks("# Title\n\nStart of a long par")!;
  const later = splitMarkdownBlocks("# Title\n\nStart of a long paragraph that grows")!;
  assert.equal(first[0], later[0]);
  assert.equal(later.length, 2);
});

for (const text of [
  "[ref]\n\n[ref]: /later",
  "a[^x]\n\n[^x]: note",
  "<details>\n\nbody\n\n</details>",
  "$$\na\n\nb\n$$",
  "a\r\n\r\nb",
  "- [a]: http://x\n\nuse [a] here",
  "> [a]: http://x\n\nuse [a] here",
  "1. item\n\n    [a]: http://x\n\nuse [a]",
])
  test(`text with document-wide syntax stays whole: ${JSON.stringify(text)}`, () => {
    assert.equal(splitMarkdownBlocks(text), null);
  });

// Either whole (null) or cut so the pieces render as the whole text does.
for (const sample of [
  "```a`b\ntext\n```\n\ncode\n```\n\nafter",
  "- [a]: http://x\n\nuse [a] here",
  "> [a]: http://x\n\nuse [a] here",
  "1. item\n\n    [a]: http://x\n\nuse [a]",
])
  test(`edge cases render as the whole text does: ${JSON.stringify(sample.slice(0, 30))}`, () => {
    for (let end = 0; end <= sample.length; end++) {
      const source = sample.slice(0, end);
      const blocks = splitMarkdownBlocks(source);
      if (blocks) assert.equal(blocks.map(html).join(""), html(source), JSON.stringify(source));
    }
  });

test("HTML, footnote and math syntax inside a code fence doesn't stop cutting", () => {
  const text = "Intro\n\n```html\n<div>[^x] $$\n\n</div>\n```\n\nAfter";
  assert.deepEqual(splitMarkdownBlocks(text), [
    "Intro\n\n",
    "```html\n<div>[^x] $$\n\n</div>\n```\n\n",
    "After",
  ]);
});
