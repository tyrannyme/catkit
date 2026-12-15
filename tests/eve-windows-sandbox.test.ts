import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const eve = (file: string) =>
  import(new URL(`../node_modules/eve/dist/src/execution/sandbox/${file}`, import.meta.url).href);
const { createJustBashSandboxProvider } = await eve("bindings/just-bash.js");
const { createSandboxPrepareContext } = await eve("prewarm.js");

test(
  "Eve prepares and reuses a Windows sandbox template while a seed file is briefly locked",
  { skip: process.platform === "win32" ? false : "Windows only", timeout: 20_000 },
  async () => {
    const storagePath = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-just-bash-"));
    const templates = path.join(storagePath, "just-bash", "templates");
    let reader: ReturnType<typeof spawn> | undefined;
    const provider = createJustBashSandboxProvider({ autoInstall: false });
    // Preparation runs inside the temporary template; a reader holds the seed file
    // open while the template is renamed into place, as antivirus scanners do.
    let preparations = 0;
    const context = createSandboxPrepareContext({
      appRoot: process.cwd(),
      files: { list: async () => [], read: async () => null },
      log: () => {},
      provider: {
        providerName: "just-bash",
        prepare: async () => {
          preparations++;
          const temporary = fs.readdirSync(templates).find((name) => name.endsWith(".tmp"));
          assert.ok(temporary);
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
            Start-Sleep -Milliseconds 2000
            $stream.Dispose()
          `,
            ],
            {
              env: {
                ...process.env,
                CATKIT_TEST_FILE: path.join(templates, temporary, "fs", "workspace", "probe.txt"),
              },
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          await once(reader.stdout!, "data");
        },
      },
      resources: {
        key: "catkit-windows-test",
        workspace: [{ relativePath: "probe.txt", content: "preserve this seed" }],
      },
      sourceRevision: crypto.randomUUID(),
      storagePath,
    });
    const session = {
      kind: "session",
      resolveProjectPath: (file: string) => path.resolve(file),
      session: { id: `catkit-windows-session-${crypto.randomUUID()}` },
      storagePath,
    };
    try {
      const prepared = await provider.prepare(context);
      const seed = path.join(templates, prepared.templateKey, "fs", "workspace", "probe.txt");
      assert.equal(fs.readFileSync(seed, "utf8"), "preserve this seed");
      // A second preparation reuses the template instead of rebuilding it.
      assert.deepEqual(await provider.prepare(context), prepared);
      assert.equal(preparations, 1);
      const { connection, state } = await provider.start(session, undefined, prepared);
      const read = await connection.readFile({ path: "/workspace/probe.txt" });
      assert.equal(await new Response(read).text(), "preserve this seed");
      await connection.stop();
      await provider.onSessionEnd(session, state);
      assert.equal(fs.existsSync(state.rootPath), false);
    } finally {
      reader?.kill();
      fs.rmSync(storagePath, { recursive: true, force: true });
    }
  },
);
