import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pack } from "../src/shared/pack.ts";
import { blenderWaitLabel } from "../src/renderer/chat-failure.ts";
import { attentionNotification } from "../src/renderer/desktop-notifications.ts";
import {
  conversationDetail,
  conversationDetailParts,
  conversationKey,
  createRegistry,
  mostUrgent,
  playgroundRoute,
  runnerReport,
  type AttentionEvent,
  type RunnerReport,
} from "../src/renderer/conversation-registry.ts";

const packId = "11111111-1111-4111-8111-111111111111";
const otherPackId = "22222222-2222-4222-8222-222222222222";
const golems = "33333333-3333-4333-8333-333333333333";
const props = "44444444-4444-4444-8444-444444444444";

function pack(id: string, threads: Array<{ id: string; title: string; sessionId?: string }>): Pack {
  return {
    id,
    name: id === packId ? "Stone Golems" : "Chess",
    threads: threads.map((thread) => ({
      id: thread.id,
      title: thread.title,
      scope: { kind: "pack" },
      createdAt: "",
      updatedAt: "",
      sessionId: thread.sessionId ?? null,
      chat: [],
    })),
  } as unknown as Pack;
}

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

function setup(seen?: () => boolean) {
  const storage = memoryStorage();
  const packs = new Map([
    [
      packId,
      pack(packId, [
        { id: golems, title: "Golems", sessionId: "wrun_golems" },
        { id: props, title: "Magic props" },
      ]),
    ],
    [otherPackId, pack(otherPackId, [{ id: otherPackId, title: "Original chat" }])],
  ]);
  const registry = createRegistry({
    getPack: async (id) => packs.get(id)!,
    storage: () => storage,
    ...(seen && { seen }),
  });
  const events: AttentionEvent[] = [];
  registry.onAttention((event) => events.push(event));
  return { registry, storage, events };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const report = (state: RunnerReport["state"], extra: Partial<RunnerReport> = {}): RunnerReport => ({
  state,
  approvals: 0,
  keepAlive: state === "running" || state === "approval",
  title: "Golems",
  ...extra,
});

test("each conversation's runner API goes only to the panel showing it", async () => {
  const { registry } = setup();
  const hide = registry.show(packId, golems);
  await settle();
  const golemKey = conversationKey(packId, golems);
  const propsKey = conversationKey(packId, props);
  let golemUpdates = 0;
  let propsUpdates = 0;
  registry.subscribeApi(golemKey, () => (golemUpdates += 1));
  registry.subscribeApi(propsKey, () => (propsUpdates += 1));
  registry.publish(golemKey, { name: "golem runner" }, report("running"));
  registry.publish(golemKey, { name: "golem runner" }, report("running"));
  assert.deepEqual(registry.api(golemKey), { name: "golem runner" });
  assert.equal(registry.api(propsKey), null);
  // Panels hear after the commit, once a tick, never inside a runner's render.
  assert.equal(golemUpdates, 0);
  await settle();
  assert.equal(golemUpdates, 1);
  assert.equal(propsUpdates, 0);
  // Switching to Magic props leaves the golems running.
  hide();
  registry.show(packId, props);
  await settle();
  registry.publish(propsKey, { name: "props runner" }, report("idle", { title: "Magic props" }));
  await settle();
  assert.deepEqual(
    registry.live().map((item) => item.threadId),
    [golems, props],
  );
  assert.deepEqual(registry.api(golemKey), { name: "golem runner" });
  assert.equal(propsUpdates, 1);
});

test("a runner starts from the session its thread has saved", async () => {
  const { registry } = setup();
  registry.show(packId, golems);
  await settle();
  assert.equal(registry.live()[0]!.sessionId, "wrun_golems");
  assert.equal(registry.live()[0]!.packName, "Stone Golems");
});

test("an approval in a background conversation asks for attention; the visible one does not", async () => {
  const { registry, events } = setup();
  const hide = registry.show(packId, golems);
  await settle();
  const golemKey = conversationKey(packId, golems);
  registry.publish(golemKey, {}, report("running"));
  registry.publish(golemKey, {}, report("approval", { approvals: 1 }));
  // The user is looking at it: the approval card is in front of them.
  assert.equal(events.length, 0);
  // Answered before the user leaves, so leaving asks nothing.
  registry.publish(golemKey, {}, report("running"));
  hide();
  registry.show(otherPackId, otherPackId);
  await settle();
  assert.equal(events.length, 0);
  registry.publish(golemKey, {}, report("approval", { approvals: 1 }));
  assert.equal(events.length, 1);
  assert.equal(events[0]!.kind, "approval");
  assert.equal(events[0]!.status.threadId, golems);
  assert.equal(events[0]!.status.packId, packId);
  // The same approval publishing again doesn't ask twice.
  registry.publish(golemKey, {}, report("approval", { approvals: 1 }));
  assert.equal(events.length, 1);
  const status = registry.statuses().find((item) => item.threadId === golems)!;
  assert.equal(status.state, "approval");
  assert.equal(status.approvals, 1);
});

test("a background conversation that settles is released and marked finished until opened", async () => {
  const { registry, events } = setup();
  const hide = registry.show(packId, golems);
  await settle();
  const golemKey = conversationKey(packId, golems);
  registry.publish(golemKey, {}, report("running"));
  hide();
  registry.publish(golemKey, {}, report("idle"));
  await settle();
  assert.equal(registry.live().length, 0, "the settled runner was released");
  assert.equal(events.at(-1)!.kind, "finished");
  assert.equal(registry.statuses()[0]!.state, "finished");
  registry.show(packId, golems);
  await settle();
  assert.equal(
    registry.statuses().some((item) => item.state === "finished"),
    false,
    "opening it clears the mark",
  );
});

test("an idle conversation no longer shown is released at once", async () => {
  const { registry } = setup();
  const hide = registry.show(packId, props);
  await settle();
  registry.publish(conversationKey(packId, props), {}, report("idle", { title: "Magic props" }));
  hide();
  await settle();
  assert.equal(registry.live().length, 0);
});

test("conversations working when CatKit closes get runners again on the next launch", async () => {
  const first = setup();
  first.registry.show(packId, golems);
  await settle();
  first.registry.publish(conversationKey(packId, golems), {}, report("running"));
  first.registry.show(otherPackId, otherPackId);
  await settle();
  first.registry.publish(
    conversationKey(otherPackId, otherPackId),
    {},
    report("idle", { title: "Original chat" }),
  );
  const saved = JSON.parse(first.storage.items.get("catkit.running-conversations")!);
  assert.deepEqual(saved, [{ packId, threadId: golems }]);

  // A new launch, with the same browser storage.
  const storage = first.storage;
  const relaunched = createRegistry({
    getPack: async (id) =>
      id === packId
        ? pack(packId, [{ id: golems, title: "Golems", sessionId: "wrun_golems" }])
        : pack(otherPackId, []),
    storage: () => storage,
  });
  await relaunched.restore();
  assert.deepEqual(
    relaunched.live().map((item) => [item.threadId, item.sessionId]),
    [[golems, "wrun_golems"]],
  );
  // Once it settles, nothing is left to resume.
  relaunched.publish(conversationKey(packId, golems), {}, report("idle"));
  await settle();
  assert.equal(storage.items.has("catkit.running-conversations"), false);
  assert.equal(relaunched.live().length, 0);
});

test("runner reports: working, approvals and queued messages keep a runner alive", () => {
  const base = {
    title: "Golems",
    agent: { status: "ready", pending: [] as unknown[] },
    working: false,
    failed: false,
    queue: { queued: [] as unknown[], held: false },
  };
  assert.deepEqual(runnerReport(base), {
    state: "idle",
    approvals: 0,
    keepAlive: false,
    title: "Golems",
  });
  assert.equal(runnerReport({ ...base, working: true }).state, "running");
  const waiting = runnerReport({ ...base, agent: { status: "ready", pending: [{}] } });
  assert.equal(waiting.state, "approval");
  assert.equal(waiting.keepAlive, true);
  assert.equal(runnerReport({ ...base, queue: { queued: [{}], held: false } }).keepAlive, true);
  // A held queue waits for the user's Resume, so the runner can go.
  assert.equal(runnerReport({ ...base, queue: { queued: [{}], held: true } }).keepAlive, false);
  assert.equal(runnerReport({ ...base, failed: true }).state, "failed");
});

test("viewport requests from background conversations render offscreen", () => {
  const visible = conversationKey(packId, golems);
  assert.equal(playgroundRoute({ packId, threadId: golems }, packId, visible), "studio");
  assert.equal(playgroundRoute({ packId, threadId: props }, packId, visible), "offscreen");
  assert.equal(
    playgroundRoute({ packId: otherPackId, threadId: otherPackId }, packId, visible),
    "offscreen",
  );
  // Claude Code has no conversation and drives the open pack's viewport.
  assert.equal(playgroundRoute({ packId }, packId, visible), "studio");
  assert.equal(playgroundRoute({ packId }, null, null), "offscreen");
});

test("the most urgent state wins a pack's badge", () => {
  assert.equal(mostUrgent(["running", "approval", "finished"]), "approval");
  assert.equal(mostUrgent(["finished", "running"]), "running");
  assert.equal(mostUrgent(["idle"]), null);
});

test("leaving a conversation that already waits for approval asks again from the background", async () => {
  const { registry, events } = setup();
  const hide = registry.show(packId, golems);
  await settle();
  const golemKey = conversationKey(packId, golems);
  registry.publish(golemKey, {}, report("approval", { approvals: 1 }));
  assert.equal(events.length, 0, "the card is in front of the user");
  // Switching packs unmounts the panel.
  hide();
  assert.equal(events.length, 1);
  assert.equal(events[0]!.kind, "approval");
  assert.equal(events[0]!.status.threadId, golems);
  // Switching conversations directly asks too.
  registry.show(packId, golems);
  await settle();
  registry.show(packId, props);
  assert.equal(events.length, 2);
});

test("dismissing a finished mark clears it", async () => {
  const { registry } = setup();
  const hide = registry.show(packId, golems);
  await settle();
  const golemKey = conversationKey(packId, golems);
  registry.publish(golemKey, {}, report("running"));
  hide();
  registry.publish(golemKey, {}, report("idle"));
  await settle();
  assert.equal(registry.statuses()[0]!.state, "finished");
  registry.unflag(golemKey);
  assert.equal(registry.statuses().length, 0);
});

test("each conversation reports its model, effort and cost, and the status bar follows them", async () => {
  const { registry } = setup();
  registry.show(packId, golems);
  await settle();
  const runner = {
    title: "Golems",
    agent: { status: "ready", pending: [] as unknown[] },
    working: true,
    failed: false,
    queue: { queued: [] as unknown[], held: false },
    model: "gpt-6.1-terra",
    reasoning: "xhigh" as const,
    spend: {
      models: {
        "gpt-6.1-terra": { steps: 3, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
      },
      images: { count: 1, usd: 0.25, callIds: [] },
    },
  };
  const key = conversationKey(packId, golems);
  registry.publish(key, {}, runnerReport(runner));
  const detail = registry.statuses()[0]!.detail!;
  assert.equal(conversationDetail(detail), "GPT-6.1 Terra · Extra high effort · $0.25");

  // More spend is a new status, though nothing else changed.
  const spend = { ...runner.spend, images: { count: 2, usd: 0.5, callIds: [] } };
  registry.publish(key, {}, runnerReport({ ...runner, spend }));
  assert.equal(registry.statuses()[0]!.detail!.cost.usd, 0.5);
});

test("a conversation's detail: effort only where the picker sets it, plan use at API prices", () => {
  assert.equal(
    conversationDetail({ model: "claude-opus-5-5", reasoning: null, cost: { usd: 1.234 } }),
    "Claude Opus 5.5 · High effort · $1.23",
  );
  // OpenCode Go models keep their own effort.
  assert.equal(
    conversationDetail({ model: "opencode-go/kimi-k3", reasoning: "low", cost: {} }),
    "Kimi K3",
  );
  // Effort unknown, and only plan-billed use.
  assert.equal(
    conversationDetail({ model: "gpt-6-luna", cost: { planUsd: 2 } }),
    "GPT-6 Luna · ≈ $2.00 on plan",
  );
  assert.equal(
    conversationDetail({ model: "gpt-6-luna", cost: { planUsd: 0.004 } }),
    "GPT-6 Luna · <$0.01 on plan",
  );
  // The provider, for its logo, also from a model ID as Eve reports it.
  assert.deepEqual(conversationDetailParts({ model: "anthropic/claude-opus-5.5", cost: {} }), {
    provider: "anthropic",
    model: "Claude Opus 5.5",
  });
});

test("the visible conversation needs attention while CatKit is behind another window", async () => {
  let focused = false;
  const { registry, events } = setup(() => focused);
  registry.show(packId, golems);
  await settle();
  const key = conversationKey(packId, golems);
  registry.publish(key, {}, report("running"));
  registry.publish(key, {}, report("approval", { approvals: 1 }));
  assert.deepEqual(
    events.map((event) => event.kind),
    ["approval"],
  );
  registry.publish(key, {}, report("idle", { keepAlive: false }));
  assert.equal(events.at(-1)!.kind, "finished");
  assert.equal(registry.statuses()[0]!.state, "finished");
  // Coming back sees it: the mark clears without opening anything.
  registry.windowFocused();
  assert.equal(registry.statuses()[0]!.state, "idle");
  // Focused, the visible conversation is looked at, so nothing is raised.
  focused = true;
  const count = events.length;
  registry.publish(key, {}, report("running"));
  registry.publish(key, {}, report("idle", { keepAlive: false }));
  assert.equal(events.length, count);
});

test("a desktop notification names the conversation, what happened and the pack", () => {
  const status = {
    packId,
    threadId: golems,
    packName: "Stone Golems",
    title: "Golems",
    state: "approval" as const,
    approvals: 1,
  };
  assert.deepEqual(attentionNotification({ kind: "approval", status }), {
    title: "Golems",
    body: "Needs your approval · Stone Golems",
    tag: `catkit:${packId}:${golems}`,
  });
  assert.equal(attentionNotification({ kind: "failed", status }).body, "Failed · Stone Golems");
  assert.equal(
    attentionNotification({ kind: "finished", status }).tag,
    attentionNotification({ kind: "approval", status }).tag,
  );
});

test("a conversation queued for Blender says so, and what it waits for", () => {
  assert.equal(
    blenderWaitLabel({ ahead: 1, label: "Golem build" }),
    "Waiting for Blender · 1 job ahead (Golem build)",
  );
  assert.equal(blenderWaitLabel({ ahead: 2 }), "Waiting for Blender · 2 jobs ahead");
  const base = {
    title: "Golems",
    agent: { status: "streaming", pending: [] as unknown[] },
    working: true,
    failed: false,
    queue: { queued: [] as unknown[], held: false },
  };
  assert.equal(runnerReport(base).blenderWait, undefined);
  const waiting = runnerReport({
    ...base,
    agent: { ...base.agent, blenderWait: { ahead: 1, label: "Golem build" } },
  });
  assert.equal(waiting.state, "running");
  assert.deepEqual(waiting.blenderWait, { ahead: 1, label: "Golem build" });
});

test("a conversation replaying its session isn't finished or failed when the replay ends", async () => {
  const { registry, events } = setup(() => false);
  registry.show(packId, golems);
  await settle();
  const key = conversationKey(packId, golems);
  const replaying = report("running", { resuming: true });
  registry.publish(key, {}, replaying);
  registry.publish(key, {}, report("idle", { keepAlive: false }));
  registry.publish(key, {}, replaying);
  registry.publish(key, {}, report("failed", { keepAlive: false }));
  assert.equal(events.length, 0);
  // A turn that carries on live after the restore does finish, and fail.
  registry.publish(key, {}, replaying);
  registry.publish(key, {}, report("running"));
  registry.publish(key, {}, report("idle", { keepAlive: false }));
  assert.deepEqual(
    events.map((event) => event.kind),
    ["finished"],
  );
  registry.publish(key, {}, report("running"));
  registry.publish(key, {}, report("failed", { keepAlive: false }));
  assert.equal(events.at(-1)!.kind, "failed");
  // A runner reports resuming while its session replays.
  const runner = {
    title: "Golems",
    agent: { status: "resuming", pending: [] as unknown[] },
    working: true,
    failed: false,
    queue: { queued: [] as unknown[], held: false },
  };
  assert.equal(runnerReport(runner).state, "running");
  assert.equal(runnerReport(runner).resuming, true);
  assert.equal(
    runnerReport({ ...runner, agent: { ...runner.agent, status: "streaming" } }).resuming,
    undefined,
  );
});
