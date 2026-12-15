import { getDocument, PDFWorker, type PDFPageProxy } from "pdfjs-dist";
import jbig2 from "pdfjs-dist/wasm/jbig2.wasm?url&inline";
import openjpeg from "pdfjs-dist/wasm/openjpeg.wasm?url&inline";
import { maxPageEdge, maxPdfPages } from "@shared/documents.ts";

// Inlined because a packaged window loads from file://, which can't fetch its own files.
const decoders: Record<string, string> = { "jbig2.wasm": jbig2, "openjpeg.wasm": openjpeg };

/**
 * Hands PDF.js the decoders scanned pages need. Other requests, for fonts a PDF doesn't
 * embed, fail, and PDF.js falls back to the system's.
 */
class BundledBinaryData {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const decoder = decoders[filename];
    if (!decoder) throw new Error(`${filename} is not bundled.`);
    return Uint8Array.from(atob(decoder.split(",")[1] ?? ""), (char) => char.charCodeAt(0));
  }
}

export interface PdfPage {
  text: string;
  image: Uint8Array;
}

async function pageText(page: PDFPageProxy): Promise<string> {
  const { items } = await page.getTextContent();
  return items
    .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
    .join("")
    .trim();
}

async function pageImage(page: PDFPageProxy): Promise<Uint8Array> {
  const { width, height } = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: maxPageEdge / Math.max(width, height) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, viewport }).promise;
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", 0.85),
  );
  if (!blob) throw new Error("Could not encode a page of that PDF.");
  return new Uint8Array(await blob.arrayBuffer());
}

/** Every page's text and image, so the agent can read a PDF with no renderer of its own. */
export async function readPdf(
  source: Uint8Array,
  onProgress?: (page: number, pageCount: number) => void,
): Promise<PdfPage[]> {
  const worker = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" });
  // PDF.js's types say a port is always null, but it is how a caller supplies its worker.
  const pdfWorker = new PDFWorker({ port: worker as never });
  // PDF.js takes ownership of the buffer it is given, so it gets a copy.
  const task = getDocument({
    data: source.slice(),
    worker: pdfWorker,
    BinaryDataFactory: BundledBinaryData,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > maxPdfPages)
      throw new Error(
        `That PDF has ${pdf.numPages} pages; split it to ${maxPdfPages} or fewer and add the parts.`,
      );
    const pages: PdfPage[] = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      onProgress?.(number, pdf.numPages);
      const page = await pdf.getPage(number);
      pages.push({ text: await pageText(page), image: await pageImage(page) });
      page.cleanup();
    }
    return pages;
  } catch (cause) {
    if (cause instanceof Error && cause.name === "PasswordException")
      throw new Error("That PDF has a password. Remove it and add the PDF again.");
    if (cause instanceof Error && cause.name === "InvalidPDFException")
      throw new Error("That PDF looks damaged. Export or download it again and add the new file.");
    throw cause;
  } finally {
    await task.destroy();
    pdfWorker.destroy();
    worker.terminate();
  }
}
