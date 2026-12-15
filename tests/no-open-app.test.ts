import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { describeOperations } from "../src/engine/index.ts";

const root = path.resolve(import.meta.dirname, "..");
const app = String.raw`(?:CatKit(?:'s)?(?: desktop)?(?: app| window)?|(?:desktop |studio )?app|studio)`;

/** Says that work waits for the open app, which the engine's headless browser made untrue. */
const needsApp = new RegExp(
  [
    String.raw`\b(?:needs?|requires?|keep|with|without|must have)\s+(?:the\s+|an\s+)?${app}\s+(?:to be\s+|is\s+)?(?:open|running)\b`,
    String.raw`\b${app}\s+must\s+be\s+(?:open|running)\b`,
    String.raw`\b(?:needs?|requires?)\s+(?:the\s+|an\s+)?(?:open\s+)?(?:CatKit\s+)?(?:desktop app|studio window)\b`,
    String.raw`\bonce\s+CatKit\s+is\s+open\b`,
  ].join("|"),
  "i",
);

test("the pattern knows the sentences it is there for", () => {
  for (const wrong of [
    "Requires the CatKit desktop app to be open.",
    "Requires CatKit desktop to be open.",
    "It needs the CatKit app open, and",
    "Keep the app open and retry.",
    "review again with CatKit open on this pack",
    "The desktop app must be open and",
    "and require the desktop app, independently",
  ])
    assert.match(wrong, needsApp);
  for (const fine of [
    "With the studio closed, a browser draws.",
    "It draws in the studio's window while the app is open on the same library.",
    "Download the app and open it.",
  ])
    assert.doesNotMatch(fine, needsApp);
});

test("no tool, error, guide, skill or doc says that work needs the open app", () => {
  const files = ["agent", "guide", "docs", "src/engine", "src/cli", "src/headless"].flatMap(
    (folder) =>
      fs
        .readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
        .filter((name) => /(?<!\.test)\.(md|ts)$/.test(name) && !name.includes("node_modules"))
        .map((name) => path.join(folder, name)),
  );
  assert.ok(files.length > 100);
  const found = files.flatMap((file) => {
    // A sentence may wrap, in Markdown or across a comment's lines.
    const text = fs.readFileSync(path.join(root, file), "utf8").replace(/\s*\n[\s*]*/g, " ");
    const match = needsApp.exec(text);
    return match ? [`${file}: ${match[0]}`] : [];
  });
  const described = JSON.stringify(describeOperations());
  assert.deepEqual([...found, ...(needsApp.exec(described) ?? [])], []);
});
