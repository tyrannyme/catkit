import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import packContext from "../agent/tools/pack_context.ts";
import { readUserProfile, saveUserProfile } from "../src/main/user-profile.ts";
import { createPack } from "../src/main/store.ts";
import { cleanUserProfile } from "../src/shared/user-profile.ts";

test("profile fields are trimmed, emptied fields dropped and websites checked", () => {
  assert.deepEqual(cleanUserProfile({ name: "  Robin ", license: "", about: "   " }), {
    name: "Robin",
  });
  assert.throws(() => cleanUserProfile({ website: "example.com" }), /https:\/\//);
  assert.throws(() => cleanUserProfile({ name: "x".repeat(121) }), /under 120/);
});

test("the agent reads the saved profile through pack_context", async (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-profile-"));
  process.env.CATKIT_DATA_DIR = path.join(userData, "packs-data");
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(userData, { recursive: true, force: true });
  });
  const pack = createPack("Market");
  const read = async () => {
    const result = await packContext.execute({ packId: pack.id }, {} as never);
    if (Symbol.asyncIterator in result) throw new Error("Unexpected streamed context");
    if (!("scenes" in result)) throw new Error("Expected the index");
    return result;
  };

  assert.deepEqual(readUserProfile(), {});
  assert.equal((await read()).userProfile, undefined);

  const profile = { name: "Robin", website: "https://example.com", license: "CC-BY 4.0" };
  assert.deepEqual(saveUserProfile(userData, { ...profile, about: "" }), profile);
  assert.deepEqual(readUserProfile(userData), profile);
  assert.deepEqual((await read()).userProfile, profile);
});
