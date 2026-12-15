import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { chat, studioUses } from "../../tests/chat-engine.ts";
import { testEngine } from "../../tests/fake-worker.ts";
import { addModel, createPack, getPack } from "../main/store.ts";

// A disk that fills up while jobs run. Their records are lost, but not their work nor the engine.

/** Fails every write under this folder, as a full disk does; returns what ends it. */
function fullDisk(t: TestContext, folder: string) {
  const full = (file: unknown) => {
    if (String(file).startsWith(folder))
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  };
  const write = fs.writeFileSync;
  const later = fs.promises.writeFile;
  const mocks = [
    t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof write>) => {
      full(args[0]);
      return write(...args);
    }),
    t.mock.method(fs.promises, "writeFile", async (...args: Parameters<typeof later>) => {
      full(args[0]);
      return later(...args);
    }),
  ];
  return () => mocks.forEach(({ mock }) => mock.restore());
}

function market(t: TestContext) {
  const made = testEngine(t);
  const packId = createPack("Market").id;
  const [barrel, crate] = ["Barrel", "Crate"].map((name) => addModel(packId, name).id);
  const build = (modelId: string, code = "box()") => ({ packId, modelId, code, note: "First" });
  const { blenders, library } = made;
  let restore = () => {};
  const jobs = path.join(library, "jobs");
  /** The disk is full from the moment a Blender works on it. */
  blenders.before = () => {
    restore();
    restore = fullDisk(t, jobs);
  };
  t.mock.method(console, "error", () => undefined);
  return { ...made, packId, barrel: barrel!, crate: crate!, build, jobs, space: () => restore() };
}

const onDisk = (folder: string, id: string) =>
  JSON.parse(fs.readFileSync(path.join(folder, `${id}.json`), "utf8")) as { state: string };

test("a job whose record can't be saved still answers, and says so", async (t) => {
  const { call, barrel, build, engine, jobs, packId, space } = market(t);
  const reply = await call("blender_create_model", build(barrel));
  assert.ok(reply.ok && "result" in reply, JSON.stringify(reply));
  assert.match(reply.result.warning!, /couldn't be saved/);
  const { revisions } = getPack(packId).models.find(({ id }) => id === barrel)!;
  assert.equal(revisions.length, 1);
  assert.equal(engine.jobs.active, 0);
  const { jobId } = reply;
  assert.equal(onDisk(jobs, jobId!).state, "running");
  // Asked again it says the same, whatever the file says.
  assert.equal(engine.jobs.read(jobId!).state, "done");
  const again = await call("get_job", { jobId });
  assert.ok(again.ok && "result" in again);
  // With room again, the engine leaves the record as it should be.
  space();
  await engine.close();
  assert.equal(onDisk(jobs, jobId!).state, "done");
});

test("a job nobody waits for ends the same way, and so does a failed one", async (t) => {
  const { engine, barrel, crate, build, running } = market(t);
  const ids: string[] = [];
  for (const input of [build(barrel), build(crate, "raise")]) {
    const asked = { input, owner: "ada", cwd: "/", waitSeconds: 0 };
    ids.push(running(await engine.call("blender_create_model", asked)).jobId);
  }
  while (engine.jobs.active) await new Promise((resolve) => setTimeout(resolve, 5));
  const states = ids.map((id) => engine.jobs.read(id).state);
  assert.deepEqual(states, ["done", "failed"]);
  const reply = await engine.call("get_job", { input: { jobId: ids[1] }, owner: "ada", cwd: "/" });
  assert.ok(!reply.ok);
  assert.match(reply.error.message, /wood/);
  assert.match(String(reply.error.details?.warning), /couldn't be saved/);
});

test("an engine closes although its jobs' records can't be saved", async (t) => {
  const { engine, barrel, crate, build, blenders, running } = market(t);
  const full = blenders.before!;
  const began = Promise.withResolvers<void>();
  blenders.before = (job) => {
    void full(job);
    began.resolve();
  };
  const ids = [];
  for (const input of [build(barrel, "hang"), build(crate)]) {
    const asked = { input, owner: "ada", cwd: "/", waitSeconds: 0 };
    ids.push(running(await engine.call("blender_create_model", asked)).jobId);
  }
  await began.promise;
  await engine.close();
  assert.equal(engine.jobs.active, 0);
  assert.deepEqual(
    ids.map((id) => engine.jobs.read(id).state),
    ["interrupted", "interrupted"],
  );
  assert.notEqual(engine.blender.state, "running");
});

test("a chat gets its tool's result although there is no room for the file it comes in", async (t) => {
  const { engine, barrel, build, packId } = market(t);
  studioUses(({ name }, request) => engine.call(name, request));
  const input = { ...build(barrel), userPrompt: "Build me a barrel" };
  const built = await chat({ packId }).use("blender_create_model", input);
  assert.ok(built.previewBase64.length > 100);
  assert.match(built.warning, /couldn't be saved/);
});

test("work that can't be put on record at all isn't started", async (t) => {
  const { barrel, build, blenders, fails, engine, jobs, ok } = market(t);
  await ok("list_jobs");
  const space = fullDisk(t, jobs);
  assert.match((await fails("blender_create_model", build(barrel))).message, /ENOSPC/);
  assert.equal(blenders.started, 0);
  assert.equal(engine.jobs.active, 0);
  space();
});

test("a request tried again keeps its new outcome, not the failure that found no room", async (t) => {
  const { engine, fails, ok, jobs, library, packId } = market(t);
  const to = path.join(library, "Market.zip");
  fs.writeFileSync(to, "in the way");
  // Only the job's end finds the disk full.
  const write = fs.writeFileSync;
  const full = t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof write>) => {
    if (String(args[0]).startsWith(jobs) && String(args[1]).includes('"failed"'))
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    return write(...args);
  });
  const request = { packId, to, requestId: "copy" };
  assert.equal((await fails("backup_pack", request)).code, "conflict");
  full.mock.restore();
  fs.rmSync(to);
  await ok("backup_pack", request);
  const { id } = engine.jobs.list().find(({ requestId }) => requestId === "copy")!;
  assert.equal(engine.jobs.read(id).state, "done");
  await engine.close();
  assert.equal(onDisk(jobs, id).state, "done");
});
