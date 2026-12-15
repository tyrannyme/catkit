import { defaultUrlTransform } from "react-markdown";

// Opening a saved conversation must not fetch images from local or remote servers.
export function chatUrl(url: string, key: string) {
  if (key === "src") return /^(?:catkit-asset|data|blob):/i.test(url) ? url : undefined;
  return defaultUrlTransform(url);
}

// Reference definitions (also inside list items and quotes) and footnotes apply to the
// whole text, and raw HTML and `$$` math can span blank lines, so text with any of them
// outside a code fence stays whole.
const DOCUMENT_WIDE =
  /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*\[[^\]\n]+\]:|^ {0,3}(?:<[A-Za-z!?/]|\$\$)|\[\^/m;
// A backtick fence's info string can't hold a backtick; such a line isn't a fence.
const FENCE = /^ {0,3}(`{3,}(?![^\n]*`)|~{3,})/;
// After a blank line these still continue the block above: a list item or indented text.
const CONTINUES = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;

/**
 * Cuts Markdown at the blank lines that close every open block, so each piece renders
 * as it does inside the whole text and the pieces join back into it exactly. A fenced
 * code block is never cut, however many blank lines it holds. Returns null for text
 * that can't be cut safely; render that whole.
 */
export function splitMarkdownBlocks(text: string): string[] | null {
  if (text.includes("\r")) return null;
  const blocks: string[] = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence: string | null = null;
  let fenceIndent = 0;
  let afterBlank = false;
  for (const line of text.split("\n")) {
    const opener = FENCE.exec(line)?.[1];
    if (fence !== null) {
      // Text left of an indented fence may end the list item holding it, which isn't
      // tracked here: stop cutting and leave the rest whole.
      if (/\S/.test(line.slice(0, fenceIndent))) {
        if (DOCUMENT_WIDE.test(text.slice(lineStart))) return null;
        break;
      }
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        line.trim() === opener
      )
        fence = null;
    } else if (line.trim() === "") {
      afterBlank = true;
    } else {
      if (DOCUMENT_WIDE.test(line)) return null;
      if (afterBlank && lineStart > blockStart && !CONTINUES.test(line)) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }
      afterBlank = false;
      fence = opener ?? null;
      if (opener) fenceIndent = line.indexOf(opener);
    }
    lineStart += line.length + 1;
  }
  blocks.push(text.slice(blockStart));
  return blocks;
}
