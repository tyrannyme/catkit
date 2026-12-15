import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { unzipSync } from "fflate";
import { writeZip } from "./zip.ts";

const timezones = ["UTC", "Europe/Berlin", "Asia/Kathmandu", "America/New_York"];
const timestamps = [
  "1980-01-01T00:00:00Z",
  "2026-03-08T02:30:31Z", // nonexistent local time in New York's spring DST gap
  "2026-11-01T01:30:31Z", // ambiguous local time at the fall DST transition
  "2099-12-31T23:59:59Z",
];

function dosTimestamp(date: Date): number {
  return (
    (((date.getUTCFullYear() - 1980) << 25) |
      ((date.getUTCMonth() + 1) << 21) |
      (date.getUTCDate() << 16) |
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      (date.getUTCSeconds() >> 1)) >>>
    0
  );
}

function assertHeaders(bytes: Buffer, expected: number): void {
  const footer = bytes.length - 22;
  let central = bytes.readUInt32LE(footer + 16);
  const entries = bytes.readUInt16LE(footer + 10);
  assert.equal(entries, 2);
  for (let index = 0; index < entries; index++) {
    assert.equal(bytes.readUInt32LE(central), 0x02014b50);
    const local = bytes.readUInt32LE(central + 42);
    assert.equal(bytes.readUInt32LE(local), 0x04034b50);
    assert.equal(bytes.readUInt32LE(local + 10), expected);
    assert.equal(bytes.readUInt32LE(central + 12), expected);
    central +=
      46 +
      bytes.readUInt16LE(central + 28) +
      bytes.readUInt16LE(central + 30) +
      bytes.readUInt16LE(central + 32);
  }
}

test("store ZIP bytes and UTC headers are identical across timezone and DST boundaries", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-zip-timestamps-"));
  try {
    for (const timestamp of [...timestamps, null]) {
      const outputs = timezones.map((timezone, index) => {
        const destination = path.join(directory, `${index}.zip`);
        const source = `
          import { writeStorePack } from ${JSON.stringify(new URL("./store-pack.ts", import.meta.url).href)};
          const timestamp = ${JSON.stringify(timestamp)};
          import { digestOf } from ${JSON.stringify(new URL("./zip.ts", import.meta.url).href)};
          const file = (text) => {
            const bytes = new TextEncoder().encode(text);
            return { ...digestOf(bytes), open: () => bytes };
          };
          await writeStorePack(
            {"hello.txt": file("identical payload"), "模型/empty.bin": file("")},
            timestamp ? [{revisionCreatedAt: timestamp}] : [],
            ${JSON.stringify(destination)},
            { overwrite: true },
          );
        `;
        const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
          env: { ...process.env, TZ: timezone },
          encoding: "utf8",
          timeout: 30_000,
        });
        assert.equal(result.status, 0, `${timezone}: ${result.error ?? result.stderr}`);
        const bytes = fs.readFileSync(destination);
        assertHeaders(bytes, dosTimestamp(new Date(timestamp ?? "1980-01-01T00:00:00Z")));
        const unpacked = unzipSync(bytes);
        assert.equal(new TextDecoder().decode(unpacked["hello.txt"]), "identical payload");
        assert.equal(unpacked["模型/empty.bin"]!.length, 0);
        return bytes;
      });
      for (const bytes of outputs.slice(1)) assert.deepEqual(bytes, outputs[0]);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("invalid and out-of-range ZIP timestamps fail before creating an output", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-zip-invalid-date-"));
  try {
    const destination = path.join(directory, "archive.zip");
    for (const timestamp of ["invalid", "1979-12-31T23:59:59Z", "2100-01-01T00:00:00Z"])
      await assert.rejects(
        writeZip(destination, async () => undefined, { date: new Date(timestamp) }),
        /valid date between 1980 and 2099 UTC/,
      );
    assert.deepEqual(fs.readdirSync(directory), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
