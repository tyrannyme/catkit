import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { unzipSync } from "fflate";
import { withChatMemory } from "../../agent/lib/chat-memory-store.ts";
import { tinyHdr } from "../../tests/hdri-fixture.ts";
import type { Pack } from "../shared/pack.ts";
import {
  addModel,
  chatMemoryDirectory,
  copyFromPack,
  createPack,
  exportBackup,
  getPack,
  importHdri,
  packFile,
  readAssetBytes,
  readPackModules,
  restoreBackup,
  savePackModule,
  updateModel,
} from "./store.ts";

// The files a pack trusts by their names, and the names it takes.

let directory: string;
let previous: string | undefined;

beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-files-"));
  process.env.CATKIT_DATA_DIR = path.join(directory, "library");
});

afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

const code = "def plank():\n    return 1\n";
/** What a full disk or a killed process leaves of a file written in its place. */
const cut = (pack: Pack, relative: string) => fs.truncateSync(packFile(pack.id, relative), 5);
const filesOf = (pack: Pack) =>
  fs
    .readdirSync(packFile(pack.id, "."), { recursive: true, encoding: "utf8" })
    .filter((name) => fs.statSync(packFile(pack.id, name)).isFile());

test("a module saved again after the disk was full holds all of its code", (t) => {
  const pack = createPack("Market");
  const { writeFileSync } = fs;
  const disk = t.mock.method(
    fs,
    "writeFileSync",
    (file: string, bytes: Buffer, options: object) => {
      if (!file.includes("modules")) return writeFileSync(file, bytes, options);
      writeFileSync(file, bytes.subarray(0, 5), options);
      throw Object.assign(new Error("The disk is full."), { code: "ENOSPC" });
    },
  );
  assert.throws(() => savePackModule(pack.id, "wood", code), { code: "ENOSPC" });
  disk.mock.restore();
  assert.deepEqual(filesOf(pack), ["pack.json"]);
  savePackModule(pack.id, "wood", code);
  assert.equal(readPackModules(pack.id).wood!.code, code);
});

test("a module, HDRI or picture that isn't what its name says is written again", async () => {
  const pack = createPack("Market");
  const module = savePackModule(pack.id, "wood", code);
  cut(pack, module.path);
  savePackModule(pack.id, "wood", code);
  assert.equal(readAssetBytes(pack.id, module.path).toString(), code);
  assert.throws(() => savePackModule(pack.id, "wood", code), /unchanged/);

  const source = path.join(directory, "meadow.hdr");
  fs.writeFileSync(source, tinyHdr());
  const { hdri } = importHdri(pack.id, source);
  const preview = readAssetBytes(pack.id, hdri.previewPath);
  cut(pack, hdri.path);
  fs.rmSync(packFile(pack.id, hdri.previewPath));
  assert.deepEqual(importHdri(pack.id, source).hdri, hdri);
  assert.deepEqual(readAssetBytes(pack.id, hdri.path), fs.readFileSync(source));
  assert.deepEqual(readAssetBytes(pack.id, hdri.previewPath), preview);
  assert.equal(getPack(pack.id).hdris!.length, 1);

  const memory = chatMemoryDirectory(pack.id, getPack(pack.id).threads![0]!.id);
  const picture = Buffer.from("a picture of a crate");
  const keep = () =>
    withChatMemory(memory, (store) =>
      store.archiveValue(`data:image/png;base64,${picture.toString("base64")}`),
    );
  const [image] = (await keep()).images;
  const kept = path.join(memory, "images", image!.file);
  fs.truncateSync(kept, 5);
  await keep();
  assert.deepEqual(fs.readFileSync(kept), picture);
});

test("a damaged module isn't copied to another pack, and one there is repaired", () => {
  const source = createPack("Source");
  const target = createPack("Target");
  const { path: file } = savePackModule(source.id, "wood", code);
  cut(source, file);
  assert.throws(() => copyFromPack(target.id, source.id, { modules: ["wood"] }), {
    code: "damaged",
    next: /Save module wood again in Source/,
  });
  assert.deepEqual(filesOf(target), ["pack.json"]);
  savePackModule(source.id, "wood", code);
  // Left by an earlier version of the target's own module.
  fs.mkdirSync(path.dirname(packFile(target.id, file)), { recursive: true });
  fs.writeFileSync(packFile(target.id, file), "half");
  copyFromPack(target.id, source.id, { modules: ["wood"] });
  assert.equal(readPackModules(target.id).wood!.code, code);
});

test("what a killed writer left isn't in a backup, and goes with the next save", async () => {
  const pack = createPack("Market");
  const store = new URL("./store.ts", import.meta.url).href;
  // Killed between writing pack.json beside its place and moving it there.
  const run = (then: string) =>
    spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      `import fs from "node:fs"; import { addModel } from ${JSON.stringify(store)};
       ${then}
       addModel(${JSON.stringify(pack.id)}, "Crate");`,
    ]);
  const killed = run(`fs.renameSync = () => process.kill(process.pid, "SIGKILL");`);
  // Windows has no signals: there it ends with exit code 1, and without a word.
  assert.equal(killed.signal ?? killed.status, process.platform === "win32" ? 1 : "SIGKILL");
  assert.equal(killed.stderr.toString(), "");
  assert.equal(filesOf(pack).length, 2);
  const zip = path.join(directory, "market.zip");
  await exportBackup(pack.id, zip);
  assert.deepEqual(Object.keys(unzipSync(fs.readFileSync(zip))).sort(), [
    "catkit-backup.json",
    "pack.json",
  ]);
  assert.equal(run("").status, 0);
  assert.deepEqual(filesOf(pack), ["pack.json"]);
  assert.equal(getPack(pack.id).models.length, 1);
});

test("a name no backup could hold is refused from the start, with one that works", async () => {
  const pack = createPack("Market");
  const model = addModel(pack.id, "Crate");
  for (const name of ["aux", "con", "nul", "com1", "lpt9", "constructor", "prototype"])
    assert.throws(
      () => savePackModule(pack.id, name, code),
      new RegExp(`can't be called ${name}: .*such as ${name}_parts`),
    );
  const move = (folder: string) => updateModel(pack.id, model.id, { folder });
  for (const [folder, instead] of [
    ["Props/aux", "aux 2"],
    ["CON", "CON 2"],
    ["Props/constructor", "constructor 2"],
    ["providers.json", "providersjson 2"],
    [".env", "env 2"],
  ] as const) {
    assert.throws(() => move(folder), new RegExp(`can't be called .*such as "${instead}"`));
    move(instead);
  }
  assert.deepEqual(filesOf(pack), ["pack.json"]);

  // Every name that is taken survives a backup.
  savePackModule(pack.id, "aux_parts", code);
  const zip = path.join(directory, "market.zip");
  await exportBackup(pack.id, zip);
  const restored = await restoreBackup(zip);
  assert.equal(readPackModules(restored.id).aux_parts!.code, code);
});
