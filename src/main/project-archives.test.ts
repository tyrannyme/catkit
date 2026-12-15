import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { tinyHdr } from "../../tests/hdri-fixture.ts";
import {
  addModel,
  addRevision,
  appendThreadChat,
  createPack,
  createThread,
  exportBackup,
  filmFile,
  getPack,
  readAsset,
  removeCapture,
  importHdri,
  readAssetBytes,
  restoreBackup,
  saveCapture,
  saveFilm,
  setScene,
  setThreadSession,
} from "./store.ts";

const fixture = fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));
let directory: string;
let previous: string | undefined;

beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-archive-test-"));
  process.env.CATKIT_DATA_DIR = directory;
});

afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

function archiveFile(name: string): string {
  return path.join(directory, name);
}

test("full backup restores history, sources, and retained chat images under a new project ID", async () => {
  const pack = createPack("Backup test");
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, fixture, "blender", "First", {
    script: "# make lantern\n",
    blend: Buffer.from("BLENDER source"),
    vox: Buffer.from("VOX source"),
  });
  const capture = saveCapture(pack.id, Buffer.from("old chat image").toString("base64"))
    .captures[0]!;
  removeCapture(pack.id, capture);
  appendThreadChat(pack.id, pack.id, {
    id: crypto.randomUUID(),
    role: "assistant",
    text: `See ${capture}`,
    createdAt: new Date().toISOString(),
  });
  setThreadSession(pack.id, pack.id, "old-machine-session");
  const threaded = createThread(pack.id, { kind: "model", itemId: model.id }, "Model chat");
  const thread = threaded.threads!.find((item) => item.scope.kind === "model")!;
  setThreadSession(pack.id, thread.id, "another-machine-session");
  const backup = archiveFile("backup.zip");
  await exportBackup(pack.id, backup);
  const restored = await restoreBackup(backup);
  assert.notEqual(restored.id, pack.id);
  assert.equal(restored.threads![0]!.sessionId, null);
  assert.equal(restored.threads![0]!.chat[0]?.text, `See ${capture}`);
  assert.equal(restored.threads?.find((item) => item.id === thread.id)?.sessionId, null);
  assert.ok(restored.threads?.some((item) => item.id === restored.id));
  assert.deepEqual(restored.models[0]?.revisions, getPack(pack.id).models[0]?.revisions);
  assert.equal(
    readAsset(restored.id, capture),
    `data:image/png;base64,${Buffer.from("old chat image").toString("base64")}`,
  );
  const files = unzipSync(fs.readFileSync(backup));
  assert.ok(files["catkit-backup.json"]);
  assert.ok(files[capture]);
  assert.ok(files[restored.models[0]!.revisions[0]!.blendPath!]);
  assert.equal(strFromU8(files[restored.models[0]!.revisions[0]!.voxPath!]!), "VOX source");
});

test("a backup carries the pack's HDRIs and restores scenes lit by them", async () => {
  const pack = createPack("HDRI backup");
  const source = archiveFile("dawn.hdr");
  fs.writeFileSync(source, tinyHdr());
  const { hdri } = importHdri(pack.id, source, { provenance: { license: "CC0" } });
  const scene = getPack(pack.id).scenes[0]!;
  setScene(pack.id, { ...scene, environment: { hdri: { path: hdri.path, rotation: 15 } } });
  const backup = archiveFile("hdri-backup.zip");
  await exportBackup(pack.id, backup);
  const files = unzipSync(fs.readFileSync(backup));
  assert.ok(files[hdri.path]);
  assert.ok(files[hdri.previewPath]);
  const restored = await restoreBackup(backup);
  assert.deepEqual(restored.scenes[0]?.environment?.hdri, { path: hdri.path, rotation: 15 });
  assert.equal(restored.hdris?.[0]?.provenance?.license, "CC0");
  assert.deepEqual(readAssetBytes(restored.id, hdri.path), fs.readFileSync(source));

  // A backup whose scene names an HDRI the archive lacks is refused.
  const manifest = JSON.parse(strFromU8(files["catkit-backup.json"]!));
  delete files[hdri.path];
  manifest.files = manifest.files.filter((item: { path: string }) => item.path !== hdri.path);
  files["catkit-backup.json"] = new TextEncoder().encode(JSON.stringify(manifest));
  const broken = archiveFile("hdri-broken.zip");
  fs.writeFileSync(broken, zipSync(files));
  await assert.rejects(restoreBackup(broken), /Files it refers to are missing/);
});

test("a backup carries the pack's films, and one that lacks a film's file is refused", async () => {
  const pack = createPack("Film backup");
  const scene = pack.scenes[0]!;
  const shot = { name: "Pass", sceneId: scene.id, shotId: "pass", seconds: 4 };
  const { path: film } = saveFilm(pack.id, Buffer.from("a film"), "webm", shot);
  assert.throws(() => saveFilm(pack.id, Buffer.from(""), "gif", { ...shot, sceneId: "gone" }));
  const backup = archiveFile("film-backup.zip");
  await exportBackup(pack.id, backup);
  const restored = await restoreBackup(backup);
  assert.equal(restored.films![0]!.path, film);
  assert.equal(fs.readFileSync(filmFile(restored.id, film), "utf8"), "a film");
  assert.throws(() => filmFile(restored.id, "films/other.webm"), /Film not found/);

  const files = unzipSync(fs.readFileSync(backup));
  const manifest = JSON.parse(strFromU8(files["catkit-backup.json"]!));
  delete files[film];
  manifest.files = manifest.files.filter((item: { path: string }) => item.path !== film);
  files["catkit-backup.json"] = new TextEncoder().encode(JSON.stringify(manifest));
  const broken = archiveFile("film-broken.zip");
  fs.writeFileSync(broken, zipSync(files));
  await assert.rejects(restoreBackup(broken), /Files it refers to are missing/);
});

test("restore rejects unsafe zip paths and nested asset traversal before writing a project", async () => {
  const pack = createPack("Unsafe restore");
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, fixture, "import", "First");
  const backup = archiveFile("safe.zip");
  await exportBackup(pack.id, backup);
  const baseline = fs.readdirSync(path.join(directory, "packs")).length;
  const files = unzipSync(fs.readFileSync(backup));
  files["../escape.txt"] = Buffer.from("escape");
  const unsafe = archiveFile("unsafe.zip");
  fs.writeFileSync(unsafe, zipSync(files));
  await assert.rejects(restoreBackup(unsafe), /Unsafe archive path/);
  assert.equal(fs.readdirSync(path.join(directory, "packs")).length, baseline);

  delete files["../escape.txt"];
  const manifest = JSON.parse(Buffer.from(files["catkit-backup.json"]!).toString()) as {
    files: Array<{ path: string; bytes: number; sha256: string }>;
  };
  const packed = JSON.parse(Buffer.from(files["pack.json"]!).toString()) as ReturnType<
    typeof getPack
  >;
  packed.models[0]!.revisions[0]!.path = "../outside.glb";
  files["pack.json"] = Buffer.from(JSON.stringify(packed));
  const record = manifest.files.find((item) => item.path === "pack.json")!;
  record.bytes = files["pack.json"]!.length;
  record.sha256 = crypto.createHash("sha256").update(files["pack.json"]!).digest("hex");
  files["catkit-backup.json"] = Buffer.from(JSON.stringify(manifest));
  const nested = archiveFile("nested-unsafe.zip");
  fs.writeFileSync(nested, zipSync(files));
  await assert.rejects(restoreBackup(nested), /unsafe names: ..\/outside.glb/);
  assert.equal(fs.readdirSync(path.join(directory, "packs")).length, baseline);

  packed.models[0]!.revisions[0]!.path = getPack(pack.id).models[0]!.revisions[0]!.path;
  packed.captures.push("captures/missing.png");
  files["pack.json"] = Buffer.from(JSON.stringify(packed));
  record.bytes = files["pack.json"]!.length;
  record.sha256 = crypto.createHash("sha256").update(files["pack.json"]!).digest("hex");
  files["catkit-backup.json"] = Buffer.from(JSON.stringify(manifest));
  const missing = archiveFile("missing-reference.zip");
  fs.writeFileSync(missing, zipSync(files));
  await assert.rejects(restoreBackup(missing), /Files it refers to are missing/);
  assert.equal(fs.readdirSync(path.join(directory, "packs")).length, baseline);
});

test("the sample pack on the site restores", async () => {
  const sample = new URL("../../site/public/stackable-cats.catkit.zip", import.meta.url);
  const restored = await restoreBackup(fileURLToPath(sample));
  assert.equal(getPack(restored.id).name, "Stackable cats");
  assert.equal(restored.models.length, 5);
});

test("a file that goes while a backup runs is left out, unless the pack needs it", async () => {
  const pack = createPack("Busy");
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, fixture, "import", "First");
  const folder = path.join(directory, "packs", pack.id);
  const backup = archiveFile("busy.zip");
  const temporary = path.join(folder, "zzz.tmp");
  fs.writeFileSync(temporary, "half written");
  await exportBackup(pack.id, backup, { onProgress: () => fs.rmSync(temporary, { force: true }) });
  assert.equal((await restoreBackup(backup)).models.length, 1);

  const glb = path.join(folder, getPack(pack.id).models[0]!.revisions[0]!.path);
  // A folder that is read first, so the model is still to come when it goes.
  fs.mkdirSync(path.join(folder, "aaa"));
  fs.writeFileSync(path.join(folder, "aaa", "first.txt"), "first");
  await assert.rejects(
    exportBackup(pack.id, archiveFile("gone.zip"), {
      onProgress: () => fs.rmSync(glb, { force: true }),
    }),
    /can't be backed up\. Files it refers to are missing.*\.glb/,
  );
  assert.ok(!fs.existsSync(archiveFile("gone.zip")));
});
