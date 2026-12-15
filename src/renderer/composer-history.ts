import { isAutomaticMessage } from "../shared/chat-continuation.ts";
import { visibleChatText } from "../shared/chat-message.ts";

export type HistoryEntry = { id: string; prompt: string };

/** Where ArrowUp and ArrowDown have taken the composer: the entry, and the text it was set to. */
export type HistoryPosition = { entryId: string; recalled: string };

type HistoryMessage = {
  id: string;
  role: "user" | "assistant";
  parts: ReadonlyArray<{ type: string; text?: string }>;
};

/**
 * The prompts sent in a conversation, oldest first: what the user sent, without
 * CatKit's automatic follow-ups and resumes, and with a prompt sent again straight
 * after itself kept once.
 */
export function historyEntries(messages: readonly HistoryMessage[]): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    const prompt = message.parts
      .flatMap((part) => (part.type === "text" && part.text ? [visibleChatText(part.text)] : []))
      .join("\n")
      .trim();
    if (!prompt || isAutomaticMessage(prompt)) continue;
    const last = entries.at(-1);
    if (last?.prompt === prompt) entries[entries.length - 1] = { id: message.id, prompt };
    else entries.push({ id: message.id, prompt });
  }
  return entries;
}

/**
 * One ArrowUp ("back") or ArrowDown ("forward"). Back recalls only when the composer
 * is empty or still holds the prompt the last step recalled; once that was edited it
 * is an ordinary draft and nothing steps. Forward walks to newer prompts and ends on
 * the empty draft. Null leaves the composer alone.
 */
export function stepHistory(input: {
  direction: "back" | "forward";
  entries: readonly HistoryEntry[];
  position: HistoryPosition | null;
  current: string;
}): { position: HistoryPosition | null; text: string } | null {
  const { entries, position, current } = input;
  let active = -1;
  if (position && position.recalled === current) {
    active = entries.findIndex((entry) => entry.id === position.entryId);
    // The history may have grown or changed ids under a recalled prompt.
    if (active < 0) active = entries.findLastIndex((entry) => entry.prompt === position.recalled);
  }
  if (input.direction === "back") {
    if (active < 0 && current) return null;
    const entry = entries[active < 0 ? entries.length - 1 : active - 1];
    return entry
      ? { position: { entryId: entry.id, recalled: entry.prompt }, text: entry.prompt }
      : null;
  }
  if (active < 0) return null;
  const entry = entries[active + 1];
  return entry
    ? { position: { entryId: entry.id, recalled: entry.prompt }, text: entry.prompt }
    : { position: null, text: "" };
}

/**
 * Whether the caret is where the textarea has nowhere left to move it: at the very
 * start for ArrowUp ("back"), at the very end for ArrowDown ("forward"). Lines that
 * wrap are not counted, so a recalled prompt is walked through before history steps.
 */
export function caretAtEdge(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  direction: "back" | "forward",
): boolean {
  if (selectionStart !== selectionEnd) return false;
  return direction === "back" ? selectionStart === 0 : selectionEnd === text.length;
}
