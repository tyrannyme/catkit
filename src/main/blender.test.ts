import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  closeInheritedFds,
  blenderAvailable,
  installedWindowsBlender,
  openBlender,
} from "./blender.ts";

test("finds Windows Blender installer paths with spaces and orders versions numerically", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catkit Program Files "));
  try {
    for (const version of ["Blender 4.9", "Blender 4.10", "Blender 5.0"]) {
      const directory = path.join(root, "Blender Foundation", version);
      fs.mkdirSync(directory, { recursive: true });
      if (version !== "Blender 5.0")
        fs.writeFileSync(path.join(directory, "blender.exe"), "fixture");
    }
    assert.equal(
      installedWindowsBlender([root]),
      path.join(root, "Blender Foundation", "Blender 4.10", "blender.exe"),
    );
    assert.equal(installedWindowsBlender([path.join(root, "missing")]), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// /proc lists a process's descriptors.
const linux = process.platform === "linux" ? false : "Linux only";

/** A stand-in Blender that writes its arguments and open descriptors to `out`. */
function fakeBlender(root: string): {
  executable: string;
  read(): { args: string[]; fds: number[]; wayland?: string | null };
} {
  const executable = path.join(root, "blender");
  const out = path.join(root, "launched.json");
  fs.writeFileSync(
    executable,
    `#!/usr/bin/env python3
import json, os, sys
fds = sorted(int(fd) for fd in os.listdir("/proc/self/fd"))
json.dump({"args": sys.argv[1:], "fds": fds, "wayland": os.environ.get("WAYLAND_DISPLAY")},
          open(${JSON.stringify(out)}, "w"))
`,
    { mode: 0o755 },
  );
  return { executable, read: () => JSON.parse(fs.readFileSync(out, "utf8")) };
}

test("the launcher closes descriptors Blender would inherit", { skip: linux }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-launch-"));
  try {
    const fake = fakeBlender(root);
    // Plain Node marks inherited descriptors close-on-exec; Electron's DevTools socket
    // isn't. A shell's fd 7 stands in for it, with fd 3 as the launcher's status pipe.
    const run = async (...command: string[]) => {
      const child = spawn(
        "/bin/sh",
        ["-c", 'exec 7<"$0"; exec "$@"', fake.executable, ...command],
        {
          stdio: ["ignore", "inherit", "inherit", "pipe"],
        },
      );
      const [code] = await once(child, "exit");
      assert.equal(code, 0);
      return fake.read();
    };
    assert.ok((await run(fake.executable)).fds.includes(7), "the shell's fd 7 reaches a child");
    const launched = await run("python3", "-c", closeInheritedFds, fake.executable, "--background");
    assert.deepEqual(launched.args, ["--background"]);
    assert.ok(
      launched.fds.every((fd) => fd <= 2 || fd === launched.fds.at(-1)),
      `Blender inherited ${launched.fds.join(", ")}`,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Open Blender stops the MCP add-on's server", { skip: linux }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-open-"));
  const previous = process.env.CATKIT_BLENDER;
  try {
    const fake = fakeBlender(root);
    process.env.CATKIT_BLENDER = fake.executable;
    await openBlender();
    for (let tries = 0; tries < 100; tries += 1) {
      if (fs.existsSync(path.join(root, "launched.json"))) break;
      await delay(50);
    }
    await delay(50);
    const { args } = fake.read();
    assert.equal(args[0], "--python-expr");
    assert.match(args[1]!, /blendermcp_server.*s\.stop\(\)/);
  } finally {
    if (previous === undefined) delete process.env.CATKIT_BLENDER;
    else process.env.CATKIT_BLENDER = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a missing Blender is named, through the launcher too", async () => {
  const previous = process.env.CATKIT_BLENDER;
  process.env.CATKIT_BLENDER = fileURLToPath(new URL("./missing-blender", import.meta.url));
  try {
    assert.equal(blenderAvailable(), false);
    await assert.rejects(openBlender(), /Blender was not found/);
  } finally {
    if (previous === undefined) delete process.env.CATKIT_BLENDER;
    else process.env.CATKIT_BLENDER = previous;
  }
});
