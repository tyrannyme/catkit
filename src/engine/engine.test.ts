import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { callers, testEngine } from "../../tests/fake-worker.ts";
import { encodePng } from "../../agent/lib/image-limits.ts";
import { addReference, ensureSamplePack, getPack, updateModel } from "../main/store.ts";
import { reservePack } from "../main/pack-deletion.ts";

const build = (model: string, code = "box()", more: object = {}) => ({
  packId: "Market",
  modelId: model,
  note: "First",
  code,
  ...more,
});

async function market(t: Parameters<typeof testEngine>[0], names = ["Barrel", "Crate"]) {
  const engine = testEngine(t);
  const { packId } = await engine.ok("create_pack", { name: "Market" });
  const { planned } = await engine.ok("plan_models", {
    packId,
    models: names.map((name) => ({ name, brief: `A ${name}` })),
  });
  const ids = Object.fromEntries(
    (planned as { name: string; id: string }[]).map(({ name, id }) => [name, id]),
  );
  return { ...engine, packId: packId as string, ids };
}

test("a build saves a version, its picture as a file, and the job that made it", async (t) => {
  const { call, packId, ids } = await market(t);
  const reply = await call("blender_create_model", build("barrel"));
  assert.ok(reply.ok && "result" in reply, JSON.stringify(reply));
  const { data, images } = reply.result;
  assert.equal((data as { modelId: string }).modelId, ids.Barrel);
  assert.equal(images?.length, 1);
  assert.ok(path.isAbsolute(images![0]!.path) && fs.existsSync(images![0]!.path));
  const [revision] = getPack(packId).models.find(({ id }) => id === ids.Barrel)!.revisions;
  assert.equal(revision!.jobId, reply.jobId);
});

test("a rebuild can make the first version and then replace its script", async (t) => {
  const { ok, fails } = await market(t);
  const rebuild = build("Barrel", "box()", { rebuild: true, preview: false });
  const refine = "blender_refine_model";
  await fails(refine, build("Barrel"));
  await fails(refine, { ...rebuild, edits: [] });
  await fails(refine, { ...rebuild, expectedSelectedRevisionId: crypto.randomUUID() });
  const first = await ok(refine, rebuild);
  assert.equal(first.revisionCount, 1);
  assert.equal(first.parentRevisionId, undefined);
  const second = await ok(refine, { ...rebuild, code: "larger()" });
  assert.equal(second.revisionCount, 2);
  assert.equal(second.parentRevisionId, first.revisionId);
  assert.equal(second.scriptBase, "empty");
});

test("pack deletion requires its exact name and saves a restorable backup first", async (t) => {
  const { ok, fails, packId, library } = await market(t);
  const remove = { packId, confirm: "Market" };
  const { revisionId } = await ok("blender_create_model", build("Crate"));
  assert.equal((await fails("delete_pack", { packId })).code, "bad_input");
  assert.equal((await fails("delete_pack", { ...remove, confirm: "market" })).code, "bad_input");
  assert.equal(getPack(packId).name, "Market");
  const { file } = await ok("delete_pack", remove);
  assert.equal(fs.existsSync(path.join(library, "packs", packId)), false);
  ensureSamplePack("no fixtures");
  assert.equal((await ok("list_packs")).packs.length, 0);
  const restored = await ok("restore_pack", { file });
  const pack = getPack(restored.packId);
  assert.equal(pack.name, "Market");
  assert.equal(pack.models.find((model) => model.name === "Crate")?.selectedRevisionId, revisionId);
});

test("claims, studio releases, jobs and failed backups leave the pack in place", async (t) => {
  const { ok, fails, call, running, packId, library, blenders } = await market(t);
  const remove = () => fails("delete_pack", { packId, confirm: "Market" });
  await ok("claim", { packId, models: ["Crate"], note: "Fixing the lid" });
  assert.match((await remove()).message, /ada.*Fixing the lid/);
  await ok("release_claims", { packId });
  const end = reservePack(library, packId);
  try {
    assert.match((await remove()).message, /studio release/);
  } finally {
    end();
  }
  const gate = Promise.withResolvers<void>();
  blenders.before = () => gate.promise;
  const { jobId } = running(
    await call("blender_create_model", build("Crate", "box()", { waitSeconds: 0 })),
  );
  try {
    assert.ok((await remove()).message.includes(jobId));
  } finally {
    gate.resolve();
  }
  await ok("get_job", { jobId });
  fs.writeFileSync(path.join(library, "deleted-packs"), "occupied");
  await remove();
  assert.equal(getPack(packId).name, "Market");
});

test("a backup makes the folder it goes in, and a restore says which file isn't there", async (t) => {
  const { ok, fails, packId } = await market(t);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const { file } = await ok("backup_pack", { packId, to: path.join(folder, "old", "market.zip") });
  assert.equal((await ok("restore_pack", { file })).name, "Market");
  const missing = path.join(folder, "nope.zip");
  const error = await fails("restore_pack", { file: missing });
  assert.equal(error.code, "not_found");
  assert.equal(error.message, `There is no file ${missing}.`);
});

test("of two backups to one file at the same time, one is kept and the other says so", async (t) => {
  const { call, ok, packId } = await market(t);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const input = { packId, to: path.join(folder, "market.zip") };
  const replies = await Promise.all([call("backup_pack", input), call("backup_pack", input)]);
  const problems = replies.flatMap((reply) => (reply.ok ? [] : [reply.error.code]));
  assert.deepEqual(problems, ["conflict"], JSON.stringify(replies));
  await ok("backup_pack", { ...input, overwrite: true });
  assert.deepEqual(fs.readdirSync(folder), ["market.zip"]);
});

test("a script that fails saves nothing, says why, and keeps its Blender", async (t) => {
  const { fails, ok, blenders, packId, ids } = await market(t);
  const error = await fails("blender_create_model", build("Barrel", "raise"));
  assert.equal(error.code, "failed");
  assert.match(error.message, /name 'wood' is not defined/);
  assert.equal(getPack(packId).models.find(({ id }) => id === ids.Barrel)!.revisions.length, 0);
  await ok("blender_create_model", build("Barrel"));
  assert.equal(blenders.started, 1);
});

test("a Blender that crashes or hangs is replaced, and the next job works", async (t) => {
  const { fails, ok, blenders } = await market(t);
  const crash = await fails("blender_create_model", build("Barrel", "crash"));
  assert.equal(crash.code, "blender_crashed");
  assert.match(crash.message, /Segmentation fault/);
  const slow = await fails(
    "blender_create_model",
    build("Barrel", "hang", { timeoutSeconds: 0.2 }),
  );
  assert.equal(slow.code, "blender_timeout");
  assert.match(slow.next!, /timeoutSeconds/);
  await ok("blender_create_model", build("Barrel"));
  assert.equal(blenders.started, 3);
});

test("names resolve everywhere an ID goes, and say what is near when they don't", async (t) => {
  const { ok, fails, packId, ids } = await market(t, ["Barrel", "Crate"]);
  await ok("plan_models", {
    packId: "market",
    models: [{ name: "Barrel", brief: "", folder: "Kitchen" }],
  });
  const twice = await fails("pack_context", { packId, modelId: "Barrel" });
  assert.equal(twice.code, "ambiguous");
  assert.equal((twice.details!.candidates as unknown[]).length, 2);
  const inFolder = await ok("pack_context", { packId, modelId: "kitchen/barrel" });
  assert.notEqual(JSON.stringify(inFolder).includes(ids.Barrel!), true);
  const missing = await fails("pack_context", { packId, modelId: "Crat" });
  assert.equal(missing.code, "not_found");
  assert.match(missing.message, /Nearest: Crate/);
  assert.equal((await fails("pack_context", { packId: "Markt" })).code, "not_found");
});

test("a name that only exports alike is not found, in any script", async (t) => {
  const { ok, fails } = testEngine(t);
  const long = "x".repeat(80);
  const names = ["箱1", "Ящик", "Café table", "Market stall", `${long}a`];
  await ok("create_pack", { name: "森" });
  const { planned } = await ok("plan_models", {
    packId: "森",
    models: names.map((name) => ({ name, brief: name })),
  });
  // Where the name can't be the file's, the plan says so before anything is built.
  assert.deepEqual(
    planned.map(({ exportsAs }: { exportsAs?: string }) => exportsAs),
    ["1.glb", "model.glb", "cafe-table.glb", undefined, undefined],
  );
  for (const wanted of ["樽1", "樽", "Cafe table", "market-stall", `${long}b`]) {
    const missing = await fails("edit_model", { packId: "森", modelId: wanted, brief: "wrong" });
    assert.equal(missing.code, "not_found", wanted);
    assert.ok((missing.details!.candidates as unknown[]).length);
  }
  assert.equal((await fails("pack_context", { packId: "雨" })).code, "not_found");
  for (const [index, name] of names.entries()) {
    // Accents typed as marks of their own are the same name.
    const given = { packId: "森", modelId: name.normalize("NFD").toUpperCase() };
    const { model } = await ok("pack_context", given);
    assert.deepEqual([model.id, model.brief], [planned[index].id, name]);
  }
});

test("a misspelt field or operation is refused by name", async (t) => {
  const { ok, fails } = await market(t);
  const field = await fails("update_pack", { packId: "Market", styl: "Chunky" });
  assert.equal(field.code, "bad_input");
  assert.match(field.message, /has no styl\. It takes packId, name, style/);
  assert.match((await fails("create_pak", {})).message, /Nearest: create_pack/);
  // Deep inside too, where it would otherwise vanish without a word.
  const planned = { name: "Vat", brief: "", acceptance: { size: { x: 1 } } };
  const deep = await fails("plan_models", { packId: "Market", models: [planned] });
  assert.match(deep.message, /no models\[0\]\.acceptance\.size\.x\. It takes width, depth, height/);
  const sized = { ...planned, acceptance: { size: { width: 1 }, maxMaterials: 2 } };
  await ok("plan_models", { packId: "Market", models: [sized] });
  const { model } = await ok("pack_context", { packId: "Market", modelId: "Vat" });
  assert.equal(model.acceptance.size.width, 1);
});

test("two agents who change one model: the second is told, and loses nothing", async (t) => {
  const { ok, call, blenders, packId, ids } = await market(t);
  await ok("blender_create_model", build("Barrel", "box()"));
  // Both read the same version, then both send an edit before either has run.
  const gate = Promise.withResolvers<void>();
  blenders.before = () => gate.promise;
  const edit = (to: string, owner: string) =>
    call(
      "blender_refine_model",
      {
        packId,
        modelId: "Barrel",
        note: to,
        edits: [{ oldText: "box()", newText: `box(${to})` }],
      },
      owner,
    );
  const both = [edit("1", "ada"), edit("2", "bo")];
  gate.resolve();
  const [first, second] = await Promise.all(both);
  assert.ok(first!.ok);
  assert.ok(!second!.ok && second!.error.code === "conflict", JSON.stringify(second));
  const model = getPack(packId).models.find(({ id }) => id === ids.Barrel)!;
  assert.equal(model.revisions.length, 2);
});

test("a claim keeps others off a model until its owner lets go", async (t) => {
  const { ok, fails } = await market(t);
  await ok("claim", { packId: "Market", models: ["Barrel"], note: "Reworking the hoops" }, "ada");
  const refused = await fails("blender_create_model", build("Barrel"), "bo");
  assert.equal(refused.code, "claimed");
  assert.match(refused.message, /ada is working on this model: Reworking the hoops/);
  await ok("blender_create_model", build("Crate"), "bo");
  await ok("blender_create_model", build("Barrel"), "ada");
  await ok("release_claims", {}, "ada");
  await ok(
    "blender_refine_model",
    { packId: "Market", modelId: "Barrel", note: "Again", code: "more()" },
    "bo",
  );
  assert.equal((await fails("claim", { packId: "Market" }, "shell")).code, "bad_input");
});

test("a long job gives its ID, and get_job what the call would have", async (t) => {
  const { call, running, blenders, ok } = await market(t);
  const gate = Promise.withResolvers<void>();
  blenders.before = () => gate.promise;
  const first = running(
    await call("blender_create_model", build("Barrel", "a()", { waitSeconds: 0 })),
  );
  const second = running(
    await call("blender_create_model", build("Crate", "b()", { waitSeconds: 0 })),
  );
  const waiting = running(await call("get_job", { jobId: second.jobId, waitSeconds: 0 }));
  assert.equal(waiting.state, "queued");
  assert.equal(waiting.ahead, 1);
  assert.equal(
    running(await call("get_job", { jobId: first.jobId, waitSeconds: 0 })).state,
    "running",
  );
  gate.resolve();
  const done = await call("get_job", { jobId: second.jobId });
  assert.ok(done.ok && "result" in done && done.result.images?.length === 1);
  const { jobs } = await ok("list_jobs", { packId: "Market", state: "done" });
  assert.deepEqual(
    (jobs as { operation: string }[]).map(({ operation }) => operation),
    ["blender_create_model", "blender_create_model"],
  );
});

test("a cancelled job stops, frees its Blender and its place in line", async (t) => {
  const { call, running, fails, ok, packId, ids, blenders } = await market(t);
  const job = running(
    await call("blender_create_model", build("Barrel", "hang", { waitSeconds: 0 })),
  );
  const queued = running(
    await call("blender_create_model", build("Crate", "box()", { waitSeconds: 0 })),
  );
  assert.equal((await ok("cancel_job", { jobId: queued.jobId })).state, "cancelled");
  assert.equal((await ok("cancel_job", { jobId: job.jobId })).state, "cancelled");
  assert.equal((await fails("get_job", { jobId: job.jobId })).code, "cancelled");
  assert.equal(getPack(packId).models.find(({ id }) => id === ids.Barrel)!.revisions.length, 0);
  await ok("blender_create_model", build("Barrel"));
  assert.ok(blenders.jobs.every(({ code }) => !code.includes("Crate")));
});

test("the same requestId is done once, and answered twice", async (t) => {
  const { ok, fails, packId, ids } = await market(t);
  const request = build("Barrel", "box()", { requestId: "mine-1" });
  const first = await ok("blender_create_model", request);
  assert.deepEqual(await ok("blender_create_model", request), first);
  assert.equal(getPack(packId).models.find(({ id }) => id === ids.Barrel)!.revisions.length, 1);
  assert.equal(
    (await fails("blender_create_model", { ...request, note: "Other" })).code,
    "conflict",
  );
  await ok("create_pack", { name: "Harbour", requestId: "mine-2" });
  await ok("create_pack", { name: "Harbour", requestId: "mine-2" });
  assert.equal((await ok("list_packs")).packs.length, 2);
});

test("a requestId gets its first answer whoever asks again, and the answer says so", async (t) => {
  const { call, ok, fails, open, packId } = await market(t);
  const gate = { packId, title: "Gate", text: "Open it", requestId: "once" };
  const first = await call("save_pack_note", gate, "client-1");
  assert.ok(first.ok && !("repeat" in first));
  // The same name after --as, another one without it, and the fields in another order.
  const { requestId, text, title, ...rest } = gate;
  for (const [input, owner] of [
    [gate, "client-1"],
    [gate, "client-2"],
    [{ requestId, text, title, ...rest }, "client-3"],
  ] as const)
    assert.deepEqual(await call("save_pack_note", input, owner), { ...first, repeat: true });
  // Also after the engine that did it.
  const next = open();
  t.after(() => next.close());
  const later = await next.call("save_pack_note", { input: gate, owner: "client-4", cwd: "/" });
  assert.deepEqual(later, { ...first, repeat: true });
  assert.equal(getPack(packId).notes!.length, 1);

  // Other input is a mistake of whoever used the name, and simply another request from others.
  const other = { ...gate, text: "Shut it" };
  assert.equal((await fails("save_pack_note", other, "client-1")).code, "conflict");
  assert.ok(!("repeat" in (await call("save_pack_note", other, "client-2"))));
  assert.equal(getPack(packId).notes!.length, 2);
  // So is another operation.
  await ok("create_pack", { name: "Harbour", requestId: "once" }, "client-5");
  // A name that can't be kept would be no promise.
  for (const requestId of [7, ""])
    assert.equal((await fails("create_pack", { name: "Quay", requestId })).code, "bad_input");
});

test("a claim stays its client's, however another names the request", async (t) => {
  const { ok, fails } = await market(t);
  const mine = { packId: "Market", models: ["Barrel"], note: "Mine", requestId: "1" };
  await ok("claim", mine, "ada");
  await ok("claim", mine, "ada");
  assert.equal((await fails("claim", mine, "bo")).code, "claimed");
  const crate = { packId: "Market", models: ["Crate"], requestId: "2" };
  await ok("claim", crate, "bo");
  const done = { requestId: "3" };
  assert.equal((await ok("release_claims", done, "ada")).released, 1);
  assert.equal((await ok("release_claims", done, "bo")).released, 1);
});

test("a request asked again while it runs, or by two at once, is one job", async (t) => {
  const { call, running, blenders, packId, ids } = await market(t);
  const gate = Promise.withResolvers<void>();
  blenders.before = () => gate.promise;
  const request = build("Barrel", "box()", { requestId: "once", waitSeconds: 0 });
  const both = await Promise.all(
    ["client-1", "client-2"].map((owner) => call("blender_create_model", request, owner)),
  );
  const later = await call("blender_create_model", request, "client-3");
  const jobs = [...both, later].map((reply) => running(reply).jobId);
  assert.deepEqual(jobs, [jobs[0], jobs[0], jobs[0]]);
  assert.deepEqual(
    [...both, later].map(({ repeat }) => repeat),
    [undefined, true, true],
  );
  gate.resolve();
  const waited = await call("blender_create_model", { ...request, waitSeconds: 45 }, "client-4");
  assert.ok(waited.ok && "result" in waited && waited.result.images?.length === 1);
  assert.equal(getPack(packId).models.find(({ id }) => id === ids.Barrel)!.revisions.length, 1);
});

test("a request that came to nothing runs again, unless only its connection broke", async (t) => {
  const { engine, call, fails, running, blenders, open, packId, ids } = await market(t);
  const request = build("Barrel", "box()", { requestId: "once" });
  const failing = { ...request, code: "raise", requestId: "fails" };
  await fails("blender_create_model", failing, "client-1");
  const jobsRun = blenders.jobs.length;
  // The connection asks what became of the call it had made.
  const asked = { input: failing, owner: "client-1", cwd: "/", resent: true };
  const resent = await engine.call("blender_create_model", asked);
  assert.ok(!resent.ok && !resent.repeat);
  assert.equal(blenders.jobs.length, jobsRun);
  // The caller asks for the work, from either client.
  for (const owner of ["client-1", "client-2"]) {
    const reply = await call("blender_create_model", failing, owner);
    assert.ok(!reply.ok && !reply.repeat);
  }
  assert.equal(blenders.jobs.length, jobsRun + 2);

  // Cut short by its engine's end before it saved anything.
  const hanging = { ...request, code: "hang", requestId: "cut", waitSeconds: 0 };
  running(await call("blender_create_model", hanging, "client-1"));
  await engine.close();
  const next = open();
  t.after(() => next.close());
  const again = (resent: boolean) =>
    next.call("blender_create_model", { input: hanging, owner: "client-1", cwd: "/", resent });
  const cut = await again(true);
  assert.ok(!cut.ok && cut.error.code === "interrupted");
  assert.ok("running" in (await again(false)));
  assert.equal(getPack(packId).models.find(({ id }) => id === ids.Barrel)!.revisions.length, 0);
});

test("a job cut short by a dead engine says so, with what it had saved", async (t) => {
  const { call, running, open, library, packId, ids } = await market(t);
  const built = await call("blender_create_model", build("Crate"));
  assert.ok(built.ok && "result" in built);
  const cut = running(
    await call("blender_create_model", build("Barrel", "hang", { waitSeconds: 0 })),
  );
  // As kill -9 leaves them: one job died after its version was saved, one before.
  const record = path.join(library, "jobs", `${built.jobId}.json`);
  const {
    finishedAt: _at,
    saved: _saved,
    result: _result,
    ...rest
  } = JSON.parse(fs.readFileSync(record, "utf8"));
  fs.writeFileSync(record, JSON.stringify({ ...rest, state: "running" }));
  const next = open();
  t.after(() => next.close());
  const ask = (jobId: string) => next.call("get_job", { input: { jobId }, owner: "ada", cwd: "/" });
  const kept = await ask(built.jobId!);
  assert.ok(!kept.ok);
  assert.equal(kept.error.code, "interrupted");
  assert.match(kept.error.next!, /don't repeat the call/);
  assert.equal((kept.error.details!.saved as { modelId: string }[])[0]!.modelId, ids.Crate);
  const lost = await ask(cut.jobId);
  assert.ok(!lost.ok);
  assert.match(lost.error.next!, /nothing was saved/);
  assert.equal(getPack(packId).models.find(({ id }) => id === ids.Crate)!.revisions.length, 1);
});

test("a script can be a file, by its path from the caller's folder", async (t) => {
  const { engine, ok, packId, library } = await market(t, ["Crate", "Barrel"]);
  const cwd = path.join(library, "with space");
  fs.mkdirSync(cwd);
  // As Notepad saves it: Python wouldn't take the mark.
  fs.writeFileSync(path.join(cwd, "crate.py"), "\ufeffbox()\n");
  const call = async (name: string, input: object) => {
    const reply = await engine.call(name, { input: { packId, ...input }, owner: "a", cwd });
    assert.ok(reply.ok && "result" in reply, JSON.stringify(reply));
    return reply.result.data as Record<string, any>;
  };
  await call("pack_module", { name: "shared", code: "@crate.py" });
  assert.match((await ok("pack_context", { packId, module: "shared" })).module.code, /^box\(\)/);
  assert.equal(
    (
      await call("build_models", {
        models: [
          { model: "Crate", code: "@crate.py" },
          { model: "Barrel", code: `@${path.join(cwd, "crate.py")}` },
        ],
      })
    ).built,
    2,
  );
  const missing = await engine.call("pack_module", {
    input: { packId, name: "shared", code: "@nowhere.py" },
    owner: "a",
    cwd,
  });
  assert.ok(!missing.ok && missing.error.message.includes(path.join(cwd, "nowhere.py")));
});

test("an edited model's answer is what changed, not its versions", async (t) => {
  const { ok, packId } = await market(t, ["Crate"]);
  await ok("blender_create_model", { packId, modelId: "Crate", note: "First", code: "box()" });
  const { modelId, selectedRevisionId, ...edited } = await ok("edit_model", {
    packId,
    modelId: "Crate",
    folder: "Props",
    triangleBudget: 900,
  });
  assert.ok(modelId && selectedRevisionId);
  assert.deepEqual(edited, {
    name: "Crate",
    status: "in-progress",
    versions: 1,
    folder: "Props",
    triangleBudget: 900,
  });
});

test("a build uses the pack's only palette, and with two the one it names", async (t) => {
  const { ok, packId } = await market(t, ["Crate", "Barrel", "Post"]);
  const colors = [
    { name: "Wood", color: "#909090" },
    { name: "Iron", color: "#505050" },
  ];
  const palette = async (model: string) => {
    const { palettes, models } = getPack(packId);
    const { paletteId } = models.find(({ name }) => name === model)!.revisions.at(-1)!;
    return palettes!.find(({ id }) => id === paletteId)?.name;
  };
  await ok("project_palette", { packId, palette: { name: "Market", colors } });
  await ok("build_models", { packId, models: [{ model: "Crate", code: "box()" }] });
  assert.equal(await palette("Crate"), "Market");

  await ok("project_palette", { packId, palette: { name: "Night", colors } });
  await ok("build_models", {
    packId,
    models: [
      { model: "Crate", code: "box()" },
      { model: "Barrel", code: "box()", paletteId: "Night" },
      { model: "Post", code: "box()" },
    ],
  });
  assert.equal(await palette("Crate"), "Market", "the one it was built with");
  assert.equal(await palette("Barrel"), "Night");
  assert.equal(await palette("Post"), undefined);
});

test("many builds in one call succeed or fail alone, with numbered previews", async (t) => {
  const names = Array.from({ length: 14 }, (_, index) => `Prop ${index + 1}`);
  const { call, ok, packId } = await market(t, names);
  const reply = await call("build_models", {
    packId,
    models: names.map((model, index) => ({ model, code: index === 2 ? "raise" : "box()" })),
  });
  assert.ok(reply.ok && "result" in reply, JSON.stringify(reply));
  const { data, images, passed } = reply.result;
  const { built, failed, models } = data as { built: number; failed: number; models: any[] };
  assert.deepEqual([built, failed, passed], [13, 1, false]);
  assert.equal(models[2].name, "Prop 3");
  assert.match(models[2].error.message, /'wood' is not defined/);
  assert.equal(images?.length, 2);
  assert.ok(JSON.stringify(data).length < 14 * 400, "short results");

  await ok("pack_module", {
    packId,
    name: "shared",
    code: '"""Shared parts."""\ndef part(): pass\n',
  });
  await ok("build_models", {
    packId,
    models: [
      { model: "Prop 1", code: "import shared" },
      { model: "Prop 2", code: "import shared" },
    ],
  });
  const none = await ok("build_models", { packId, module: "shared" });
  assert.equal(none.built, 0);
  const edited = await ok("pack_module", {
    packId,
    name: "shared",
    edits: [{ oldText: "pass", newText: "return 1" }],
  });
  assert.match(edited.next, /build_models \{ module: "shared" \}/);
  assert.equal((await ok("workspace_status", { packId })).outdatedModules[0].models, 2);
  const one = await ok("build_models", { packId, module: "shared", only: ["Prop 2"] });
  assert.deepEqual(
    one.models.map(({ name }: { name: string }) => name),
    ["Prop 2"],
  );
  assert.equal((await ok("build_models", { packId, module: "shared" })).built, 1);
  assert.match(
    ((await call("build_models", { packId, module: "sharde" })) as any).error.message,
    /No module/,
  );
});

test("a model that fails its checks is saved, and the answer is no", async (t) => {
  const { call, ok, packId } = await market(t);
  const acceptance = { size: { width: 4, depth: 4, height: 4 } };
  await ok("edit_model", { packId, modelId: "Crate", acceptance });
  const one = await call("blender_create_model", build("Crate"));
  assert.ok(one.ok && "result" in one, JSON.stringify(one));
  assert.equal(one.result.passed, false);
  assert.equal((one.result.data as Record<string, any>).checks.status, "fail");
  const code = "box()";
  const many = await call("build_models", {
    packId,
    models: [
      { model: "Crate", code },
      { model: "Barrel", code },
    ],
  });
  assert.ok(many.ok && "result" in many, JSON.stringify(many));
  assert.equal(many.result.passed, false);
  const { built, failed, checksFailed } = many.result.data as Record<string, number>;
  assert.deepEqual([built, failed, checksFailed], [2, 0, 1]);
  assert.equal(getPack(packId).models.find(({ name }) => name === "Crate")!.revisions.length, 2);
  const fine = await call("blender_refine_model", build("Barrel", "again()"));
  assert.ok(fine.ok && "result" in fine, JSON.stringify(fine));
  assert.notEqual(fine.result.passed, false);
});

test("bulk work says how far it is, without waiting for its end", async (t) => {
  const { call, ok, running, packId, blenders } = await market(t, ["One", "Two", "Three"]);
  const held = Promise.withResolvers<void>();
  blenders.before = ({ code }) => (code.includes("last()") ? held.promise : undefined);
  const models = ["One", "Two", "Three"].map((model, index) => ({
    model,
    code: index === 2 ? "last()" : "box()",
  }));
  const { jobId } = running(await call("build_models", { packId, models, waitSeconds: 0 }));
  const now = async () => running(await call("job_state", { jobId }));
  for (let tries = 0; (await now()).progress !== "2 of 3: Two" && tries < 200; tries += 1)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await now()).progress, "2 of 3: Two");
  const [job] = (await ok("list_jobs")).jobs;
  assert.equal(job.progress, "2 of 3: Two");
  held.resolve();
  assert.equal((await ok("get_job", { jobId })).built, 3);
  assert.equal((await ok("job_state", { jobId })).built, 3);
});

test("an agent reviews what was built, and only that makes it ready", async (t) => {
  const { call, ok, fails, packId, ids } = await market(t);
  await ok("build_models", {
    packId,
    models: [
      { model: "Barrel", code: "a()" },
      { model: "Crate", code: "b()" },
    ],
  });
  assert.equal(
    (await fails("edit_model", { packId, modelId: "Crate", status: "ready" })).code,
    "bad_input",
  );
  const opened = await call("review", { packId, models: ["Barrel", "Crate"], scope: "First look" });
  assert.ok(opened.ok && "result" in opened, JSON.stringify(opened));
  const { reviewId, rubric, models, answer } = opened.result.data as Record<string, any>;
  assert.match(rubric, /A defect is a concrete problem/);
  assert.match(rubric, /^Judge whether this model is ready, .*You see its brief/);
  assert.doesNotMatch(rubric, /Another agent/);
  assert.deepEqual(
    models.map((model: { name: string }) => model.name),
    ["Barrel", "Crate"],
  );
  const { shown, notShown } = opened.result.data as Record<string, any>;
  assert.deepEqual(shown, [
    "Each model's review sheet, numbered as in models",
    "Close-ups: Barrel",
  ]);
  assert.match(models[1].closeUpsOf, /^Barrel, /);
  assert.equal(opened.result.images?.length, 2);
  assert.equal(notShown, undefined);
  // The call that answers it names every model, and is refused until the verdicts are filled in.
  const [, id, given] = /^submit_review \{ reviewId: "(.+?)", verdicts: (.+) \}$/.exec(answer)!;
  assert.equal(id, reviewId);
  const template = JSON.parse(given!) as { model: string }[];
  assert.deepEqual(
    template.map(({ model }) => model),
    ["Barrel", "Crate"],
  );
  assert.equal((await fails("submit_review", { reviewId, verdicts: template })).code, "bad_input");
  // Asking again for a model takes it out of the review that waited for it.
  const first = (await ok("review", { packId, models: ["Crate"] })).reviewId;
  const second = (await ok("review", { packId, models: ["Crate"] })).reviewId;
  const open = (await ok("list_reviews", { packId })).reviews;
  assert.deepEqual(
    open.map((review: { reviewId: string }) => review.reviewId).sort(),
    [reviewId, second].sort(),
    first,
  );
  assert.deepEqual(open.at(-1).models, ["Barrel"]);
  const larger = await call("review_view", { reviewId, model: "barrel" });
  assert.ok(larger.ok && "result" in larger && larger.result.images?.length === 1);

  // Someone changes the crate while the reviewer looks at its old renders.
  await ok("blender_refine_model", { packId, modelId: "Crate", note: "Lid", code: "lid()" });
  const judge = async (id: string, model: string) => {
    const verdicts = [{ model, verdict: "ready" }];
    return (await ok("submit_review", { reviewId: id, independent: true, verdicts })).reviews[0];
  };
  assert.equal((await judge(reviewId, "Barrel")).status, "ready");
  assert.equal((await judge(second, "Crate")).superseded, true);
  const status = (id: string) => getPack(packId).models.find((model) => model.id === id)!.status;
  assert.equal(status(ids.Barrel!), "ready");
  assert.equal(status(ids.Crate!), "in-progress");
  assert.equal(
    (await fails("submit_review", { reviewId, verdicts: [{ model: "Barrel", verdict: "ready" }] }))
      .code,
    "not_found",
  );
});

test("after a rebuild, defects stay with the reviewed revision and approvals are refused", async (t) => {
  const { ok, packId, ids } = await market(t);
  const models = ["Crate", "Barrel"];
  const buildBoth = (code: string) =>
    ok("build_models", { packId, models: models.map((model) => ({ model, code })) });
  await buildBoth("base()");
  const { reviewId } = await ok("review", { packId, models });
  const crate = () => getPack(packId).models.find(({ id }) => id === ids.Crate)!;
  const reviewed = crate().selectedRevisionId;
  await buildBoth("with_lid()");
  const rebuilt = crate().selectedRevisionId;
  assert.notEqual(rebuilt, reviewed);
  updateModel(packId, ids.Crate!, { status: "ready" });
  const defects = ["The lid is missing."];
  const result = await ok("submit_review", {
    reviewId,
    verdicts: [
      { model: "Crate", verdict: "revise", defects },
      { model: "Barrel", verdict: "ready" },
    ],
  });
  assert.equal(Object.keys(result)[0], "summary");
  assert.deepEqual(result.summary, [
    "Crate — accepted revise (1 defect on the earlier revision)",
    "Barrel — refused (reviewed revision no longer selected)",
  ]);
  const { reviews } = result;
  assert.equal(reviews[0].earlierRevision, true);
  assert.equal(reviews[0].superseded, undefined);
  assert.equal(reviews[0].status, undefined);
  assert.equal(reviews[1].superseded, true);
  const saved = crate();
  assert.equal(saved.status, "ready");
  assert.equal(saved.selectedRevisionId, rebuilt);
  assert.equal(saved.reviews?.at(-1)?.revisionId, reviewed);
  assert.deepEqual(saved.reviews?.at(-1)?.defects, defects);
  const again = await ok("review", { packId, models: ["Crate"] });
  assert.deepEqual(again.models[0].lastFindings, defects);
});

test("a partial review submission reports every decision before long findings", async (t) => {
  const models = ["Crate", "Barrel", "Cart"];
  const { ok, packId, ids } = await market(t, models);
  await ok("build_models", { packId, models: models.map((model) => ({ model, code: "box()" })) });
  const { reviewId } = await ok("review", { packId, models });
  const crate = { model: "Crate", verdict: "ready" };
  const first = await ok("submit_review", { reviewId, verdicts: [crate] });
  assert.deepEqual(first.summary, ["Crate — accepted ready"]);
  assert.equal(first.waiting, 2);
  updateModel(packId, ids.Cart!, { brief: "A cart with tall wheels." });
  const defects = ["Missing hoop. ".repeat(40), "The base floats."];
  const last = await ok("submit_review", {
    reviewId,
    verdicts: [
      crate,
      { model: "Barrel", verdict: "revise", defects },
      { model: "Cart", verdict: "ready" },
    ],
  });
  assert.deepEqual(last.summary, [
    "Crate — refused (no longer waiting for a verdict)",
    "Barrel — accepted revise (2 defects)",
    "Cart — refused (brief, acceptance, references or style changed)",
  ]);
  assert.match(JSON.stringify(last).slice(0, 200), /Cart — refused/);
  assert.deepEqual(last.reviews[0].defects, defects);
  assert.equal(last.reviews[1].superseded, true);
});

test("a review over the limit explains how to split the work", async (t) => {
  const models = Array.from({ length: 13 }, (_, index) => `Crate ${index + 1}`);
  const { packId, fails } = await market(t, models);
  const error = await fails("review", { packId, models });
  assert.equal(error.code, "bad_input");
  assert.match(error.message, /groups of up to 12.*each group.*review ID/);
});

test("a review of many models sends six pictures, and the call that shows each of the others", async (t) => {
  const names = Array.from({ length: 12 }, (_, index) => `Crate ${index + 1}`);
  const { call, ok, packId, ids } = await market(t, names);
  await ok("build_models", { packId, models: names.map((model) => ({ model, code: "a()" })) });
  // A character is judged by its portrait too.
  for (const modelId of Object.values(ids)) updateModel(packId, modelId, { tags: ["character"] });
  const png = encodePng(new Uint8Array(8 * 8 * 4).fill(90), { width: 8, height: 8 });
  addReference(packId, "Harbour", Buffer.from(png).toString("base64"), "image/png");
  const opened = await call("review", { packId, models: names });
  assert.ok(opened.ok && "result" in opened, JSON.stringify(opened));
  const { data, images } = opened.result;
  const { shown, notShown, next } = data as Record<string, any>;
  assert.equal(images?.length, 6);
  assert.equal(shown.length, 6);
  assert.match(next, /^See the pictures in notShown/);
  // Twelve portraits, of which five are here, and the close-ups they share.
  assert.deepEqual(
    notShown.map(({ view, models = [] }: { view: string; models?: string[] }) => [
      view,
      models.length,
    ]),
    [
      ["contacts", 1],
      ["portrait", 7],
      ["Reference: Harbour", 0],
    ],
  );
  const ask = async (text: string) => {
    const [, name, input] = /^(\w+) \{ (.+) \}$/.exec(text)!;
    const fields = JSON.parse(`{${input!.replace(/(\w+): (?=["[])/g, '"$1": ')}}`);
    const seen = await call(name!, fields);
    assert.ok(seen.ok && "result" in seen, `${text}: ${JSON.stringify(seen)}`);
    return { data: seen.result.data as Record<string, any>, images: seen.result.images };
  };
  for (const { call: text, view } of notShown) assert.ok((await ask(text)).images?.length, view);
  // Six at a time, and the call for the rest.
  const portraits = await ask(notShown[1].call);
  assert.deepEqual([portraits.images?.length, portraits.data.notShown.length], [6, 1]);
  const last = await ask(portraits.data.next);
  assert.deepEqual([last.images?.length, last.data.next], [1, undefined]);
  // Without models it is the whole review.
  const { reviewId } = data as Record<string, any>;
  const closeUps = await ask(`review_view { reviewId: "${reviewId}", view: "contacts" }`);
  assert.deepEqual([closeUps.data.shown.length, closeUps.data.without.length], [1, 11]);
});

test("review pages identify models that share a name across folders", async (t) => {
  const names = Array.from({ length: 7 }, (_, index) => `Pot ${index}`);
  const { ok, packId, ids } = await market(t, names);
  await ok("build_models", { packId, models: names.map((model) => ({ model, code: "a()" })) });
  const models = names.map((name) => ids[name]!);
  updateModel(packId, models[6]!, { name: names[0]!, folder: "Garden" });
  const { reviewId } = await ok("review", { packId, models });
  const first = await ok("review_view", { reviewId });
  assert.equal(first.shown.length, 6);
  assert.deepEqual(first.notShown, [models[6]]);
  assert.ok(first.next.includes(models[6]));
  const last = await ok("review_view", { reviewId, models: first.notShown });
  assert.deepEqual(last.shown, [models[6]]);
  assert.equal(last.next, undefined);
});

test("finished review pictures survive a restart without reopening the review", async (t) => {
  const { engine, ok, open, packId } = await market(t);
  const models = ["Barrel", "Crate"];
  await ok("build_models", { packId, models: models.map((model) => ({ model, code: "box()" })) });
  const { reviewId } = await ok("review", { packId, models });
  for (const model of models)
    await ok("submit_review", { reviewId, verdicts: [{ model, verdict: "ready" }] });
  await engine.close();
  const next = open();
  t.after(() => next.close());
  const restarted = callers(next);
  assert.deepEqual((await restarted.ok("list_reviews", { packId })).reviews, []);
  const verdicts = [{ model: "Barrel", verdict: "ready" }];
  assert.equal((await restarted.fails("submit_review", { reviewId, verdicts })).code, "not_found");
  const viewed = await restarted.call("review_view", { reviewId });
  assert.ok(viewed.ok && "result" in viewed);
  assert.deepEqual(viewed.result.data, { view: "review", shown: models });
  const images = viewed.result.images!;
  assert.equal(images.length, 2);
  fs.unlinkSync(images[0]!.path);
  assert.deepEqual(await restarted.ok("review_view", { reviewId }), {
    view: "review",
    shown: ["Crate"],
    without: ["Barrel"],
  });
  fs.unlinkSync(images[1]!.path);
  assert.equal((await restarted.fails("review_view", { reviewId })).code, "not_found");
  assert.deepEqual((await restarted.ok("review_view", { reviewId, view: "contacts" })).shown, [
    "Barrel",
  ]);
});

test("a person's review waits for them", async (t) => {
  const { ok, fails, packId, ids } = await market(t);
  await ok("change_setting", { name: "review.by", value: "person" });
  await ok("blender_create_model", build("Barrel"));
  const { reviewId } = await ok("review", { packId, models: ["Barrel"] });
  const verdicts = [{ model: "Barrel", verdict: "ready" }];
  assert.equal((await fails("submit_review", { reviewId, verdicts })).code, "needs_person");
  await ok("approve_review", { reviewId }, "shell");
  assert.equal(getPack(packId).models.find(({ id }) => id === ids.Barrel)!.status, "ready");
});

test("paid work asks first, once per request, and never when it is off", async (t) => {
  const { ok, fails, packId } = await market(t);
  const image = { packId, name: "Lantern", prompt: "A brass lantern" };
  const asked = await fails("generate_reference_image", image);
  assert.equal(asked.code, "needs_approval");
  assert.match(asked.next!, /catkit approve pay-/);
  const { approvalId } = asked.details as { approvalId: string };
  assert.equal((await fails("generate_reference_image", image)).details!.approvalId, approvalId);
  await ok("approve", { id: approvalId });
  // It reaches the tool, which stops at the missing key before any request.
  const previous = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  t.after(() => previous && (process.env.OPENROUTER_API_KEY = previous));
  assert.match((await fails("generate_reference_image", image)).message, /OpenRouter/);
  // An approval buys one call.
  const again = await fails("generate_reference_image", image);
  assert.equal(again.code, "needs_approval");
  await ok("approve", { id: again.details!.approvalId, decline: true });
  assert.match((await fails("generate_reference_image", image)).message, /declined/);
  await ok("change_setting", { name: "paid.mode", value: "off" });
  assert.equal((await fails("generate_reference_image", image)).code, "paid_off");
  assert.match(
    (await fails("change_setting", { name: "paid.mode", value: "allow" })).next!,
    /dailyLimitUsd/,
  );
});

test("the day's spending counts what an image really cost", async (t) => {
  const { ok, fails, packId } = await market(t);
  const previous = { key: process.env.OPENROUTER_API_KEY, fetch: globalThis.fetch };
  process.env.OPENROUTER_API_KEY = "sk-or-v1-test-not-a-real-key";
  t.after(() => {
    globalThis.fetch = previous.fetch;
    if (previous.key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous.key;
  });
  const { defaultImageModel } = await import("../shared/image-models.ts");
  const b64_json = fs
    .readFileSync(new URL("../../fixtures/texture-paint-panel-annotated.png", import.meta.url))
    .toString("base64");
  globalThis.fetch = async (url) =>
    Response.json(
      String(url).endsWith("/models")
        ? { data: [{ id: defaultImageModel, name: "Images" }] }
        : { data: [{ b64_json, media_type: "image/png" }], usage: { cost: 0.07 } },
    );
  const image = { packId, name: "Lantern", prompt: "A lantern" };
  const { approvalId } = (await fails("generate_reference_image", image)).details as {
    approvalId: string;
  };
  await ok("approve", { id: approvalId });
  await ok("generate_reference_image", image);
  assert.equal((await ok("settings", {})).spentTodayUsd, 0.07);
  // Tripo's work has a price beforehand. It would fit under the limit but for the image.
  const fox = { packId, name: "Fox", source: "text", prompt: "A fox" };
  const { estimateToolCredits, creditsToUsd } = await import("../shared/tripo.ts");
  const usd = creditsToUsd(estimateToolCredits("generate_3d_model", fox)!);
  await ok("change_setting", { name: "paid.dailyLimitUsd", value: usd + 0.05 });
  await ok("change_setting", { name: "paid.mode", value: "allow" });
  assert.equal((await fails("generate_3d_model", fox)).code, "needs_approval");
});

test("without Blender everything else works, and a build says how to get it", async (t) => {
  const previous = process.env.CATKIT_BLENDER;
  process.env.CATKIT_BLENDER = "/nowhere/blender";
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_BLENDER;
    else process.env.CATKIT_BLENDER = previous;
  });
  const { open, ok: _ok, ...rest } = await market(t);
  const { createBlenderPool } = await import("./blender-pool.ts");
  const engine = open({ blender: (scheduler) => createBlenderPool({ scheduler }) });
  t.after(() => engine.close());
  const call = (name: string, input: Record<string, unknown>) =>
    engine.call(name, {
      input,
      owner: "ada",
      cwd: fileURLToPath(new URL("../../fixtures", import.meta.url)),
    });
  const built = await call("blender_create_model", build("Barrel"));
  assert.ok(!built.ok);
  assert.equal(built.error.code, "blender_missing");
  assert.match(built.error.next!, /blender\.org|CATKIT_BLENDER/);
  const imported = await call("import_models", { packId: rest.packId, files: ["cart.glb"] });
  assert.ok(imported.ok && "result" in imported, JSON.stringify(imported));
  const { name, triangles, previewError } = imported.result.data as Record<string, unknown>;
  assert.equal(name, "Cart");
  assert.ok((triangles as number) > 100);
  assert.match(String(previewError), /nowhere/);
});
