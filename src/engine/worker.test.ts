import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { addModel, addRevision, createPack, getPack, packFile } from "../main/store.ts";
import { sweepTemporary } from "../main/temporary.ts";
import { inWorker, stopWorkers } from "./worker.ts";

const fixture = fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));
let directory: string;
let previous: string | undefined;

beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-worker-"));
  process.env.CATKIT_DATA_DIR = path.join(directory, "library");
});

afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

function packOf(files: number): string {
  const pack = createPack("Big");
  addRevision(pack.id, addModel(pack.id, "Lantern").id, fixture, "import", "First");
  fs.mkdirSync(packFile(pack.id, "extra"));
  for (let index = 0; index < files; index++)
    fs.writeFileSync(packFile(pack.id, `extra/${index}.txt`), `${index}`);
  return pack.id;
}

test("a backup and its restore leave this thread free, and say how far they are", async () => {
  const id = packOf(3000);
  const zip = path.join(directory, "big.zip");
  let turns = 0;
  const timer = setInterval(() => (turns += 1), 5);
  for (const work of ["backup", "restore"] as const) {
    const heard: [number, number][] = [];
    const onProgress = (done: number, total: number) => void heard.push([done, total]);
    turns = 0;
    if (work === "backup") {
      const { bytes } = await inWorker("backup", [id, zip, true], { onProgress });
      assert.equal(bytes, fs.statSync(zip).size);
    } else {
      const { packId, name } = await inWorker("restore", [zip], { onProgress });
      assert.equal(name, "Big");
      assert.equal(getPack(packId).models.length, 1);
    }
    assert.ok(turns > 5, `${work}: only ${turns} turns`);
    const [done, total] = heard.at(-1)!;
    assert.equal(done, total);
    assert.ok(total > 3000);
  }
  clearInterval(timer);
});

test("stopping a backup or a restore, or leaving CatKit, leaves no half of one", async () => {
  const id = packOf(3000);
  const zip = path.join(directory, "big.zip");
  await inWorker("backup", [id, zip, true]);
  const library = fs.readdirSync(process.env.CATKIT_DATA_DIR!, { recursive: true }).length;
  for (const leave of [false, true]) {
    for (const start of [
      (run: object) => inWorker("backup", [id, path.join(directory, "other.zip"), true], run),
      (run: object) => inWorker("restore", [zip], run),
    ]) {
      const stop = new AbortController();
      let left: Promise<void> | undefined;
      const onProgress = () => {
        if (leave) left ??= stopWorkers();
        else stop.abort();
      };
      await assert.rejects(start({ signal: stop.signal, onProgress }), { code: "cancelled" });
      await left;
      assert.deepEqual(fs.readdirSync(directory).sort(), ["big.zip", "library"]);
      assert.equal(
        fs.readdirSync(process.env.CATKIT_DATA_DIR!, { recursive: true }).length,
        library,
      );
    }
  }
});

test("what went wrong in a worker comes back as it was said", async () => {
  fs.writeFileSync(path.join(directory, "text.zip"), "hello");
  await assert.rejects(inWorker("restore", [path.join(directory, "text.zip")]), /not a ZIP/);
});

test("a restore stops when a newer CatKit marks the library, before it or during it", async () => {
  const zip = path.join(directory, "big.zip");
  await inWorker("backup", [packOf(3000), zip, true]);
  const library = process.env.CATKIT_DATA_DIR!;
  const marker = path.join(library, "library.json");
  const contents = () => fs.readdirSync(library, { recursive: true }).sort();
  const before = contents();
  // The worker reads it at any moment, so it must never find half of it.
  const written = path.join(directory, "newer-library.json");
  const mark = () => {
    fs.writeFileSync(written, '{ "format": 2 }');
    fs.renameSync(written, marker);
  };
  for (const when of ["during", "before"]) {
    if (when === "before") mark();
    await assert.rejects(inWorker("restore", [zip], { onProgress: mark }), {
      code: "missing",
      message: /newer CatKit/,
      next: /Update CatKit/,
    });
    assert.deepEqual(contents(), before, when);
  }
});

test("clearing up leaves a running restore's files alone, from any process", async () => {
  const zip = path.join(directory, "big.zip");
  await inWorker("backup", [packOf(3000), zip, true]);
  const packs = path.join(process.env.CATKIT_DATA_DIR!, "packs");
  const staged = () => fs.readdirSync(packs).filter((name) => name.startsWith("catkit-restore-"));
  const module = new URL("../main/temporary.ts", import.meta.url).href;
  const script = `import(${JSON.stringify(module)}).then((it) => it.sweepTemporary(${JSON.stringify(packs)}))`;
  let swept = false;
  const { packId } = await inWorker("restore", [zip], {
    onProgress: () => {
      if (swept) return;
      swept = true;
      assert.equal(staged().length, 1);
      sweepTemporary(packs);
      assert.equal(spawnSync(process.execPath, ["-e", script]).status, 0);
    },
  });
  assert.ok(swept);
  assert.equal(fs.readdirSync(packFile(packId, "extra")).length, 3000);
  assert.deepEqual(staged(), []);
});
