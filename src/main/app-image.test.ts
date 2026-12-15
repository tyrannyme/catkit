import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { leaveAppImageEnvironment, replaceAppImage, runningAppImage } from "./app-image.ts";

function temporaryFolder(context: TestContext): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit app image "));
  context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test("only the AppImage CatKit runs from counts as its own", (context) => {
  const mount = temporaryFolder(context);
  const executable = path.join(mount, "catkit");
  fs.writeFileSync(executable, "");
  const env = { APPDIR: mount, APPIMAGE: "/apps/CatKit.AppImage" };
  assert.equal(runningAppImage(env, executable), "/apps/CatKit.AppImage");
  // Started from a terminal that is itself an AppImage.
  assert.equal(runningAppImage(env, process.execPath), undefined);
  assert.equal(runningAppImage({}, executable), undefined);
});

test("programs CatKit starts don't get the AppImage's libraries", () => {
  const env = {
    APPDIR: "/tmp/.mount_CatKit",
    PATH: "/tmp/.mount_CatKit:/tmp/.mount_CatKit/usr/sbin:/usr/bin",
    LD_LIBRARY_PATH: "/tmp/.mount_CatKit/usr/lib",
    XDG_DATA_DIRS: "/tmp/.mount_CatKit/usr/share/::/usr/share/",
  };
  leaveAppImageEnvironment(env);
  assert.deepEqual(env, {
    APPDIR: "/tmp/.mount_CatKit",
    PATH: "/usr/bin",
    XDG_DATA_DIRS: "/usr/share/",
  });
});

test("an update takes the AppImage's place whole, or leaves it alone", (context) => {
  const folder = temporaryFolder(context);
  const appImage = path.join(folder, "CatKit.AppImage");
  const update = path.join(folder, "downloaded");
  fs.writeFileSync(appImage, "old");
  assert.throws(() => replaceAppImage(appImage, update));
  assert.equal(fs.readFileSync(appImage, "utf8"), "old");

  fs.writeFileSync(update, "new");
  replaceAppImage(appImage, update);
  assert.deepEqual(fs.readdirSync(folder), ["CatKit.AppImage"]);
  assert.equal(fs.readFileSync(appImage, "utf8"), "new");
  if (process.platform !== "win32") assert.ok(fs.statSync(appImage).mode & 0o100);
});

test(
  "the AppImage opens again after CatKit exits",
  { skip: process.platform === "linux" ? false : "Linux only" },
  async (context) => {
    const folder = temporaryFolder(context);
    const appImage = path.join(folder, "CatKit.AppImage");
    const opened = path.join(folder, "opened");
    fs.writeFileSync(
      appImage,
      `#!/bin/sh\necho "$1" > "${opened}.part" && mv "${opened}.part" "${opened}"\n`,
      {
        mode: 0o755,
      },
    );
    const module = JSON.stringify(new URL("./app-image.ts", import.meta.url).href);
    const source = `import fs from "node:fs";
      const { reopenAfterExit } = await import(${module});
      reopenAfterExit(${JSON.stringify(appImage)}, ["two words"]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      console.log(fs.existsSync(${JSON.stringify(opened)}));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
      encoding: "utf8",
    });
    assert.equal(child.stdout.trim(), "false", child.stderr);
    for (let waited = 0; !fs.existsSync(opened) && waited < 10_000; waited += 50)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(fs.readFileSync(opened, "utf8"), "two words\n");
  },
);
