import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import readDocument from "../agent/tools/read_document.ts";
import packContext from "../agent/tools/pack_context.ts";
import {
  addMarkdownDocument,
  addPdfDocument,
  createPack,
  exportBackup,
  getPack,
  listPacks,
  packFile,
  readDocumentPages,
  restoreBackup,
  removeDocument,
  updateDocument,
} from "../src/main/store.ts";
import {
  documentKind,
  documentPagePath,
  maxPdfPages,
  searchPages,
  splitMarkdown,
} from "../src/shared/documents.ts";

let directory: string;
let previousDirectory: string | undefined;
beforeEach(() => {
  previousDirectory = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-documents-"));
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousDirectory;
  fs.rmSync(directory, { recursive: true, force: true });
});

const image = new Uint8Array([1, 2, 3]);

test("files are documents by their name, whatever the case", () => {
  assert.equal(documentKind("Style Guide.MD"), "markdown");
  assert.equal(documentKind("notes.markdown"), "markdown");
  assert.equal(documentKind("rules.PDF"), "pdf");
  assert.equal(documentKind("sheet.png"), null);
  assert.equal(documentKind("pdf"), null);
});

test("Markdown splits near the length at headings and joins back exactly", () => {
  const section = (title: string) => `# ${title}\n\n${"word ".repeat(30)}\n\n`;
  const text = ["One", "Two", "Three", "Four", "Five", "Six"].map(section).join("");
  const pages = splitMarkdown(text, 400);
  assert.ok(pages.length > 1);
  assert.equal(pages.join(""), text);
  assert.ok(pages.every((page) => page.length <= 400));
  assert.ok(pages.slice(1).every((page) => page.startsWith("# ")));
});

test("Markdown with no line breaks still splits, and short text stays one page", () => {
  const long = "x".repeat(1000);
  const pages = splitMarkdown(long, 400);
  assert.deepEqual(
    pages.map((page) => page.length),
    [400, 400, 200],
  );
  assert.deepEqual(splitMarkdown("short"), ["short"]);
});

test("a search finds pages with every word and quotes around the first", () => {
  const pages = ["The red barn has a tin roof.", "A red door.", "Tin cans and a RED roof."];
  assert.deepEqual(
    searchPages(pages, "red roof").map(({ page }) => page),
    [1, 3],
  );
  assert.match(searchPages(pages, "door")[0]!.snippet, /A red door\./);
  assert.deepEqual(searchPages(pages, "   "), []);
  const long = `${"a".repeat(300)} needle ${"b".repeat(300)}`;
  assert.match(searchPages([long], "needle")[0]!.snippet, /^….*needle.*…$/);
});

test("a Markdown document is stored with its source and pages", () => {
  const pack = createPack("Documents");
  const text = `# Rules\n\n${"Keep it simple. ".repeat(1500)}`;
  const [document] = addMarkdownDocument(pack.id, "rules.md", text).documents!;
  assert.equal(document!.kind, "markdown");
  assert.ok(document!.pageCount > 1);
  assert.equal(fs.readFileSync(packFile(pack.id, document!.path), "utf8"), text);
  assert.equal(readDocumentPages(pack.id, document!.id).join(""), text);
  assert.throws(() => addMarkdownDocument(pack.id, "blank.md", " \n "), /blank\.md is empty/);
});

test("a PDF is stored with each page's text and image", () => {
  const pack = createPack("Documents");
  const source = new TextEncoder().encode("%PDF-1.7");
  const stored = addPdfDocument(pack.id, "guide.pdf", source, [
    { text: "first", image },
    { text: "", image },
  ]);
  const document = stored.documents![0]!;
  assert.equal(document.pageCount, 2);
  assert.deepEqual(readDocumentPages(pack.id, document.id), ["first", ""]);
  assert.deepEqual(fs.readFileSync(packFile(pack.id, document.path)), Buffer.from(source));
  assert.ok(fs.existsSync(packFile(pack.id, documentPagePath(document.id, 2))));
});

test("a PDF needs pages, within the limit, and adds nothing when refused", () => {
  const pack = createPack("Documents");
  const source = new Uint8Array([1]);
  assert.throws(() => addPdfDocument(pack.id, "empty.pdf", source, []), /1 to 500 pages/);
  const many = Array.from({ length: maxPdfPages + 1 }, () => ({ text: "", image }));
  assert.throws(() => addPdfDocument(pack.id, "many.pdf", source, many), /1 to 500 pages/);
  assert.equal(getPack(pack.id).documents, undefined);
});

test("a document's note changes, and removing it deletes its files", () => {
  const pack = createPack("Documents");
  const id = addMarkdownDocument(pack.id, "a.md", "text").documents![0]!.id;
  assert.equal(updateDocument(pack.id, id, { note: "Tone" }).documents![0]!.note, "Tone");
  const folder = packFile(pack.id, `documents/${id}`);
  assert.ok(fs.existsSync(folder));
  assert.deepEqual(removeDocument(pack.id, id).documents, []);
  assert.ok(!fs.existsSync(folder));
  assert.throws(() => removeDocument(pack.id, id), /Document not found/);
});

type ReadResult = {
  name: string;
  pageCount: number;
  pages?: { page: number; text: string }[];
  nextPage?: number;
  hint?: string;
  matchCount?: number;
  matches?: { page: number; snippet: string }[];
  page?: number;
  text?: string;
  base64?: string;
};

const read = async (input: Record<string, unknown>) =>
  (await readDocument.execute!(input as never, {} as never)) as ReadResult;

function pdfFixture(pages: string[]) {
  const pack = createPack("Documents");
  const stored = addPdfDocument(
    pack.id,
    "guide.pdf",
    new Uint8Array([1]),
    pages.map((text) => ({ text, image })),
  );
  return { packId: pack.id, documentId: stored.documents![0]!.id };
}

test("the agent reads pages up to the limit and continues from nextPage", async () => {
  const { packId, documentId } = pdfFixture(["a".repeat(15_000), "b".repeat(15_000), "c"]);
  const first = await read({ packId, documentId });
  assert.deepEqual(
    first.pages?.map(({ page }) => page),
    [1],
  );
  assert.equal(first.nextPage, 2);
  const rest = await read({ packId, documentId, page: first.nextPage });
  assert.deepEqual(
    rest.pages?.map(({ page }) => page),
    [2, 3],
  );
  assert.equal(rest.nextPage, undefined);
  await assert.rejects(async () => read({ packId, documentId, page: 4 }), /has 3 pages/);
});

test("a page over the limit is cut rather than never read", async () => {
  const { packId, documentId } = pdfFixture(["a".repeat(30_000), "b"]);
  const result = await read({ packId, documentId });
  assert.equal(result.pages?.[0]?.text.length, 24_000);
  assert.equal(result.nextPage, 2);
});

test("the agent searches a document", async () => {
  const { packId, documentId } = pdfFixture(["red barn", "blue barn"]);
  const result = await read({ packId, documentId, query: "BLUE" });
  assert.equal(result.matchCount, 1);
  assert.equal(result.matches?.[0]?.page, 2);
});

test("a scanned PDF points the agent at its page images, which reach vision", async () => {
  const { packId, documentId } = pdfFixture(["", "second"]);
  const noText = pdfFixture([""]);
  assert.match((await read(noText)).hint ?? "", /view: true/);
  const viewed = await read({ packId, documentId, page: 2, view: true });
  assert.equal(viewed.text, "second");
  assert.equal(viewed.base64, Buffer.from(image).toString("base64"));
  const output = await readDocument.toModelOutput!(viewed as never);
  assert.ok(output.type === "content");
  assert.equal(output.value.length, 2);
  assert.deepEqual(output.value[1], {
    type: "file",
    data: { type: "data", data: viewed.base64 },
    mediaType: "image/webp",
  });
});

test("Markdown has no page images, and other packs' documents aren't found", async () => {
  const pack = createPack("Documents");
  const documentId = addMarkdownDocument(pack.id, "a.md", "text").documents![0]!.id;
  await assert.rejects(
    async () => read({ packId: pack.id, documentId, view: true }),
    /Only a PDF has page images/,
  );
  const other = createPack("Other");
  await assert.rejects(
    async () => read({ packId: other.id, documentId }),
    /Document not found in this pack/,
  );
});

test("pack_context indexes documents and leaves them out of a pack without any", async () => {
  const pack = createPack("Documents");
  const context = () =>
    packContext.execute!({ packId: pack.id } as never, {} as never) as Record<string, unknown>;
  assert.equal(context().documents, undefined);
  const added = addMarkdownDocument(pack.id, "rules.md", "text");
  updateDocument(pack.id, added.documents![0]!.id, { note: "Tone" });
  assert.deepEqual(context().documents, [
    { id: added.documents![0]!.id, name: "rules.md", note: "Tone", kind: "markdown", pageCount: 1 },
  ]);
});

test("a backup carries documents, and one missing a page image is refused", async () => {
  const pack = createPack("Documents");
  addMarkdownDocument(pack.id, "a.md", "markdown text");
  const stored = addPdfDocument(pack.id, "b.pdf", new Uint8Array([1]), [
    { text: "pdf text", image },
  ]);
  const pdf = stored.documents![1]!;
  const archive = path.join(directory, "..", `${path.basename(directory)}-backup.zip`);
  try {
    await exportBackup(pack.id, archive);
    const restored = await restoreBackup(archive);
    assert.equal(listPacks().length, 2);
    assert.deepEqual(readDocumentPages(restored.id, pdf.id), ["pdf text"]);
    assert.ok(fs.existsSync(packFile(restored.id, documentPagePath(pdf.id, 1))));
    assert.equal(
      readDocumentPages(restored.id, restored.documents![0]!.id).join(""),
      "markdown text",
    );
    fs.rmSync(packFile(pack.id, documentPagePath(pdf.id, 1)));
    await assert.rejects(exportBackup(pack.id, archive), /page|missing/);
  } finally {
    fs.rmSync(archive, { force: true });
  }
});
