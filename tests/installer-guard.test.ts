import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const script = path.join(import.meta.dirname, "../.github/scripts/test-installer.ps1");
const pwsh = (...args: string[]) => ["-NoProfile", "-NonInteractive", ...args];
const skip =
  spawnSync("pwsh", pwsh("-Command", "exit 0")).status === 0
    ? false
    : "PowerShell is not installed";

test(
  "the installer's test refuses to start where someone uses CatKit, and leaves it alone",
  { skip },
  (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "catkit installer "));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const setup = path.join(root, "CatKit-Setup.exe");
    fs.writeFileSync(setup, "not an installer");
    const run = (name: string, files: string[]) => {
      const folder = path.join(root, name);
      const [APPDATA, LOCALAPPDATA] = ["Roaming", "Local"].map((item) => path.join(folder, item));
      for (const made of [APPDATA!, LOCALAPPDATA!]) fs.mkdirSync(made, { recursive: true });
      for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
        fs.writeFileSync(path.join(folder, file), "{}");
      }
      const { status, stderr, stdout } = spawnSync("pwsh", pwsh("-File", script, setup), {
        env: { ...process.env, APPDATA, LOCALAPPDATA, NO_COLOR: "1" },
        encoding: "utf8",
      });
      assert.equal(status, 1);
      for (const file of files)
        assert.equal(fs.readFileSync(path.join(folder, file), "utf8"), "{}");
      // PowerShell breaks a long error into lines with a bar before each.
      return `${stdout}${stderr}`.replace(/\s*\n\s*\|?\s*/g, " ");
    };
    // What the standalone command, or an app uninstalled since, leaves.
    const pack = "Roaming/CatKit/packs-data/packs/Existing/pack.json";
    assert.match(run("packs", [pack]), /CatKit is or was used here.*Nothing was changed/);
    const app = "Local/Programs/catkit/catkit.exe";
    assert.match(run("app", [app]), /CatKit is or was used here.*Nothing was changed/);
    // Elsewhere it goes on to the installer, which this isn't.
    assert.match(run("clean", []), /no administrator rights|already installed/);
  },
);
