import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { packNotes, packScope } from "../agent/lib/pack-notes.ts";
import saveNote from "../agent/tools/save_pack_note.ts";
import removeNote from "../agent/tools/remove_pack_note.ts";
import webSearch, { webResearcher } from "../agent/tools/web_search.ts";
import { createPack, deletePackNote, getPack, savePackNote } from "../src/main/store.ts";
import { formatPackNotes, maxPackNotes } from "../src/shared/pack-notes.ts";

let directory: string;
let previousDirectory: string | undefined;
beforeEach(() => {
  previousDirectory = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-notes-"));
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousDirectory;
  fs.rmSync(directory, { recursive: true, force: true });
});

const scopeContext = (attributes: Record<string, string>) =>
  ({ session: { auth: { current: { attributes } } } }) as never;

test("notes are added, replaced by ID, bounded and removed", () => {
  const pack = createPack("Notes fixture");
  const note = savePackNote(pack.id, { title: " Pallet ", text: "1200 × 800 mm" });
  assert.equal(note.title, "Pallet");
  const updated = savePackNote(pack.id, { title: "Pallet", text: "1200 × 800 × 144 mm" }, note.id);
  assert.equal(updated.id, note.id);
  assert.deepEqual(
    getPack(pack.id).notes?.map((item) => item.text),
    ["1200 × 800 × 144 mm"],
  );
  assert.throws(
    () => savePackNote(pack.id, { title: "x", text: "y" }, crypto.randomUUID()),
    /not found/,
  );
  assert.throws(() => savePackNote(pack.id, { title: "x", text: "y".repeat(1201) }));
  for (let index = 1; index < maxPackNotes; index += 1)
    savePackNote(pack.id, { title: `Note ${index}`, text: "Kept" });
  assert.throws(() => savePackNote(pack.id, { title: "One more", text: "Rejected" }), /up to/);
  deletePackNote(pack.id, note.id);
  assert.equal(getPack(pack.id).notes?.length, maxPackNotes - 1);
});

test("the notes memory is scoped to the pack CatKit names, never to model input", () => {
  const packId = crypto.randomUUID();
  assert.equal(packScope(scopeContext({ packId })), packId);
  assert.equal(packScope(scopeContext({})), null);
  assert.equal(packScope(scopeContext({ packId: "../other" })), null);
  assert.equal(packScope({ session: { auth: { current: null } } } as never), null);
});

test("recall replaces one stable message and the tools edit only the request's pack", async () => {
  const pack = createPack("Scoped notes");
  const other = createPack("Other pack");
  const memory = { scope: { key: "key", namespace: "notes", value: pack.id }, slot: "notes" };
  const recall = () =>
    packNotes.recall["turn.started"]({ memory } as never) as {
      messages: { id: string; content: string }[];
    };
  assert.deepEqual(recall().messages, [{ id: "pack-notes", content: formatPackNotes([]) }]);

  const request = scopeContext({ packId: pack.id });
  const saved = (await saveNote.execute(
    {
      id: null,
      title: "EPAL 1",
      text: "1200 × 800 × 144 mm, https://www.epal-pallets.org",
    } as never,
    request,
  )) as { id: string };
  assert.match(recall().messages[0]!.content, new RegExp(`## EPAL 1\nID ${saved.id}`));
  assert.equal(getPack(other.id).notes, undefined);
  await assert.rejects(
    async () => saveNote.execute({ id: null, title: "x", text: "y" } as never, scopeContext({})),
    /open CatKit pack/,
  );

  await removeNote.execute({ id: saved.id } as never, request);
  assert.deepEqual(getPack(pack.id).notes, []);
  assert.match(recall().messages[0]!.content, /No notes are saved/);
});

test("the notes memory only recalls, so checkpoints never capture a tool resolver's context", () => {
  // Eve stores a memory provider's per-turn tool resolver with its whole call
  // context, every image in the conversation included, at every step.
  assert.equal("tools" in packNotes, false);
});

test("web search asks the researcher and returns its sourced answer", async (t) => {
  const research = t.mock.method(webResearcher, "research", async () => ({
    answer: "EPAL 1 is 1200 × 800 × 144 mm.",
    sources: [{ title: "EPAL", url: "https://www.epal-pallets.org" }],
  }));
  const signal = new AbortController().signal;
  const result = await webSearch.execute({ request: "EUR-pallet dimensions" }, {
    abortSignal: signal,
  } as never);
  assert.deepEqual(research.mock.calls[0]!.arguments, ["EUR-pallet dimensions", signal]);
  assert.equal((result as { sources: unknown[] }).sources.length, 1);
});
