import type { Pack, PackModel } from "@shared/pack.ts";

/**
 * What a sent message's tags and quotes point at, found in the open pack. The text sent to
 * the agent is untouched; this only decides how the chat shows it.
 */
export type TagTarget =
  | { kind: "model"; model: PackModel }
  /** The open pack or another one, by id. */
  | { kind: "pack"; packId: string; name: string }
  | { kind: "scene"; name: string }
  | { kind: "reference"; name: string; path: string }
  | { kind: "document"; name: string };

export type MessageTextPart =
  | { type: "text"; text: string }
  /** `source` is the tag as written, for a chip that can't show it. */
  | { type: "tag"; source: string; target: TagTarget }
  /** A run of `> ` lines, without their markers. */
  | { type: "quote"; text: string };

const norm = (name: string) => name.trim().toLowerCase();
const same = (a: string, b: string) => norm(a) === norm(b);

/** The `@{Name}` tags the composer writes: a bare name, or `pack:`, `pack reference:` and so on. */
const tagPattern = /@\{([^}\n]{1,200})\}/g;
const prefixed = /^(pack|pack reference|pack document|model reference)\s*:\s*(.+)$/i;

/** Whether a message is worth parsing at all; most are plain. */
export const mentionsAnotherPack = (text: string) => /@\{pack\s*:/i.test(text);

function resolveTag(
  inner: string,
  pack: Pack,
  packs: ReadonlyArray<{ id: string; name: string }>,
): TagTarget | undefined {
  const match = inner.match(prefixed);
  if (match) {
    const kind = match[1]!.toLowerCase();
    const name = match[2]!;
    if (kind === "pack") {
      if (same(pack.name, name)) return { kind: "pack", packId: pack.id, name: pack.name };
      const other = packs.find((item) => same(item.name, name));
      return other ? { kind: "pack", packId: other.id, name: other.name } : undefined;
    }
    if (kind === "pack document") {
      const document = pack.documents?.find((item) => same(item.name, name));
      return document && { kind: "document", name: document.name };
    }
    const references =
      kind === "pack reference" ? pack.references : pack.models.flatMap((m) => m.references);
    const reference = references.find((item) => same(item.name, name));
    return reference && { kind: "reference", name: reference.name, path: reference.path };
  }
  const model = pack.models.find((item) => same(item.name, inner));
  if (model) return { kind: "model", model };
  const scene = pack.scenes.find((item) => same(item.name, inner));
  if (scene) return { kind: "scene", name: scene.name };
  if (same(pack.name, inner)) return { kind: "pack", packId: pack.id, name: pack.name };
  return undefined;
}

/** `@{...}` tags that name something in the pack become tags; the rest stays text. */
function splitTags(
  text: string,
  pack: Pack,
  packs: ReadonlyArray<{ id: string; name: string }>,
): MessageTextPart[] {
  const parts: MessageTextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(tagPattern)) {
    const target = resolveTag(match[1]!, pack, packs);
    if (!target) continue;
    if (match.index > cursor) parts.push({ type: "text", text: text.slice(cursor, match.index) });
    parts.push({ type: "tag", source: match[0], target });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ type: "text", text: text.slice(cursor) });
  return parts;
}

const quoteLine = /^>(?: (.*))?$/;

/**
 * A message's text as plain text, tags and quotes. Runs of `> ` lines, as a cited passage is
 * sent, become quotes; the blank lines around one go, since the quote is a block of its own.
 * `packs` names the other packs a `@{pack: Name}` can mean; the open pack needs no list.
 */
export function splitMessageText(
  text: string,
  pack: Pack,
  packs: ReadonlyArray<{ id: string; name: string }> = [],
): MessageTextPart[] {
  if (!text.includes("@{") && !/^>/m.test(text)) return [{ type: "text", text }];
  const parts: MessageTextPart[] = [];
  let plain: string[] = [];
  let quote: string[] = [];
  const flushPlain = (trimStart: boolean) => {
    // Plain lines keep their own line breaks; the break before a quote is the block edge.
    const joined = plain.join("\n");
    plain = [];
    const body = trimStart ? joined.replace(/^\n+/, "") : joined;
    if (body) parts.push(...splitTags(body, pack, packs));
  };
  const flushQuote = () => {
    if (quote.length) parts.push({ type: "quote", text: quote.join("\n").trim() });
    quote = [];
  };
  let afterQuote = false;
  for (const line of text.split("\n")) {
    const quoted = line.match(quoteLine);
    // A bare `>` quotes nothing unless it sits inside a quote, as a paragraph break.
    if (quoted && (quote.length || quoted[1]?.trim())) {
      if (!quote.length) {
        flushPlain(afterQuote);
        // The newline that ended the text before this quote belongs to the block edge.
        const last = parts.at(-1);
        if (last?.type === "text") last.text = last.text.replace(/\n+$/, "");
      }
      quote.push(quoted[1] ?? "");
    } else {
      if (quote.length) {
        flushQuote();
        afterQuote = true;
      }
      plain.push(line);
    }
  }
  if (quote.length) flushQuote();
  flushPlain(afterQuote);
  return parts.filter((part) => part.type !== "text" || part.text !== "");
}
