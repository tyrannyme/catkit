import type { Pack } from "@shared/pack.ts";
import { documentKind } from "@shared/documents.ts";

/** Adds a Markdown or PDF file to the pack. A PDF's pages are read here, in the window. */
export async function importDocument(
  packId: string,
  file: File,
  onProgress?: (page: number, pageCount: number) => void,
): Promise<Pack> {
  const kind = documentKind(file.name);
  if (kind === "markdown")
    return window.catkit.addMarkdownDocument(packId, file.name, await file.text());
  if (kind !== "pdf") throw new Error("Use a Markdown or PDF file.");
  const { readPdf } = await import("./pdf-read.ts");
  const source = new Uint8Array(await file.arrayBuffer());
  const pages = await readPdf(source, onProgress);
  return window.catkit.addPdfDocument(packId, file.name, source, pages);
}
