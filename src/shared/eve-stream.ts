/**
 * Eve's session stream (version 27), read line by line. Each stored line is either an
 * event line, `{at, facts}`, holding every event one state change produced, or a
 * progress record, `{progress}`, with one streamed delta. Both count toward the cursor
 * (`startIndex`); transport records (`{$eve: …}`) don't, except a position marker,
 * which moves the cursor forward.
 */
export type StreamEvent = {
  type: string;
  scope?: { turnId?: string; runId?: string; taskId?: string; changeId?: string };
  data?: Record<string, unknown>;
  /** The event's line and index within it, and its line's time (for progress, the latest event line's). */
  meta?: { position?: { line: number; index: number }; at?: string };
};

export type StreamLine =
  | { kind: "events"; events: StreamEvent[]; at?: string }
  | { kind: "position"; next: number }
  | { kind: "lease-ended" }
  | { kind: "ended" }
  /** A transport record CatKit doesn't know, such as a heartbeat; it isn't a stored line. */
  | { kind: "transport" }
  /** An event from an earlier stream version: the session predates this Eve. */
  | { kind: "outdated" }
  | { kind: "invalid" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * The events of one stored line at `line`, stamped with their position. `lastAt` is the
 * time of the latest event line, which a progress record carries as its own.
 */
export function readStreamLine(value: unknown, line: number, lastAt?: string): StreamLine {
  if (!isRecord(value)) return { kind: "invalid" };
  if (typeof value.$eve === "string") {
    if (value.$eve === "position" && Number.isSafeInteger(value.next))
      return { kind: "position", next: value.next as number };
    if (value.$eve === "stream.lease-ended") return { kind: "lease-ended" };
    if (value.$eve === "stream.ended") return { kind: "ended" };
    return { kind: "transport" };
  }
  const commit = Array.isArray(value.facts) && typeof value.at === "string";
  if (!commit && !isRecord(value.progress))
    return typeof value.type === "string" ? { kind: "outdated" } : { kind: "invalid" };
  const at = commit ? (value.at as string) : lastAt;
  const records = commit ? (value.facts as unknown[]) : [value.progress];
  const events = records.flatMap((record, index): StreamEvent[] =>
    isRecord(record) && typeof record.type === "string"
      ? [
          {
            ...(record as StreamEvent),
            meta: { position: { line, index }, ...(at !== undefined && { at }) },
          },
        ]
      : [],
  );
  return { kind: "events", events, ...(commit && at !== undefined && { at }) };
}

/** Events per line a stream mark can tell apart; a line holds far fewer. */
const markLineSpan = 2 ** 20;

/**
 * One number for an event's place in its stream, increasing with line and index, so a
 * thread can record that it has counted every event up to one. Several events share a
 * line, such as parallel calls that settle together, and each keeps its own mark.
 */
export function streamMarkIndex(position: { line: number; index: number }): number {
  return position.line * markLineSpan + Math.min(position.index, markLineSpan - 1);
}

export function stringField(object: Record<string, unknown> | undefined, key: string) {
  const value = object?.[key];
  return typeof value === "string" ? value : undefined;
}
