import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { appendChatNote, withChatMemory } from "../../agent/lib/chat-memory-store.ts";
import { clearPlan, savePlan } from "../../agent/lib/work-plan.ts";
import { CatkitError } from "../shared/errors.ts";
import {
  addModel,
  addRevision,
  chatMemoryDirectory,
  createPack,
  exportBackup,
  getPack,
  listPacks,
  ensureSamplePack,
  restoreBackup,
  saveReviewImage,
  saveReviewRender,
  saveTurnaround,
  scanPacks,
  setActiveThread,
} from "./store.ts";

/** A library of its own, and every file in it by its content. */
function library(t: TestContext) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-format-"));
  const data = path.join(folder, "library");
  fs.mkdirSync(data);
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = data;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const marker = path.join(data, "library.json");
  const contents = () =>
    fs
      .readdirSync(data, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort()
      .map((file) => [file, fs.readFileSync(file, "base64")]);
  return { folder, data, marker, contents };
}

const refuses = (act: () => unknown, code: string, says: RegExp) =>
  assert.rejects(
    async () => act(),
    (error) => {
      assert.ok(error instanceof CatkitError, String(error));
      assert.equal(error.code, code);
      assert.match(String(error), says);
      return true;
    },
  );

test("a library or a pack of a newer CatKit is refused, with every byte left alone", async (t) => {
  const { folder, data, marker, contents } = library(t);
  const pack = createPack("Market");
  const model = addModel(pack.id, "Crate");
  const threadId = getPack(pack.id).threads![0]!.id;
  const backup = path.join(folder, "market.zip");
  await exportBackup(pack.id, backup);
  assert.equal(JSON.parse(fs.readFileSync(marker, "utf8")).format, 1);

  // This process had the library open before the newer one marked it.
  const acts = [
    () => listPacks(),
    () => getPack(pack.id),
    () => createPack("Harbour"),
    () => addModel(pack.id, "Barrel"),
    () => setActiveThread(pack.id, threadId),
    () => saveReviewRender(pack.id, model.id, crypto.randomUUID(), "front", "AAAA"),
    () => restoreBackup(backup),
  ];
  fs.writeFileSync(marker, '{ "format": 2 }');
  const marked = contents();
  for (const act of acts) await refuses(act, "missing", /newer CatKit \(format 2.*Update CatKit/s);
  assert.deepEqual(contents(), marked);

  // The pack the newer one has converted says so itself too.
  fs.writeFileSync(marker, '{ "format": 1 }');
  const file = path.join(data, "packs", pack.id, "pack.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...saved, schemaVersion: 2, scenes: { one: {} } }));
  const converted = contents();
  await refuses(() => getPack(pack.id), "missing", /newer CatKit \(format 2/);
  await refuses(() => addModel(pack.id, "Barrel"), "missing", /newer CatKit \(format 2/);
  assert.deepEqual(contents(), converted);
});

test("no file beside a newer CatKit's pack.json is written either", async (t) => {
  const { data, contents } = library(t);
  const pack = createPack("Market");
  const model = addModel(pack.id, "Lantern");
  const glb = fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));
  const revision = addRevision(pack.id, model.id, glb, "import", "First").models[0]!.revisions[0]!;
  const threadId = getPack(pack.id).threads![0]!.id;
  const memory = chatMemoryDirectory(pack.id, threadId);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
  const picture = `data:image/png;base64,${png}`;
  await appendChatNote(memory, "Use two tones.", "tones");
  savePlan(memory, [{ content: "Build the crate", status: "pending", priority: "medium" }]);

  const file = path.join(data, "packs", pack.id, "pack.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...saved, schemaVersion: 2 }));
  const before = contents();
  const acts = {
    "a review's picture": () =>
      saveReviewImage(pack.id, model.id, revision.id, "ready", "review", png),
    "a render": () => saveReviewRender(pack.id, model.id, revision.id, "front", png),
    "a turnaround": () => saveTurnaround(pack.id, model.id, revision.id, png),
    "a note in a conversation": () => appendChatNote(memory, "Use three tones.", "tones"),
    "a conversation's view": () => withChatMemory(memory, (store) => store.saveView()),
    "a picture in a conversation": () =>
      withChatMemory(memory, (store) => void store.archiveValue({ url: picture })),
    "a plan": () => savePlan(memory, [{ content: "Paint", status: "pending", priority: "low" }]),
    "a finished plan": () => clearPlan(memory),
  };
  for (const [what, act] of Object.entries(acts)) {
    await refuses(act, "missing", /newer CatKit \(format 2/);
    assert.deepEqual(contents(), before, what);
  }
});

test("a damaged marker or pack is named and left as it is, never taken for a new one", async (t) => {
  const { data, marker, contents } = library(t);
  const pack = createPack("Market");
  const file = path.join(data, "packs", pack.id, "pack.json");
  const whole = fs.readFileSync(file);
  for (const damage of ["", "{", "null", '{"format":"one"}']) {
    fs.writeFileSync(marker, damage);
    const before = contents();
    await refuses(() => listPacks(), "damaged", /library\.json can't be read.*delete that file/s);
    await refuses(() => addModel(pack.id, "Crate"), "damaged", /library\.json/);
    assert.deepEqual(contents(), before);
  }
  fs.rmSync(marker);
  assert.equal(listPacks().length, 1);
  assert.ok(fs.existsSync(marker));
  for (const damage of ["", whole.subarray(0, 40).toString(), "{}", '{"schemaVersion":1}']) {
    fs.writeFileSync(file, damage);
    const before = contents();
    await refuses(() => getPack(pack.id), "damaged", /pack\.json can't be read.*restore a backup/s);
    await refuses(() => addModel(pack.id, "Crate"), "damaged", /pack\.json/);
    assert.deepEqual(contents(), before);
  }
});

test("a backup of a newer CatKit is refused for what it is", async (t) => {
  const { folder, contents } = library(t);
  const pack = createPack("Market");
  const backup = path.join(folder, "market.zip");
  await exportBackup(pack.id, backup);
  const before = contents();
  const newer = path.join(folder, "newer.zip");
  const files = unzipSync(fs.readFileSync(backup));
  const json = (name: string) => JSON.parse(strFromU8(files[name]!));
  files["pack.json"] = strToU8(JSON.stringify({ ...json("pack.json"), schemaVersion: 2 }));
  const manifest = json("catkit-backup.json");
  const listed = manifest.files.find((item: { path: string }) => item.path === "pack.json");
  listed.bytes = files["pack.json"].length;
  listed.sha256 = createHash("sha256").update(files["pack.json"]).digest("hex");
  files["catkit-backup.json"] = strToU8(JSON.stringify(manifest));
  fs.writeFileSync(newer, zipSync(files));
  await refuses(() => restoreBackup(newer), "missing", /newer CatKit \(format 2/);
  assert.deepEqual(contents(), before);
});

test("a pack that can't be read is listed with why, and no sample is added beside it", async (t) => {
  const { data, contents } = library(t);
  const [market, harbour, empty] = ["Market", "Harbour", "Empty"].map((name) => createPack(name));
  const folder = (id: string) => path.join(data, "packs", id);
  fs.writeFileSync(path.join(folder(market!.id), "pack.json"), "{");
  // Its models are there, so it isn't a pack that never was.
  fs.mkdirSync(path.join(folder(harbour!.id), "models"));
  fs.rmSync(path.join(folder(harbour!.id), "pack.json"));
  // As left by a pack being made, or a restore.
  fs.rmSync(folder(empty!.id), { recursive: true });
  fs.mkdirSync(folder(empty!.id));
  fs.writeFileSync(path.join(folder(empty!.id), "pack.json.1.tmp"), "{");
  fs.mkdirSync(path.join(data, "packs", "catkit-restore-1-1-abcdef"));
  const before = contents();
  ensureSamplePack("no fixtures");
  const { packs, unreadable } = scanPacks();
  assert.deepEqual(packs, []);
  assert.deepEqual(contents(), before);
  assert.deepEqual(
    unreadable.map(({ id, folder: at, error }) => [id, at, error.code]).sort(),
    [market!, harbour!].map(({ id }) => [id, folder(id), "damaged"]).sort(),
  );
  await refuses(() => getPack(harbour!.id), "damaged", /pack\.json can't be read: it is missing/);
  await refuses(() => getPack(empty!.id), "not_found", /no pack/);
});
