import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  chatThreadContext,
  compactionTokens,
  contextWindowTokens,
  eveCompactionShare,
  eveWindowTokens,
  stepUsageFromEvent,
} from "../src/shared/chat-threads.ts";
import {
  appendThreadChat,
  createPack,
  createThread,
  exportBackup,
  backgroundCallLog,
  getPack,
  recordThreadBackgroundCall,
  recordThreadCallUsage,
  recordThreadImageCost,
  recordThreadUsage,
  restoreBackup,
  setActiveThread,
  setThreadSession,
  updateThread,
} from "../src/main/store.ts";

let directory: string;
let previousDirectory: string | undefined;
beforeEach(() => {
  previousDirectory = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-threads-"));
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousDirectory;
  fs.rmSync(directory, { recursive: true, force: true });
});

test("context windows follow each provider's real limit", () => {
  assert.equal(contextWindowTokens("claude-opus-5-5"), 1_000_000);
  assert.equal(contextWindowTokens("gpt-6-astra"), 872_000);
  assert.equal(contextWindowTokens("codex/gpt-6.1-sol"), 872_000);
  assert.equal(contextWindowTokens("opencode-go/kimi-k3"), 200_000);
  for (const model of [undefined, "home/claude-moss-9", "codex/moss-2", "anthropic/claude-moss-4"])
    assert.equal(contextWindowTokens(model), 200_000);
  assert.equal(contextWindowTokens("anthropic/claude-moss-9"), 1_000_000);
});

test("conversations compact where each model stays quick, and Eve gets the window that puts its point there", () => {
  assert.equal(compactionTokens("claude-opus-5-5"), 400_000);
  assert.equal(compactionTokens("claude-haiku-5-5"), 80_000);
  assert.equal(compactionTokens("gpt-6-astra"), 250_000);
  assert.equal(compactionTokens("opencode-go/kimi-k3"), 150_000);
  // Claude keeps its real window; Anthropic compacts it first.
  assert.equal(eveWindowTokens("claude-opus-5-5"), 1_000_000);
  for (const model of ["gpt-6-astra", "codex/gpt-6.1-sol", "opencode-go/kimi-k3"])
    assert.equal(Math.floor(eveWindowTokens(model) * eveCompactionShare), compactionTokens(model));
});

test("threads isolate sessions and chat while archived history remains", () => {
  const pack = createPack("Thread fixture");
  const model = {
    id: crypto.randomUUID(),
    name: "Lantern",
    brief: "",
    tags: [],
    status: "planned" as const,
    references: [],
    revisions: [],
    selectedRevisionId: null,
  };
  const manifest = path.join(directory, "packs", pack.id, "pack.json");
  const stored = JSON.parse(fs.readFileSync(manifest, "utf8"));
  stored.models.push(model);
  fs.writeFileSync(manifest, JSON.stringify(stored));
  const created = createThread(pack.id, { kind: "model", itemId: model.id });
  const threadId = created.activeThreadId!;
  setThreadSession(pack.id, pack.id, "wrun_original");
  setThreadSession(pack.id, threadId, "wrun_model");
  appendThreadChat(pack.id, pack.id, {
    id: "one",
    role: "user",
    text: "Original",
    createdAt: pack.createdAt,
  });
  appendThreadChat(pack.id, threadId, {
    id: "two",
    role: "user",
    text: "Model",
    createdAt: pack.createdAt,
  });
  const isolated = getPack(pack.id);
  assert.deepEqual(
    isolated.threads?.map(({ sessionId }) => sessionId),
    ["wrun_original", "wrun_model"],
  );
  assert.deepEqual(
    isolated.threads?.map(({ chat }) => chat.map(({ text }) => text)),
    [["Original"], ["Model"]],
  );
  assert.deepEqual(isolated.threads?.[1]?.scope, { kind: "model", itemId: model.id });
  setActiveThread(pack.id, pack.id);
  updateThread(pack.id, threadId, { archived: true });
  assert.equal(getPack(pack.id).threads?.[1]?.chat[0]?.text, "Model");
  assert.throws(() => setActiveThread(pack.id, threadId), /Restore this thread/);
});

test("per-turn context stays bounded and excludes other conversations", () => {
  const pack = createPack("Focused context");
  const created = createThread(pack.id, { kind: "scene", itemId: pack.scenes[0]!.id });
  const thread = created.threads!.find((item) => item.id === created.activeThreadId)!;
  const original = created.threads![0]!;
  original.chat.push({
    id: "long",
    role: "user",
    text: "History ".repeat(100_000),
    createdAt: pack.createdAt,
  });
  created.styleNotes = "Style ".repeat(100_000);
  const context = chatThreadContext(created, thread, ["mention".repeat(1000)]);
  const serialized = JSON.stringify(context);
  assert.ok(serialized.length < 2_000);
  assert.equal(serialized.includes("History"), false);
  assert.deepEqual(context.threadScope, { kind: "scene", itemId: pack.scenes[0]!.id });
});

test("replaying a long turn does not count its steps again once they stop being kept", () => {
  const pack = createPack("Long turn");
  const step = (stepIndex: number) => ({
    turnId: "turn_long",
    stepIndex,
    modelId: "gpt-6-luna",
    inputTokens: 100,
    outputTokens: 10,
  });
  const run = () => {
    for (let index = 0; index < 150; index += 1) recordThreadUsage(pack.id, pack.id, step(index));
  };
  run();
  const first = getPack(pack.id).threads![0]!;
  assert.equal(first.usageByTurn![0]!.steps.length, 128);
  assert.equal(first.usageByTurn![0]!.partial, true);
  assert.equal(first.usageByTurn![0]!.lastStepIndex, 149);
  assert.equal(first.spend!.models["gpt-6-luna"]!.steps, 150);
  // Opening the conversation again replays every step, and the thread is left as it was.
  run();
  const replayed = getPack(pack.id).threads![0]!;
  assert.equal(replayed.spend!.models["gpt-6-luna"]!.steps, 150);
  assert.equal(replayed.spend!.models["gpt-6-luna"]!.inputTokens, 15_000);
  assert.equal(replayed.updatedAt, first.updatedAt);
  // A step it hasn't seen is still counted.
  recordThreadUsage(pack.id, pack.id, step(150));
  assert.equal(getPack(pack.id).threads![0]!.spend!.models["gpt-6-luna"]!.steps, 151);
});

test("a turn saved before steps were capped still skips the steps it holds", () => {
  const pack = createPack("Older turn");
  const stored = JSON.parse(
    fs.readFileSync(path.join(directory, "packs", pack.id, "pack.json"), "utf8"),
  );
  stored.threads[0].usageByTurn = [
    {
      sessionId: null,
      turnId: "turn_old",
      steps: [
        { turnId: "turn_old", stepIndex: 0, inputTokens: 5 },
        { turnId: "turn_old", stepIndex: 1, inputTokens: 5 },
      ],
    },
  ];
  fs.writeFileSync(path.join(directory, "packs", pack.id, "pack.json"), JSON.stringify(stored));
  recordThreadUsage(pack.id, pack.id, { turnId: "turn_old", stepIndex: 1, inputTokens: 5 });
  assert.equal(getPack(pack.id).threads![0]!.spend, undefined);
});

test("step records answer with their thread and replays change nothing on disk", () => {
  const pack = createPack("Per-step records");
  const manifest = path.join(directory, "packs", pack.id, "pack.json");
  assert.equal(setThreadSession(pack.id, pack.id, "wrun_one"), undefined);
  const thread = recordThreadUsage(pack.id, pack.id, {
    turnId: "turn_a",
    stepIndex: 0,
    inputTokens: 10,
  });
  assert.equal(thread.id, pack.id);
  assert.equal(thread.spend!.models.unknown!.steps, 1);
  const image = recordThreadImageCost(pack.id, pack.id, "call_i", 0.04);
  assert.equal(image.spend!.images.count, 1);
  const sol = {
    modelId: "gpt-6-sol",
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  };
  recordThreadCallUsage(pack.id, pack.id, "call_r", sol);
  const before = fs.statSync(manifest);
  // Replays are answered from what is already saved, without writing the manifest again.
  const again = [
    recordThreadUsage(pack.id, pack.id, { turnId: "turn_a", stepIndex: 0, inputTokens: 10 }),
    recordThreadImageCost(pack.id, pack.id, "call_i", 0.04),
    recordThreadCallUsage(pack.id, pack.id, "call_r", sol),
  ];
  assert.deepEqual(fs.statSync(manifest).mtimeMs, before.mtimeMs);
  assert.equal(fs.statSync(manifest).ino, before.ino);
  assert.equal(again[0]!.spend!.images.count, 1);
  assert.equal(again[2]!.spend!.models["gpt-6-sol"]!.steps, 1);
  // The pack as Eve or the window reads it is the same.
  assert.equal(
    JSON.stringify(getPack(pack.id).threads![0]!.spend),
    JSON.stringify(again[2]!.spend),
  );
});

test("actual Eve step usage is grouped by turn and replayed steps do not double count", () => {
  const pack = createPack("Usage fixture");
  const usage = stepUsageFromEvent({
    turnId: "turn_one",
    stepIndex: 0,
    usage: { inputTokens: 400, outputTokens: 90, costUsd: 0.003 },
  });
  assert.ok(usage);
  recordThreadUsage(pack.id, pack.id, usage);
  recordThreadUsage(pack.id, pack.id, usage);
  recordThreadUsage(pack.id, pack.id, { ...usage, stepIndex: 1, inputTokens: 120 });
  const recorded = getPack(pack.id).threads?.[0]?.usageByTurn;
  assert.equal(recorded?.length, 1);
  assert.deepEqual(
    recorded?.[0]?.steps.map((step) => step.inputTokens),
    [400, 120],
  );
  assert.equal(stepUsageFromEvent({ turnId: "turn_two", stepIndex: 0 }), null);
  assert.equal(
    stepUsageFromEvent({ turnId: "turn_two", stepIndex: 0, usage: { inputTokens: "500" } }),
    null,
  );
});

test("reused turn IDs stay separate across restored and new Eve sessions", async () => {
  const pack = createPack("Restored usage");
  const manifest = path.join(directory, "packs", pack.id, "pack.json");
  const stored = JSON.parse(fs.readFileSync(manifest, "utf8"));
  stored.threads[0].usageByTurn = [
    {
      turnId: "turn_0",
      steps: [{ turnId: "turn_0", stepIndex: 0, inputTokens: 25 }],
    },
  ];
  fs.writeFileSync(manifest, JSON.stringify(stored));

  const oldSession = "wrun_01AAAAAAAAAAAAAAAAAAAAAAAA";
  const newSession = "wrun_01BBBBBBBBBBBBBBBBBBBBBBBB";
  setThreadSession(pack.id, pack.id, oldSession);
  recordThreadUsage(pack.id, pack.id, { turnId: "turn_0", stepIndex: 0, inputTokens: 100 });
  setThreadSession(pack.id, pack.id, null); // Backup restore drops the old transport session.
  setThreadSession(pack.id, pack.id, newSession);
  recordThreadUsage(pack.id, pack.id, { turnId: "turn_0", stepIndex: 0, inputTokens: 200 });
  const groups = getPack(pack.id).threads?.[0]?.usageByTurn;
  assert.deepEqual(
    groups?.map(({ sessionId, steps }) => [sessionId, steps[0]?.inputTokens]),
    [
      [undefined, 25],
      [oldSession, 100],
      [newSession, 200],
    ],
  );
  const backup = path.join(directory, "usage-backup.zip");
  await exportBackup(pack.id, backup);
  const restored = await restoreBackup(backup);
  assert.deepEqual(restored.threads?.[0]?.usageByTurn, groups);
});

test("thread spend totals each model and counts each generation once", () => {
  const pack = createPack("Spend fixture");
  const step = (stepIndex: number, modelId: string, inputTokens: number, outputTokens: number) =>
    recordThreadUsage(pack.id, pack.id, {
      turnId: "turn_one",
      stepIndex,
      modelId,
      inputTokens,
      outputTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  step(0, "anthropic/claude-opus-5.5", 1_000_000, 0);
  step(0, "anthropic/claude-opus-5.5", 1_000_000, 0);
  step(1, "anthropic/claude-opus-5.5", 0, 100_000);
  step(2, "codex:gpt-6-luna", 5000, 500);
  recordThreadImageCost(pack.id, pack.id, "call_image", 0.04);
  recordThreadImageCost(pack.id, pack.id, "call_image", 0.04);
  const spend = getPack(pack.id).threads?.[0]?.spend;
  const opus = spend?.models["anthropic/claude-opus-5.5"];
  assert.equal(opus?.steps, 2);
  // $4 per million input tokens plus $20 per million output tokens.
  assert.equal(opus?.usd, 4 + 2);
  const luna = spend?.models["codex:gpt-6-luna"];
  assert.equal(luna?.inputTokens, 5000);
  assert.equal(luna?.usd, undefined);
  assert.deepEqual(spend?.images, { count: 1, usd: 0.04, callIds: ["call_image"] });
  assert.throws(() => recordThreadImageCost(pack.id, pack.id, "call_bad", -1), /Invalid/);
});

test("review calls count once, at API prices when plan-billed", () => {
  const pack = createPack("Review spend fixture");
  const sol = {
    modelId: "gpt-6.1-sol",
    inputTokens: 100_000,
    outputTokens: 10_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 9_000,
  };
  recordThreadCallUsage(pack.id, pack.id, "call_review", sol);
  recordThreadCallUsage(pack.id, pack.id, "call_review", sol);
  recordThreadCallUsage(pack.id, pack.id, "call_claude_review", {
    ...sol,
    modelId: "claude-sonnet-5-5",
  });
  const models = getPack(pack.id).threads?.[0]?.spend?.models;
  // Sol: $2 input and $10 output per million at API prices; nothing billed.
  assert.equal(models?.["gpt-6.1-sol"]?.steps, 1);
  assert.equal(models?.["gpt-6.1-sol"]?.usd, undefined);
  assert.ok(Math.abs(models!["gpt-6.1-sol"]!.apiUsd! - 0.3) < 1e-9);
  assert.ok(Math.abs(models!["claude-sonnet-5-5"]!.usd! - 0.3) < 1e-9);
  assert.throws(
    () => recordThreadCallUsage(pack.id, pack.id, "call_bad", { ...sol, inputTokens: -1 }),
    /Invalid call usage/,
  );
});

test("background calls are logged and totalled by source, outside the replay list", () => {
  const pack = createPack("Background spend fixture");
  const call = {
    source: "memory" as const,
    startedAt: "2026-10-30T12:00:00.000Z",
    ms: 1500,
    modelId: "claude-haiku-5-5",
    inputTokens: 10_000,
    outputTokens: 100,
    cacheReadTokens: 8000,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  };
  recordThreadBackgroundCall(pack.id, pack.id, call);
  recordThreadBackgroundCall(pack.id, pack.id, call);
  recordThreadBackgroundCall(pack.id, pack.id, { ...call, source: "prediction" });
  const spend = getPack(pack.id).threads?.[0]?.spend;
  assert.equal(spend?.models["claude-haiku-5-5"]?.steps, 3);
  assert.equal(spend?.background?.memory?.steps, 2);
  assert.equal(spend?.background?.prediction?.inputTokens, 10_000);
  assert.deepEqual(spend?.callIds ?? [], []);
  const lines = fs
    .readFileSync(backgroundCallLog(pack.id, pack.id), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    lines.map((line) => line.source),
    ["memory", "memory", "prediction"],
  );
  assert.equal(lines[0].inputTokens, 10_000);
  assert.throws(
    () => recordThreadBackgroundCall(pack.id, pack.id, { ...call, source: "other" as "memory" }),
    /Invalid background call/,
  );
});

test("New reuses the open conversation while it is empty, untitled and of the same scope", () => {
  const pack = createPack("Reuse");
  const scope = { kind: "pack" } as const;
  // A new pack opens on an empty "New chat", so another whole-pack one is the same thing.
  const again = createThread(pack.id, scope, "", true);
  assert.equal(again.threads?.length, 1);
  assert.equal(again.activeThreadId, pack.id);

  // The renderer decides: without its say-so New always starts one.
  assert.equal(createThread(pack.id, scope).threads?.length, 2);

  // A different scope is something else.
  const sceneScope = { kind: "scene", itemId: pack.scenes[0]!.id } as const;
  const scene = createThread(pack.id, sceneScope, "", true);
  assert.equal(scene.threads?.length, 3);
  // And New again on that scene stays on it instead of stacking a second.
  const sceneAgain = createThread(pack.id, sceneScope, "", true);
  assert.equal(sceneAgain.threads?.length, 3);
  assert.equal(sceneAgain.activeThreadId, scene.activeThreadId);

  // A chosen title always starts a conversation.
  assert.equal(createThread(pack.id, sceneScope, "Lights", true).threads?.length, 4);
});

test("New doesn't reuse a conversation whose session started before its first message saved", () => {
  const pack = createPack("Reuse running");
  // Eve's stream echoes the first message only after the session id is saved.
  setThreadSession(pack.id, pack.id, "wrun_01AAAAAAAAAAAAAAAAAAAAAAAA");
  const next = createThread(pack.id, { kind: "pack" }, "", true);
  assert.equal(next.threads?.length, 2);
  assert.notEqual(next.activeThreadId, pack.id);
});

test("New starts another conversation once the open one has messages or its own title", () => {
  const pack = createPack("Reuse not");
  appendThreadChat(pack.id, pack.id, {
    id: "one",
    role: "user",
    text: "Hello",
    createdAt: pack.createdAt,
  });
  const next = createThread(pack.id, { kind: "pack" }, "", true);
  assert.equal(next.threads?.length, 2);
  assert.notEqual(next.activeThreadId, pack.id);

  // Renamed by hand, even empty, it is the user's.
  updateThread(pack.id, next.activeThreadId!, { title: "Golems" });
  const after = createThread(pack.id, { kind: "pack" }, "", true);
  assert.equal(after.threads?.length, 3);
});

test("a conversation's updatedAt moves when something is said in it", async () => {
  const pack = createPack("Recency");
  const second = createThread(pack.id, { kind: "scene", itemId: pack.scenes[0]!.id });
  const secondId = second.activeThreadId!;
  const before = second.threads!.find((item) => item.id === pack.id)!.updatedAt;
  await new Promise((resolve) => setTimeout(resolve, 5));
  appendThreadChat(pack.id, pack.id, {
    id: "one",
    role: "user",
    text: "Hello",
    createdAt: pack.createdAt,
  });
  const read = getPack(pack.id).threads!;
  assert.ok(read.find((item) => item.id === pack.id)!.updatedAt > before);
  assert.ok(
    read.find((item) => item.id === pack.id)!.updatedAt >
      read.find((item) => item.id === secondId)!.updatedAt,
  );
});

test("reopening a long conversation does not add its spend again", () => {
  const pack = createPack("Long chat");
  const session = "wrun_long";
  const sol = {
    modelId: "gpt-6-sol",
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  };
  // One stream: a step per turn for 35 turns, and 450 review calls, each at its own index.
  const events: Array<(index: number) => void> = [];
  for (let turn = 0; turn < 35; turn += 1)
    events.push((index) =>
      recordThreadUsage(
        pack.id,
        pack.id,
        { turnId: `turn_${turn}`, stepIndex: 0, modelId: "gpt-6-luna", inputTokens: 100 },
        session,
        { sessionId: session, index },
      ),
    );
  for (let call = 0; call < 450; call += 1)
    events.push((index) =>
      recordThreadCallUsage(pack.id, pack.id, `call_${call}`, sol, { sessionId: session, index }),
    );
  for (let call = 0; call < 250; call += 1)
    events.push((index) =>
      recordThreadImageCost(pack.id, pack.id, `image_${call}`, 0.01, "image", undefined, {
        sessionId: session,
        index,
      }),
    );
  const play = () => events.forEach((record, index) => record(index));
  play();
  const first = getPack(pack.id).threads![0]!;
  assert.equal(first.spend!.models["gpt-6-luna"]!.steps, 35);
  assert.equal(first.spend!.models["gpt-6-sol"]!.steps, 450);
  assert.equal(first.spend!.images.count, 250);
  // The per-turn and per-call records have forgotten the oldest; the stream mark has not.
  assert.equal(first.usageByTurn!.length, 30);
  assert.equal(first.recordedStreams![0]!.through, events.length - 1);
  play();
  const replayed = getPack(pack.id).threads![0]!;
  assert.deepEqual(replayed.spend, first.spend);
  assert.equal(replayed.updatedAt, first.updatedAt);
  // The next event of the stream is new.
  recordThreadUsage(
    pack.id,
    pack.id,
    { turnId: "turn_35", stepIndex: 0, modelId: "gpt-6-luna", inputTokens: 100 },
    session,
    { sessionId: session, index: events.length },
  );
  assert.equal(getPack(pack.id).threads![0]!.spend!.models["gpt-6-luna"]!.steps, 36);
  // Another session keeps its own mark, and only the recent ones are kept.
  for (let index = 0; index < 10; index += 1) {
    const id = `wrun_other${index}`;
    recordThreadCallUsage(pack.id, pack.id, `other_${index}`, sol, { sessionId: id, index: 0 });
  }
  assert.equal(getPack(pack.id).threads![0]!.recordedStreams!.length, 8);
});

test("a capped turn saved before lastStepIndex existed is taken as fully recorded", () => {
  const pack = createPack("Older capped turn");
  const manifest = path.join(directory, "packs", pack.id, "pack.json");
  const stored = JSON.parse(fs.readFileSync(manifest, "utf8"));
  stored.threads[0].usageByTurn = [
    {
      sessionId: null,
      turnId: "turn_old",
      partial: true,
      steps: Array.from({ length: 128 }, (_, stepIndex) => ({
        turnId: "turn_old",
        stepIndex,
        inputTokens: 5,
      })),
    },
  ];
  fs.writeFileSync(manifest, JSON.stringify(stored));
  recordThreadUsage(pack.id, pack.id, { turnId: "turn_old", stepIndex: 140, inputTokens: 5 });
  assert.equal(getPack(pack.id).threads![0]!.spend, undefined);
});
