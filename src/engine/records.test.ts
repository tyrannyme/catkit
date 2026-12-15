import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { saveProviderSettings } from "../../agent/lib/provider-settings.ts";
import { testEngine } from "../../tests/fake-worker.ts";
import { CatkitError } from "../shared/errors.ts";
import { readDiscovery } from "./library.ts";

// What CatKit keeps beside the packs: settings, spending and jobs.
const damage = ["", "{", '{"approvals": [], "spent": {"2030-01-01": "lots"}}'];

test("damaged settings are named and kept, and a setting a newer CatKit added survives", async (t) => {
  const { ok, fails, userData } = testEngine(t);
  const file = path.join(userData, "settings.json");
  for (const text of ["", "{", '{"paid":{"mode":"sometimes"}}']) {
    fs.writeFileSync(file, text);
    for (const error of [
      await fails("settings"),
      await fails("change_setting", { name: "blender.workers", value: 2 }),
    ]) {
      assert.equal(error.code, "damaged");
      assert.match(error.message, /settings\.json can't be read/);
      assert.match(error.next!, /Correct that file/);
    }
    assert.equal(fs.readFileSync(file, "utf8"), text);
  }
  const newer = { sounds: { on: true }, blender: { workers: 1, cooling: "quiet" } };
  fs.writeFileSync(file, JSON.stringify(newer));
  await ok("change_setting", { name: "blender.workers", value: 2 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
    ...newer,
    blender: { workers: 2, cooling: "quiet" },
  });
});

test("nothing paid runs while the spending record is damaged, and it isn't started afresh", async (t) => {
  const { ok, fails, userData } = testEngine(t);
  await ok("create_pack", { name: "Market" });
  await ok("change_setting", { name: "paid.dailyLimitUsd", value: 100 });
  await ok("change_setting", { name: "paid.mode", value: "allow" });
  const previous = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    throw new Error("no network");
  };
  t.after(() => (globalThis.fetch = previous));
  const file = path.join(userData, "paid.json");
  for (const text of damage) {
    fs.writeFileSync(file, text);
    const image = { packId: "Market", name: "Lantern", prompt: "A lantern" };
    const error = await fails("generate_reference_image", image);
    assert.equal(error.code, "damaged");
    assert.match(error.message, /paid\.json can't be read/);
    assert.match(error.next!, /No paid work runs until/);
    assert.equal((await fails("approve", { id: "pay-1" })).code, "damaged");
    assert.equal(fs.readFileSync(file, "utf8"), text);
  }
  assert.equal(requests, 0);
});

test("saving a key never replaces a file that can't be read, which may hold the others", (t) => {
  const { userData } = testEngine(t);
  const file = path.join(userData, "providers.json");
  const text = '{"openrouterKey":"not-a-real-key",';
  fs.writeFileSync(file, text);
  assert.throws(
    () => saveProviderSettings(userData, { tripoKey: "another" }),
    (error) => {
      assert.ok(error instanceof CatkitError);
      assert.equal(error.code, "damaged");
      // The error reaches logs and chats, so it must not quote the file.
      assert.doesNotMatch(String(error), /not-a-real-key/);
      return true;
    },
  );
  assert.equal(fs.readFileSync(file, "utf8"), text);
});

test("a damaged record of a finished job doesn't run its request again", async (t) => {
  const { engine, open, ok, library } = testEngine(t);
  const given = { name: "Market", requestId: "mine-1" };
  await ok("create_pack", given);
  const jobs = path.join(library, "jobs");
  const [name] = fs.readdirSync(jobs);
  const file = path.join(jobs, name!);
  for (const text of ["", "{", "null", '{"id":"another"}']) {
    fs.writeFileSync(file, text);
    // Both the engine that ran it and the next one, which knows only the file.
    const next = open();
    for (const { call } of [engine, next]) {
      const reply = await call("create_pack", { input: given, owner: "ada", cwd: "/" });
      assert.ok(!reply.ok);
      assert.equal(reply.error.code, "damaged");
      assert.match(reply.error.message, /What became of this job is unknown.*can't be read/);
      assert.match(reply.error.next!, /See first what is in the pack/);
      const listed = await call("list_packs", { input: {}, owner: "ada", cwd: "/" });
      assert.ok(listed.ok && "result" in listed);
      assert.equal((listed.result.data as { packs: unknown[] }).packs.length, 1);
    }
    await next.close();
    assert.equal(fs.readFileSync(file, "utf8"), text);
  }
});

test("a job cut short whose work can't be told from the pack doesn't claim that it did nothing", async (t) => {
  const { open, ok, library } = testEngine(t);
  const given = { name: "Market", requestId: "mine-1" };
  await ok("create_pack", given);
  const jobs = path.join(library, "jobs");
  const file = path.join(jobs, fs.readdirSync(jobs)[0]!);
  // As kill -9 leaves it when the pack is made and the record isn't finished.
  const { finishedAt: _at, result: _result, ...record } = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...record, state: "running" }));
  const next = open();
  t.after(() => next.close());
  const reply = await next.call("create_pack", { input: given, owner: "ada", cwd: "/" });
  assert.ok(!reply.ok);
  assert.equal(reply.error.code, "interrupted");
  assert.match(reply.error.next!, /it may be done/);
});

test("an engine that runs while a newer CatKit takes the library over stops answering for it", async (t) => {
  const { ok, fails, library } = testEngine(t);
  await ok("create_pack", { name: "Market" });
  fs.writeFileSync(path.join(library, "library.json"), '{"format":2}');
  for (const [name, input] of [
    ["list_packs", {}],
    ["create_pack", { name: "Harbour" }],
  ] as const) {
    const error = await fails(name, input);
    assert.equal(error.code, "missing");
    assert.match(error.message, /newer CatKit/);
    assert.match(error.next!, /Update CatKit/);
  }
});

test("a pack that can't be read is named by list_packs and wherever it is asked for", async (t) => {
  const { ok, fails, library } = testEngine(t);
  await ok("create_pack", { name: "Harbour" });
  const { packId } = await ok("create_pack", { name: "Market" });
  fs.writeFileSync(path.join(library, "packs", packId, "pack.json"), "{");
  const listed = await ok("list_packs", { query: "market" });
  assert.deepEqual(listed.packs, []);
  assert.equal(listed.unreadable.length, 1);
  assert.equal(listed.unreadable[0].packId, packId);
  assert.match(listed.unreadable[0].error, /pack\.json can't be read: it isn't valid JSON/);
  assert.match(listed.unreadable[0].next, /restore a backup/);
  const byId = await fails("pack_context", { packId });
  assert.equal(byId.code, "damaged");
  assert.match(byId.message, /pack\.json can't be read/);
  const byName = await fails("pack_context", { packId: "Market" });
  assert.equal(byName.code, "not_found");
  assert.match(byName.message, /1 pack in this library can't be read, and may be it/);
  assert.match(byName.next!, /list_packs says/);

  // However many there are, the answer stays short.
  for (let index = 0; index < 300; index += 1) {
    const folder = path.join(library, "packs", crypto.randomUUID());
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "pack.json"), "{");
  }
  const many = await ok("list_packs");
  assert.equal(many.unreadable.length, 10);
  assert.equal(many.moreUnreadable, 291);
  assert.ok(JSON.stringify(many).length < 6_000);
});

test("a file Windows is replacing or deleting is asked for again, not called unreadable", (t) => {
  const { library } = testEngine(t);
  const file = path.join(library, "engine.json");
  const read = fs.readFileSync;
  let refusals = 3;
  t.mock.method(fs, "readFileSync", (...args: Parameters<typeof read>) => {
    if (args[0] === file && refusals-- > 0)
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    return read(...args);
  });
  // Deleted by the time it can be opened.
  assert.equal(readDiscovery(library), undefined);
  assert.equal(refusals, -1);
  fs.writeFileSync(file, '{"pid": 7}');
  refusals = 3;
  assert.equal(readDiscovery(library)?.pid, 7);
});
