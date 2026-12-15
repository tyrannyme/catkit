import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { saveEndpoint } from "../../agent/lib/provider-settings.ts";
import { readUserProfile, saveUserProfile } from "../main/user-profile.ts";
import { changeSetting } from "./settings.ts";

// Two CatKits on one profile save at the same moment. Failures here name keys, never a file's text.

function profile(t: TestContext): string {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "catkit profile "));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true, maxRetries: 10 }));
  return userData;
}

const saved = (userData: string, name: string) =>
  JSON.parse(fs.readFileSync(path.join(userData, name), "utf8"));

/**
 * Runs `mine`, and while it is about to write `name`, `theirs` in another process. That one gets
 * time to finish first if nothing makes it wait. Both must succeed.
 */
async function together(
  t: TestContext,
  userData: string,
  name: string,
  mine: () => void,
  theirs: string,
) {
  const signs = { ready: path.join(userData, "ready"), done: path.join(userData, "done") };
  const module = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
  const script = `
    import fs from "node:fs";
    import { changeSetting } from ${module("./settings.ts")};
    import { saveEndpoint, saveProviderSettings } from ${module("../../agent/lib/provider-settings.ts")};
    import { saveUserProfile } from ${module("../main/user-profile.ts")};
    const [userData, ready, done] = process.argv.slice(1);
    fs.writeFileSync(ready, "");
    ${theirs};
    fs.writeFileSync(done, "");
  `;
  const until = (file: string, ms: number) => {
    const end = Date.now() + ms;
    const cell = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(file) && Date.now() < end) Atomics.wait(cell, 0, 0, 5);
  };
  let exited: Promise<number | null> | undefined;
  const write = fs.writeFileSync;
  const mock = t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof write>) => {
    const file = String(args[0]);
    if (!exited && path.basename(file).startsWith(name) && !file.includes(".lock")) {
      const child = spawn(
        process.execPath,
        ["--input-type=module", "-e", script, userData, signs.ready, signs.done],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
      exited = new Promise((resolve) => child.once("exit", resolve));
      until(signs.ready, 10_000);
      until(signs.done, 300);
    }
    return write(...args);
  });
  mine();
  mock.mock.restore();
  assert.equal(await exited, 0);
}

test("turning paid work off isn't undone by another setting saved at the same moment", async (t) => {
  const userData = profile(t);
  changeSetting(userData, "paid.dailyLimitUsd", 5);
  changeSetting(userData, "paid.mode", "allow");
  await together(
    t,
    userData,
    "settings.json",
    () => changeSetting(userData, "blender.workers", 2),
    `changeSetting(userData, "paid.mode", "off")`,
  );
  const settings = saved(userData, "settings.json");
  assert.equal(settings.paid.mode, "off");
  assert.equal(settings.paid.dailyLimitUsd, 5);
  assert.equal(settings.blender.workers, 2);
});

test("keys and model servers saved at the same moment are all kept", async (t) => {
  const userData = profile(t);
  saveEndpoint(userData, "first", "http://localhost:1/v1");
  await together(
    t,
    userData,
    "providers.json",
    () => saveEndpoint(userData, "mine", "http://localhost:2/v1"),
    `saveEndpoint(userData, "theirs", "http://localhost:3/v1"); saveProviderSettings(userData, { tripoKey: "not-a-real-key" })`,
  );
  const providers = saved(userData, "providers.json");
  assert.deepEqual(Object.keys(providers).sort(), ["endpoints", "tripoKey"]);
  assert.deepEqual(Object.keys(providers.endpoints).sort(), ["first", "mine", "theirs"]);
});

test("a profile is saved whole, after whoever saves it already", async (t) => {
  const userData = profile(t);
  await together(
    t,
    userData,
    "profile.json",
    () => saveUserProfile(userData, { name: "Ada" }),
    `saveUserProfile(userData, { name: "Bob", license: "CC0" })`,
  );
  // The other one started later, so its answer stands.
  assert.deepEqual(readUserProfile(userData), { name: "Bob", license: "CC0" });
  const write = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof write>) => {
    if (String(args[0]).includes(".lock")) return write(...args);
    write(args[0], String(args[1]).slice(0, 5));
    throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
  });
  assert.throws(() => saveUserProfile(userData, { name: "Ada" }), /ENOSPC/);
  assert.deepEqual(readUserProfile(userData), { name: "Bob", license: "CC0" });
});
