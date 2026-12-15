import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { blenderPlace } from "../agent/lib/engine-call.ts";
import type { CallRequest } from "../src/engine/protocol.ts";
import {
  addModel,
  createPack,
  createThread,
  endTurn,
  getPack,
  listTurns,
  startTurn,
} from "../src/main/store.ts";
import { chat, studioUses } from "./chat-engine.ts";
import { testEngine } from "./fake-worker.ts";

function studio(t: TestContext) {
  const made = testEngine(t);
  const requests: CallRequest[] = [];
  studioUses(({ name }, request) => {
    requests.push(structuredClone(request));
    return made.engine.call(name, request);
  });
  const pack = createPack("Market");
  const barrel = addModel(pack.id, "Barrel", "A barrel").id;
  const threadId = createThread(pack.id, { kind: "pack" }, "Market stalls").activeThreadId!;
  const turnId = crypto.randomUUID();
  startTurn(pack.id, threadId, turnId);
  const build = (code = "box()", modelId = barrel) => ({
    packId: pack.id,
    modelId,
    userPrompt: "Build me a barrel",
    note: "First",
    code,
  });
  return { ...made, requests, packId: pack.id, barrel, threadId, turnId, build };
}

/** The session's place in the Blender line, once it is as wanted. */
async function placed(
  id: string,
  wanted: (place: Awaited<ReturnType<typeof blenderPlace>>) => unknown,
) {
  for (let tries = 0; tries < 500; tries += 1) {
    const place = await blenderPlace(id);
    if (wanted(place)) return place;
    await delay(10);
  }
  throw new Error("It never got there.");
}

const revisions = (packId: string, modelId: string) =>
  getPack(packId).models.find(({ id }) => id === modelId)!.revisions;

test("a chat's build runs in the engine, joins its turn and comes back whole", async (t) => {
  const { engine, packId, barrel, threadId, turnId, build } = studio(t);
  const { use } = chat({ packId, threadId, turnId });
  const built = await use("blender_create_model", build());
  // The chat draws the pictures from the result, so nothing is left out of it.
  assert.ok(built.previewBase64.length > 100);
  const [revision] = revisions(packId, barrel);
  const [job] = engine.jobs.list();
  assert.equal(revision!.jobId, job!.id);
  assert.equal(job!.owner, `chat "Market stalls" (${threadId.slice(0, 8)})`);
  endTurn(packId, threadId, turnId, "completed");
  const [turn] = listTurns(packId, threadId);
  assert.deepEqual(
    turn!.changes.map(({ key }) => key),
    [`model:${barrel}`],
  );
});

test("a step Eve runs again after a restart gets what the first run did", async (t) => {
  const { packId, barrel, build, blenders } = studio(t);
  const { use } = chat({ packId });
  const first = await use("blender_create_model", build(), { callId: "call_1" });
  const again = await use("blender_create_model", build(), { callId: "call_1" });
  assert.deepEqual(again, first);
  assert.equal(revisions(packId, barrel).length, 1);
  assert.equal(blenders.started, 1);
});

test("cancelling a turn stops its build, and the next one works", async (t) => {
  const { engine, packId, barrel, build } = studio(t);
  const { use, id } = chat({ packId });
  const turn = new AbortController();
  const hung = use("blender_create_model", build("hang"), { signal: turn.signal });
  await placed(id, (place) => place?.running);
  turn.abort();
  await assert.rejects(hung, /cancelled/i);
  assert.equal(await blenderPlace(id), null);
  assert.equal(engine.busy, false);
  await use("blender_create_model", build());
  assert.equal(revisions(packId, barrel).length, 1);
});

test("a chat sees whose job it waits behind", async (t) => {
  const { packId, build, blenders, ok } = studio(t);
  const gate = Promise.withResolvers<void>();
  blenders.before = () => gate.promise;
  const crate = addModel(packId, "Crate").id;
  const { userPrompt: _asked, ...job } = build("box()", crate);
  const theirs = ok("blender_create_model", job, "claude-code");
  const { use, id } = chat({ packId });
  assert.equal(await blenderPlace(id), null);
  const mine = use("blender_create_model", build());
  const place = await placed(id, (waiting) => waiting);
  assert.deepEqual(place, { ahead: 1, running: false, label: "Crate build" });
  gate.resolve();
  await Promise.all([theirs, mine]);
  assert.equal(await blenderPlace(id), null);
});

test("another agent's claim holds for a chat, whose own pack is the only one it changes", async (t) => {
  const { packId, build, ok } = studio(t);
  const { use } = chat({ packId });
  await ok("claim", { packId, models: ["Barrel"], note: "Hoops" }, "codex");
  await assert.rejects(use("blender_create_model", build()), /codex is working on this model/);
  const other = createPack("Harbour").id;
  await assert.rejects(
    use("save_style", { packId: other, styleNotes: "Wet" }),
    /not part of this chat/,
  );
});

test("a chat's paid call runs on the person's click, within what the settings allow", async (t) => {
  const { packId, ok, requests } = studio(t);
  const previous = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  t.after(() => previous && (process.env.OPENROUTER_API_KEY = previous));
  const { use } = chat({ packId });
  const image = { packId, modelId: null, name: "Lantern", prompt: "A brass lantern" };
  // The click is the approval: it reaches the tool, which stops at the missing key.
  await assert.rejects(use("generate_reference_image", image, { approved: true }), /OpenRouter/);
  assert.equal(requests.findLast(({ conversation }) => conversation)!.conversation!.approved, true);
  // Approved ahead of time, the day's limit still holds.
  await ok("change_setting", { name: "paid.dailyLimitUsd", value: 0.1 });
  const model = {
    packId,
    modelId: null,
    name: "Fox",
    source: "text",
    prompt: "A fox",
    userPrompt: "A fox",
  };
  await assert.rejects(use("generate_3d_model", model), /day's limit of \$0\.10/);
  await ok("change_setting", { name: "paid.mode", value: "off" });
  await assert.rejects(
    use("generate_reference_image", image, { approved: true }),
    /Paid generation is off/,
  );
});

test("the roles and the request a chat was sent go with its calls", async (t) => {
  const { packId, requests } = studio(t);
  const { use } = chat({ packId });
  await use("pack_context", { packId });
  const { roles, request } = requests.at(-1)!.conversation!;
  assert.equal(request!.text, "Build me a barrel");
  assert.ok(roles.reviewer.model);
});

test("an app of another version can't change a model with input this engine doesn't know", async (t) => {
  const { engine, packId, barrel, requests } = studio(t);
  const { use } = chat({ packId });
  // Its own copy of the tool let these through, so the engine has the last word.
  const asApp = async (input: object) => {
    await use("pack_context", { packId });
    const { conversation, owner, cwd } = requests.at(-1)!;
    return engine.call("edit_model", {
      input: { packId, modelId: barrel, ...input },
      conversation,
      owner,
      cwd,
    });
  };
  const before = getPack(packId);
  for (const [input, wrong] of [
    [{ title: "Keg" }, /edit_model has no title/],
    [{ brief: 42 }, /brief/],
  ] as const) {
    const reply = await asApp(input);
    assert.ok(!reply.ok);
    assert.equal(reply.error.code, "bad_input");
    assert.match(reply.error.message, wrong);
    assert.match(reply.error.next!, /different versions of CatKit/);
  }
  assert.deepEqual(getPack(packId), before);
  assert.ok((await asApp({ brief: "An oak barrel" })).ok);
});
