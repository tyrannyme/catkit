import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import zlib from "node:zlib";
import { unzipSync } from "fflate";
import { digestOf, openZip, writeZip } from "./zip.ts";

const limits = { files: 1_000_000, directoryBytes: 256 * 1024 * 1024 };

function folder(t: TestContext): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-zip-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("files of every kind come back as they were, and another reader can open them", async (t) => {
  const directory = folder(t);
  // Larger than a file that is read whole, so it goes through in pieces.
  const large = Buffer.alloc(20 * 1024 * 1024, "scene ");
  crypto.randomFillSync(large, 0, 1024 * 1024);
  fs.writeFileSync(path.join(directory, "large.blend"), large);
  fs.writeFileSync(path.join(directory, "large.png"), large);
  const files: Record<string, Uint8Array | string> = {
    "text.txt": Buffer.from("hello ".repeat(1000)),
    "空/é.txt": Buffer.from("named in another script"),
    empty: new Uint8Array(),
    "large.blend": path.join(directory, "large.blend"),
    "large.png": path.join(directory, "large.png"),
    "in-memory.blend": large,
  };
  const archive = path.join(directory, "a.zip");
  await writeZip(archive, async (zip) => {
    for (const [name, contents] of Object.entries(files))
      assert.deepEqual(await zip.add(name, contents), digestOf(contents));
  });
  const elsewhere = unzipSync(fs.readFileSync(archive));
  const zip = openZip(archive, limits);
  t.after(() => zip.close());
  assert.deepEqual(
    zip.entries.map(({ name }) => name),
    Object.keys(files),
  );
  for (const entry of zip.entries) {
    const contents = files[entry.name]!;
    const target = path.join(directory, "out");
    assert.deepEqual(await zip.extract(entry, target), digestOf(contents));
    assert.deepEqual(digestOf(target), digestOf(contents));
    assert.deepEqual(digestOf(elsewhere[entry.name]!), digestOf(contents));
    fs.rmSync(target);
  }
  // A picture is compressed already, so it is stored as it is.
  assert.deepEqual(
    zip.entries.filter(({ deflated }) => !deflated).map(({ name }) => name),
    ["empty", "large.png"],
  );
});

test("more files than a plain ZIP can count go through", async (t) => {
  const archive = path.join(folder(t), "many.zip");
  const count = 66_000;
  await writeZip(archive, async (zip) => {
    for (let index = 0; index < count; index++) await zip.add(`${index}`, Buffer.from(`${index}`));
  });
  const zip = openZip(archive, limits);
  t.after(() => zip.close());
  assert.equal(zip.entries.length, count);
  assert.equal(zip.read(zip.entries.at(-1)!, 100).toString(), `${count - 1}`);
  assert.throws(() => openZip(archive, { ...limits, files: 1000 }), /too many files: 66000/);
});

test("a ZIP over 4 GB is read by its 64-bit sizes", (t) => {
  // A file with a hole in it, so nothing this size is written.
  const archive = path.join(folder(t), "far.zip");
  const start = 5 * 2 ** 30;
  const name = Buffer.from("far.txt");
  const contents = Buffer.from("over there");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46 + name.length + 12);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(crc(contents), 16);
  central.writeUInt32LE(contents.length, 20);
  central.writeUInt32LE(contents.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt16LE(12, 30);
  central.writeUInt32LE(0xffffffff, 42);
  name.copy(central, 46);
  central.writeUInt16LE(1, 46 + name.length);
  central.writeUInt16LE(8, 48 + name.length);
  central.writeBigUInt64LE(BigInt(start), 50 + name.length);
  const directory = start + 30 + name.length + contents.length;
  const end = Buffer.alloc(56 + 20 + 22);
  end.writeUInt32LE(0x06064b50, 0);
  end.writeBigUInt64LE(44n, 4);
  end.writeBigUInt64LE(1n, 24);
  end.writeBigUInt64LE(1n, 32);
  end.writeBigUInt64LE(BigInt(central.length), 40);
  end.writeBigUInt64LE(BigInt(directory), 48);
  end.writeUInt32LE(0x07064b50, 56);
  end.writeBigUInt64LE(BigInt(directory + central.length), 64);
  end.writeUInt32LE(1, 72);
  end.writeUInt32LE(0x06054b50, 76);
  end.writeUInt16LE(1, 86);
  end.writeUInt32LE(central.length, 88);
  end.writeUInt32LE(0xffffffff, 92);
  const file = fs.openSync(archive, "w");
  const whole = Buffer.concat([local, name, contents, central, end]);
  fs.writeSync(file, whole, 0, whole.length, start);
  fs.closeSync(file);
  const zip = openZip(archive, limits);
  t.after(() => zip.close());
  assert.equal(zip.entries[0]!.offset, start);
  assert.equal(zip.read(zip.entries[0]!, 100).toString(), "over there");
});

const crc = (bytes: Uint8Array) => zlib.crc32(bytes);

test("a run that fails or is stopped leaves neither a ZIP nor a half of one", async (t) => {
  const directory = folder(t);
  const archive = path.join(directory, "a.zip");
  fs.writeFileSync(archive, "the last good one");
  const stop = new AbortController();
  await assert.rejects(
    writeZip(
      archive,
      async (zip) => {
        await zip.add("one", Buffer.alloc(1000));
        stop.abort(new Error("stopped"));
        await zip.add("two", Buffer.alloc(1000));
      },
      { signal: stop.signal },
    ),
    /stopped/,
  );
  await assert.rejects(
    writeZip(archive, async (zip) => void (await zip.add("gone", path.join(directory, "gone")))),
    /ENOENT/,
  );
  assert.deepEqual(fs.readdirSync(directory), ["a.zip"]);
  assert.equal(fs.readFileSync(archive, "utf8"), "the last good one");
});

test("a reproducible ZIP has the same bytes whichever zlib this Node has", async (t) => {
  const directory = folder(t);
  const large = path.join(directory, "large.blend");
  fs.writeFileSync(large, Buffer.alloc(17 * 1024 * 1024, "scene ".repeat(99)));
  const archive = path.join(directory, "a.zip");
  await writeZip(
    archive,
    async (zip) => {
      await zip.add("small.txt", Buffer.from("hello ".repeat(1000)));
      await zip.add("large.blend", large);
    },
    { date: new Date("2026-01-01T00:00:00Z"), reproducible: true },
  );
  assert.deepEqual(digestOf(archive), {
    bytes: 26451,
    sha256: "5b3db4dc0d59fadb69e6879a8f8fa946140dfbd564c5e015861019bce58c710b",
  });
  const files = unzipSync(fs.readFileSync(archive));
  assert.deepEqual(digestOf(files["large.blend"]!), digestOf(large));
});
