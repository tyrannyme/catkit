import { commandScore } from "./command-index.ts";

/** The `@word` under the caret: what follows the `@`, and the span to replace. */
export type MentionTrigger = { query: string; rangeStart: number; rangeEnd: number };

const whitespace = /\s/;

/**
 * The `@` mention being typed at the caret, or null. The word under the caret must
 * start with `@`; a finished `@{Name}` tag, even one with spaces in the name, is not one. A `{` typed after the `@`
 * belongs to the tag syntax, not the query.
 */
export function detectMentionTrigger(text: string, caret: number): MentionTrigger | null {
  const cursor = Math.max(0, Math.min(caret, text.length));
  let start = cursor;
  while (start > 0 && !whitespace.test(text[start - 1]!)) start -= 1;
  let end = cursor;
  while (end < text.length && !whitespace.test(text[end]!)) end += 1;
  const word = text.slice(start, end);
  if (!word.startsWith("@") || word.includes("}")) return null;
  if (word.startsWith("@{") && closesBeforeNextTag(text, start + 2)) return null;
  return {
    query: text.slice(start + 1, cursor).replace(/^\{/, ""),
    rangeStart: start,
    rangeEnd: end,
  };
}

/** Whether a `}` follows on this line before another tag opens: the `@{` before it is a finished tag. */
function closesBeforeNextTag(text: string, from: number): boolean {
  const lineEnd = text.indexOf("\n", from);
  const line = text.slice(from, lineEnd < 0 ? text.length : lineEnd);
  const close = line.indexOf("}");
  return close >= 0 && (line.indexOf("@{") < 0 || close < line.indexOf("@{"));
}

/** `text` with the trigger's `@word` replaced, and where the caret goes after it. */
export function replaceMention(
  text: string,
  trigger: MentionTrigger,
  replacement: string,
): { text: string; caret: number } {
  const before = text.slice(0, trigger.rangeStart);
  const after = text.slice(trigger.rangeEnd);
  const space = replacement && !whitespace.test(after[0] ?? "") ? " " : "";
  const insert = `${replacement}${space}`;
  return {
    text: `${before}${insert}${after}`,
    caret: before.length + insert.length + (replacement && space === "" ? 1 : 0),
  };
}

/** The items matching `query`, best matches first, otherwise in their given order. */
export function filterMentions<T extends { label: string; detail?: string }>(
  items: readonly T[],
  query: string,
): T[] {
  return items
    .map((item, index) => ({
      item,
      index,
      score: commandScore(
        { id: "", group: "Models", label: item.label, detail: item.detail ?? "", run() {} },
        query,
      ),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

/**
 * The highlighted item. It stays where it is while the query is the same, so a list
 * that refills (other packs arriving) doesn't move it, and goes back to the best
 * match when the query changes or the item is gone.
 */
export function activeMentionId(input: {
  ids: readonly string[];
  highlighted: string | null;
  query: string;
  highlightedQuery: string;
}): string | null {
  const { ids, highlighted } = input;
  if (!ids.length) return null;
  if (highlighted && input.query === input.highlightedQuery && ids.includes(highlighted))
    return highlighted;
  return ids[0]!;
}

/** The item one step from `current` in `direction`, wrapping at the ends. */
export function stepMention(
  ids: readonly string[],
  current: string | null,
  direction: "up" | "down",
): string | null {
  if (!ids.length) return null;
  const index = current ? ids.indexOf(current) : -1;
  if (index < 0) return direction === "down" ? ids[0]! : ids[ids.length - 1]!;
  return ids[(index + (direction === "down" ? 1 : -1) + ids.length) % ids.length]!;
}
