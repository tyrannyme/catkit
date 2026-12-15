import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { testEngine } from "../../tests/fake-worker.ts";
import { openEngine } from "../engine/daemon.ts";
import { temporaryFolder } from "./temporary.ts";

test("the next engine removes what a killed process left, and nothing else", async (t) => {
  const module = new URL("./temporary.ts", import.meta.url).href;
  const killed = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import fs from "node:fs";
       import { temporaryFolder } from ${JSON.stringify(module)};
       const folder = temporaryFolder("blender");
       fs.writeFileSync(folder + "/scene.blend", "x");
       fs.writeSync(1, folder);
       process.kill(process.pid, "SIGKILL");`,
    ],
    { encoding: "utf8" },
  );
  const left = killed.stdout;
  assert.ok(fs.existsSync(path.join(left, "scene.blend")), killed.stderr);
  const mine = temporaryFolder("blender");
  // The same process ID in another container is another process.
  const elsewhere = left.replace(/-(\d+)-(\w{6})$/, "-9-$2");
  const unknown = left.replace(/catkit-blender-.*/, "catkit-blender-mine");
  for (const folder of [elsewhere, unknown]) fs.mkdirSync(folder);
  t.after(() => [mine, elsewhere, unknown].forEach((folder) => fs.rmdirSync(folder)));

  const { userData } = testEngine(t);
  const opened = openEngine({
    library: path.join(userData, "another"),
    userData,
    root: process.cwd(),
    version: "0.0.0",
    built: 0,
  });
  await opened!.close();
  assert.equal(fs.existsSync(left), false);
  for (const folder of [mine, elsewhere, unknown]) assert.ok(fs.existsSync(folder), folder);
});
