/**
 * Claude's server-side compaction returns its summary as a text block, which Eve
 * streams like any answer. CatKit wraps it in these markers so the chat can show
 * a compaction divider instead of the summary.
 */
export const compactionSummaryStart = "<catkit-compaction-summary>";
export const compactionSummaryEnd = "</catkit-compaction-summary>";

const summary = new RegExp(`${compactionSummaryStart}[\\s\\S]*?(?:${compactionSummaryEnd}|$)`, "g");

/** The text without compaction summaries; `compaction` says whether one was there and finished. */
export function withoutCompactionSummary(text: string): {
  text: string;
  compaction?: "running" | "done";
} {
  if (!text.includes(compactionSummaryStart)) return { text };
  const finished =
    text.lastIndexOf(compactionSummaryEnd) > text.lastIndexOf(compactionSummaryStart);
  return {
    text: text.replace(summary, "").replace(/^\s+/, ""),
    compaction: finished ? "done" : "running",
  };
}

/** The summary exactly as the API wrote it, for sending back. */
export function unwrapCompactionSummary(text: string): string {
  return text.startsWith(compactionSummaryStart) && text.endsWith(compactionSummaryEnd)
    ? text.slice(compactionSummaryStart.length, -compactionSummaryEnd.length)
    : text;
}
