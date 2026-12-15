import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const guardModule = new URL("./output-pipe.ts", import.meta.url).href;

test("console keeps working while output is connected", async () => {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { guardClosedOutputPipes } from ${JSON.stringify(guardModule)};
    guardClosedOutputPipes();
    console.log('healthy stdout');
    console.error('healthy stderr');
  `,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout!.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr!.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  assert.equal(code, 0);
  assert.equal(stdout, "healthy stdout\n");
  assert.equal(stderr, "healthy stderr\n");
});

test("closing the launching pipe does not crash the GUI process", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pipe-"));
  const marker = path.join(dir, "survived");
  try {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import fs from 'node:fs';
      import { guardClosedOutputPipes } from ${JSON.stringify(guardModule)};
      guardClosedOutputPipes();
      process.stdin.once('data', () => {
        console.log('x'.repeat(1024 * 1024));
        console.error('x'.repeat(1024 * 1024));
        setTimeout(() => {
          console.log('still alive');
          fs.writeFileSync(process.argv[1], 'survived');
        }, 50);
      });
    `,
        marker,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    child.stdout!.destroy();
    child.stderr!.destroy();
    child.stdin!.end("go");
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    assert.equal(code, 0);
    assert.equal(fs.readFileSync(marker, "utf8"), "survived");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("unrelated console errors still surface", async () => {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { guardClosedOutputPipes } from ${JSON.stringify(guardModule)};
    console.log = () => { throw Object.assign(new Error('bad output'), { code: 'ENOSPC' }); };
    guardClosedOutputPipes();
    try { console.log('test'); process.exitCode = 1; }
    catch (error) { if (error.code !== 'ENOSPC') process.exitCode = 2; }
  `,
    ],
    { stdio: "ignore" },
  );
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  assert.equal(code, 0);
});
