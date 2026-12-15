import type { PackDocument } from "./pack.ts";

export const maxMarkdownBytes = 5 * 1024 * 1024;
export const maxPdfBytes = 200 * 1024 * 1024;
export const maxPdfPages = 500;
/** The longest side of a stored PDF page image: small type stays readable to the agent. */
export const maxPageEdge = 1600;
/** Where a Markdown document is cut into pages, so the agent can read a long one in parts. */
export const markdownPageLength = 8000;

/** What a file is as a document, by its name; browsers rarely report a type for Markdown. */
export function documentKind(fileName: string): PackDocument["kind"] | null {
  if (/\.(?:md|markdown)$/i.test(fileName)) return "markdown";
  if (/\.pdf$/i.test(fileName)) return "pdf";
  return null;
}

export const documentTextPath = (documentId: string) => `documents/${documentId}/text.json`;

/** A PDF page's stored image, by its one-based number. */
export const documentPagePath = (documentId: string, page: number) =>
  `documents/${documentId}/pages/${page}.webp`;

/**
 * Cuts Markdown into pages near `length`, preferring a heading, then a blank line, then
 * any line end. Joining the pages gives the text back exactly.
 */
export function splitMarkdown(text: string, length = markdownPageLength): string[] {
  const pages: string[] = [];
  let rest = text;
  while (rest.length > length) {
    const window = rest.slice(0, length);
    const minimum = Math.floor(length / 2);
    const cut = [/\n(?=#{1,6} )/g, /\n\s*\n/g, /\n/g]
      .map((pattern) => {
        const ends = [...window.matchAll(pattern)].map((match) => match.index + match[0].length);
        return ends.at(-1) ?? 0;
      })
      .find((end) => end >= minimum);
    pages.push(rest.slice(0, cut ?? length));
    rest = rest.slice(cut ?? length);
  }
  if (rest || !pages.length) pages.push(rest);
  return pages;
}

export interface DocumentMatch {
  page: number;
  snippet: string;
}

/** The pages holding every word of `query`, each with the text around its first word. */
export function searchPages(pages: string[], query: string): DocumentMatch[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const matches: DocumentMatch[] = [];
  pages.forEach((text, index) => {
    const lower = text.toLowerCase();
    if (!words.every((word) => lower.includes(word))) return;
    const at = lower.indexOf(words[0]!);
    const start = Math.max(0, at - 120);
    const end = Math.min(text.length, at + 200);
    const snippet = text.slice(start, end).replace(/\s+/g, " ").trim();
    matches.push({
      page: index + 1,
      snippet: `${start > 0 ? "…" : ""}${snippet}${end < text.length ? "…" : ""}`,
    });
  });
  return matches;
}
