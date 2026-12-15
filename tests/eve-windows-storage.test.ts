import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";

const { createWorld } = await import(
  new URL("../node_modules/eve/dist/src/compiled/@workflow/world-local/index.js", import.meta.url)
    .href
);

test(
  "Eve preserves run state while Windows briefly denies file replacement",
  {
    skip: process.platform === "win32" ? false : "Windows only",
    timeout: 15_000,
  },
  async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-eve-lock-"));
    const world = createWorld({ dataDir: directory });
    await world.start();
    let reader: ReturnType<typeof spawn> | undefined;
    try {
      const created = await world.events.create(null, {
        eventType: "run_created",
        specVersion: 7,
        eventData: {
          deploymentId: "dpl_windows_test",
          workflowName: "workflow//windowsTest",
          input: new Uint8Array(),
        },
      });
      const runId = created.run.runId;
      reader = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `
      $stream = [System.IO.File]::Open($env:CATKIT_TEST_FILE, [System.IO.FileMode]::Open,
        [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
      Write-Output 'locked'
      Start-Sleep -Milliseconds 1100
      $stream.Dispose()
    `,
        ],
        {
          env: { ...process.env, CATKIT_TEST_FILE: path.join(directory, "runs", `${runId}.json`) },
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      await once(reader.stdout!, "data");
      const closed = once(reader, "close");
      const started = await world.events.create(runId, {
        eventType: "run_started",
        specVersion: 7,
      });
      assert.equal(started.run.status, "running");
      assert.ok(started.run.startedAt);
      assert.equal((await world.runs.get(runId)).status, "running");
      await closed;
    } finally {
      reader?.kill();
      await world.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);
