import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  appendThreadChat,
  createPack,
  findTurnaround,
  getPack,
  getPackText,
  listPacks,
  setThreadSession,
  updatePack,
  packFile,
} from "../src/main/store.ts";

let root: string;
const previous = process.env.CATKIT_DATA_DIR;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-text-"));
  process.env.CATKIT_DATA_DIR = root;
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
});

/** What the agent or Claude Code does from its own process. */
function writeElsewhere(packId: string, change: (manifest: Record<string, unknown>) => void) {
  const file = path.join(root, "packs", packId, "pack.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  change(manifest);
  const temp = `${file}.other.tmp`;
  fs.writeFileSync(temp, JSON.stringify(manifest, null, 2));
  fs.renameSync(temp, file);
}

test("the pack's text is the pack as getPack reads it", () => {
  const pack = createPack("Text");
  assert.deepEqual(JSON.parse(getPackText(pack.id)), JSON.parse(JSON.stringify(getPack(pack.id))));
});

test("the text after a save here is the pack as read, with each message once", () => {
  const pack = createPack("Text");
  updatePack(pack.id, { name: "Saved" });
  setThreadSession(pack.id, pack.id, "session");
  appendThreadChat(pack.id, pack.id, {
    id: "message",
    role: "user",
    text: "Only once, please",
    createdAt: new Date().toISOString(),
  });
  const text = JSON.parse(getPackText(pack.id));
  assert.equal(text.threads[0].sessionId, "session");
  assert.equal(getPackText(pack.id).split("Only once, please").length, 2);
  assert.deepEqual(text, JSON.parse(JSON.stringify(getPack(pack.id))));
});

test("a save, from this process or another, shows in the next read", () => {
  const pack = createPack("Text");
  assert.equal(JSON.parse(getPackText(pack.id)).name, "Text");
  updatePack(pack.id, { name: "Renamed" });
  assert.equal(JSON.parse(getPackText(pack.id)).name, "Renamed");
  writeElsewhere(pack.id, (manifest) => {
    manifest.name = "Elsewhere";
  });
  assert.equal(JSON.parse(getPackText(pack.id)).name, "Elsewhere");
});

test("a pack prepared at startup follows edits even with the same size and updatedAt", () => {
  const pack = createPack("First");
  const file = path.join(root, "packs", pack.id, "pack.json");
  // Force a cold view, then warm both caches as the preload does.
  writeElsewhere(pack.id, () => {});
  const first = listPacks()[0]!;
  assert.equal(JSON.parse(getPackText(first.id)).name, "First");
  const before = fs.statSync(file);

  writeElsewhere(pack.id, (manifest) => {
    manifest.name = "Other";
  });
  assert.equal(fs.statSync(file).size, before.size);
  assert.equal(listPacks()[0]?.name, "Other");
  assert.deepEqual(JSON.parse(getPackText(first.id)), JSON.parse(JSON.stringify(getPack(pack.id))));
});

test("the pack list and text follow an in-place edit that preserves size and mtime", async (t) => {
  const pack = createPack("First");
  const file = packFile(pack.id, "pack.json");
  // Use a whole second so utimes can restore mtime exactly, down to the nanosecond.
  const time = new Date("2020-01-01T00:00:00Z");
  fs.utimesSync(file, time, time);
  const before = fs.statSync(file, { bigint: true });
  const names = () => [listPacks()[0]?.name, JSON.parse(getPackText(pack.id)).name];
  assert.deepEqual(names(), ["First", "First"]);

  await delay(20); // Let the filesystem clock advance before the in-place write.
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("First", "Other"));
  fs.utimesSync(file, time, time);
  const after = fs.statSync(file, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.size, before.size);
  assert.equal(after.mtimeNs, before.mtimeNs);
  if (after.ctimeNs === before.ctimeNs) return t.skip("Filesystem reported no change to ctime");
  assert.deepEqual(names(), ["Other", "Other"]);
});

test("a removed pack stops reading rather than answering from memory", () => {
  const pack = createPack("Text");
  getPackText(pack.id);
  fs.rmSync(path.join(root, "packs", pack.id), { recursive: true });
  assert.throws(() => getPackText(pack.id));
  assert.deepEqual(listPacks(), []);
});

test("the list of packs follows saves made elsewhere", () => {
  const pack = createPack("Text");
  assert.equal(listPacks()[0]?.name, "Text");
  writeElsewhere(pack.id, (manifest) => {
    manifest.name = "Elsewhere";
  });
  assert.equal(listPacks()[0]?.name, "Elsewhere");
});

test("looking up a turnaround doesn't hand out a revision that isn't in the pack", () => {
  const pack = createPack("Text");
  assert.throws(
    () =>
      findTurnaround(
        pack.id,
        "00000000-0000-4000-8000-000000000000",
        "00000000-0000-4000-8000-000000000001",
      ),
    /not found/,
  );
});

test("packFile stays inside the pack", () => {
  const pack = createPack("Text");
  assert.equal(
    packFile(pack.id, "captures/a.png"),
    path.join(root, "packs", pack.id, "captures/a.png"),
  );
  assert.throws(() => packFile(pack.id, "../other/a.png"), /Invalid asset path/);
  assert.throws(() => packFile(pack.id, "/etc/passwd"), /Invalid asset path/);
  assert.throws(() => packFile("not-a-pack", "a.png"), /Invalid pack/);
});
