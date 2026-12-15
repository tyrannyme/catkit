import { packTag } from "../shared/chat-message.ts";

/**
 * Citations point the agent at something without retyping it: models or captures
 * from the tray, another pack, or a passage of the agent's own reply. Each waits as
 * a chip above the composer with an optional comment, and joins the message text
 * when it is sent. Queued messages keep them separate from their text, so editing
 * never drops one.
 */
export type Citation =
  | { id: string; kind: "models"; names: string[]; comment: string }
  | { id: string; kind: "captures"; captures: CaptureRef[]; comment: string }
  | { id: string; kind: "quote"; text: string; comment: string }
  /** Another pack the agent may read and copy from, but never change. */
  | { id: string; kind: "pack"; packId: string; name: string; comment: string };

/** A saved capture as chat names it: its tray label and its path in the pack. */
export type CaptureRef = { label: string; path: string };

/** The longest quote sent to the agent; the chip shows less. */
export const maxQuoteLength = 2000;

/** The `@{Name}` tag the agent resolves to a model or reference. */
export function modelTag(name: string): string {
  return `@{${name}}`;
}

/**
 * A capture as a Markdown link to its exact path: the agent reopens it with
 * `read_capture`, and the chat shows it as an image link.
 */
export function captureLink({ label, path }: CaptureRef): string {
  return `[${label.replace(/[[\]\s]+/g, " ").trim() || "Capture"}](${path})`;
}

export function modelCitation(id: string, names: string[], comment: string): Citation {
  return { id, kind: "models", names, comment: comment.trim() };
}

export function captureCitation(id: string, captures: CaptureRef[], comment: string): Citation {
  return { id, kind: "captures", captures, comment: comment.trim() };
}

export function packCitation(id: string, packId: string, name: string, comment = ""): Citation {
  return { id, kind: "pack", packId, name, comment: comment.trim() };
}

export function quoteCitation(id: string, text: string, comment: string): Citation {
  const quote = text.trim();
  return {
    id,
    kind: "quote",
    text:
      quote.length > maxQuoteLength ? `${quote.slice(0, maxQuoteLength - 1).trimEnd()}…` : quote,
    comment: comment.trim(),
  };
}

/**
 * The text a citation adds to a message. Models use the `@{Name}` tags the agent
 * already resolves, captures their path links and a pack its `@{pack: Name}` tag,
 * followed by the comment; a quote becomes a Markdown blockquote with the comment
 * as the next paragraph.
 */
export function citationText(citation: Citation): string {
  if (citation.kind !== "quote") {
    const refs =
      citation.kind === "models"
        ? citation.names.map(modelTag).join(" ")
        : citation.kind === "pack"
          ? packTag(citation.name)
          : citation.captures.map(captureLink).join(" ");
    return citation.comment ? `${refs}: ${citation.comment}` : refs;
  }
  const quote = citation.text
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
  return citation.comment ? `${quote}\n\n${citation.comment}` : quote;
}

/** The chip's subject: the cited model or capture names, the pack's name, or the start of the quote. */
export function citationSubject(citation: Citation): string {
  if (citation.kind === "models") return citation.names.join(", ");
  if (citation.kind === "captures") return citation.captures.map((item) => item.label).join(", ");
  if (citation.kind === "pack") return citation.name;
  return `“${oneLine(citation.text)}”`;
}

/** The message as sent: each citation in order, then what the user typed. */
export function withCitations(text: string, citations: readonly Citation[] = []): string {
  return [...citations.map(citationText), text.trim()].filter(Boolean).join("\n\n");
}

/** A one-line description for chips, tooltips and queue rows. */
export function citationSummary(citation: Citation): string {
  const subject = citationSubject(citation);
  return citation.comment ? `${subject} · ${oneLine(citation.comment)}` : subject;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const isCaptureRef = (value: unknown): value is CaptureRef =>
  !!value &&
  typeof value === "object" &&
  typeof (value as CaptureRef).label === "string" &&
  typeof (value as CaptureRef).path === "string";

/** Citations read back from storage; anything malformed is dropped. */
export function readCitations(value: unknown): Citation[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): Citation[] => {
    if (!entry || typeof entry !== "object") return [];
    const { id, kind, names, captures, text, comment, packId, name } = entry as Record<
      string,
      unknown
    >;
    if (typeof id !== "string" || typeof comment !== "string") return [];
    if (
      kind === "models" &&
      Array.isArray(names) &&
      names.length &&
      names.every((name) => typeof name === "string")
    )
      return [modelCitation(id, names as string[], comment)];
    if (kind === "captures" && Array.isArray(captures) && captures.length) {
      if (!captures.every(isCaptureRef)) return [];
      const refs = captures.map(({ label, path }) => ({ label, path }));
      return [captureCitation(id, refs, comment)];
    }
    if (kind === "pack" && typeof packId === "string" && typeof name === "string" && name)
      return [packCitation(id, packId, name, comment)];
    if (kind === "quote" && typeof text === "string" && text.trim())
      return [quoteCitation(id, text, comment)];
    return [];
  });
}
