import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { writeStorePack } from "./store-pack.ts";
import { isStaged, stagedName, sweepStaged, writeWhole } from "./whole-file.ts";
import { digestOf, writeZip } from "./zip.ts";

function folder(t: TestContext): string {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-whole-"));
  t.after(() => fs.rmSync(made, { recursive: true, force: true }));
  return made;
}

const failing = (code: string) => () => {
  throw Object.assign(new Error(code), { code });
};

for (const links of [true, false])
  test(`a file is only replaced when asked, ${links ? "with" : "without"} hard links`, (t) => {
    if (!links) t.mock.method(fs, "linkSync", failing("EPERM"));
    const at = folder(t);
    const file = path.join(at, "new", "pack.zip");
    writeWhole(file, "first", { overwrite: false });
    assert.throws(() => writeWhole(file, "second", { overwrite: false }), {
      code: "conflict",
      message: `${file} already exists.`,
      next: /overwrite: true/,
    });
    assert.equal(fs.readFileSync(file, "utf8"), "first");
    writeWhole(file, "third");
    assert.equal(fs.readFileSync(file, "utf8"), "third");
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["pack.zip"]);
  });

for (const links of [true, false])
  test(`a ZIP leaves a file that appeared while it was made, ${links ? "with" : "without"} hard links`, async (t) => {
    if (!links) t.mock.method(fs, "linkSync", failing("EPERM"));
    const file = path.join(folder(t), "pack.zip");
    const write = (overwrite: boolean) =>
      writeZip(
        file,
        async (zip) => {
          await zip.add("a.txt", Buffer.from("hello"));
          fs.writeFileSync(file, "yours");
        },
        { overwrite },
      );
    await assert.rejects(write(false), { code: "conflict" });
    assert.equal(fs.readFileSync(file, "utf8"), "yours");
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["pack.zip"]);
    await write(true);
    assert.equal(fs.readFileSync(file).toString("latin1", 0, 2), "PK");
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["pack.zip"]);
  });

test("a release leaves a file that appeared while it was made", async (t) => {
  const file = path.join(folder(t), "release.zip");
  const bytes = Buffer.from("hello");
  const open = () => {
    fs.writeFileSync(file, "yours");
    return bytes;
  };
  const files = { "a.txt": { ...digestOf(bytes), open } };
  await assert.rejects(writeStorePack(files, [], file), { code: "conflict" });
  assert.equal(fs.readFileSync(file, "utf8"), "yours");
  await writeStorePack(files, [], file, { overwrite: true });
  assert.equal(fs.readFileSync(file).toString("latin1", 0, 2), "PK");
});

test("a write that fails leaves no half of a file", (t) => {
  const at = folder(t);
  const file = path.join(at, "wood.py");
  const { writeFileSync } = fs;
  t.mock.method(fs, "writeFileSync", (target: string) => {
    writeFileSync(target, "ha");
    failing("ENOSPC")();
  });
  assert.throws(() => writeWhole(file, "half"), { code: "ENOSPC" });
  assert.deepEqual(fs.readdirSync(at), []);
});

test("only the staged files of ended processes on this machine are cleared", (t) => {
  const at = folder(t);
  const deep = path.join(at, "modules", "wood");
  fs.mkdirSync(deep, { recursive: true });
  const module = new URL("./whole-file.ts", import.meta.url).href;
  const { stdout } = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `import { stagedName } from ${JSON.stringify(module)}; process.stdout.write(stagedName("a.py"));`,
  ]);
  const ended = stdout.toString();
  assert.ok(isStaged(ended), ended);
  const elsewhere = ended.replace(/-[0-9a-f]{8}-/, "-00000000-");
  const mine = path.basename(stagedName("a.py"));
  const kept = ["a.py", "notes.tmp", "a.1.tmp", elsewhere, mine];
  for (const name of [...kept, ended]) fs.writeFileSync(path.join(deep, name), "");
  sweepStaged(at);
  assert.deepEqual(fs.readdirSync(deep).sort(), kept.sort());
});
