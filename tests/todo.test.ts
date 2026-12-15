import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import planMemory from "../agent/memory/plan.ts";
import { chatMemoryScope } from "../agent/lib/chat-memory.ts";
import { withChatMemory } from "../agent/lib/chat-memory-store.ts";
import { noPlanRecall, plannedRecall, readPlan, readSavedPlan } from "../agent/lib/work-plan.ts";
import todo from "../agent/tools/todo.ts";
import { chatMemoryDirectory, createPack, createThread } from "../src/main/store.ts";
import { continuationMessage, resumeMessage } from "../src/shared/chat-continuation.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";

let directory: string;
let previous: string | undefined;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-todo-"));
  previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

const newThread = (packId: string) => createThread(packId, { kind: "pack" }).threads!.at(-1)!;

const plan = [
  { content: "Build the cart", priority: "high", status: "completed" },
  { content: "Fix the wheel contact", priority: "high", status: "in_progress" },
  { content: "Review the exported cart", priority: "medium", status: "pending" },
] as const;

/** A session of this thread, as Eve passes it to tools and memory. */
function session(packId: string, threadId: string) {
  return { session: { id: "s", auth: { current: { attributes: { packId, threadId } } } } } as never;
}

async function run(ctx: never, input: Parameters<typeof todo.execute>[0]) {
  const result = await todo.execute(input, ctx);
  assert.ok(result && "todos" in result, "todo returns a complete result, not a stream");
  return result;
}

/**
 * The plan memory's recall for a turn started by `input`; null when it recalls
 * nothing. `turn` is the Eve turn (`s:<id>`) and `history` whether the session
 * already holds earlier messages.
 */
const recall = (ctx: never, input?: string, turn?: string, history = false) => {
  const scope = chatMemoryScope(ctx)!;
  const handler = planMemory.provider.recall["turn.started"]!;
  const result = handler({
    session: { id: "s" },
    memory: { scope: { value: scope } },
    messages: history ? [{ role: "user", content: "earlier" }] : [],
    turn: {
      id: turn?.replace(/^s:/, "") ?? "next",
      input: input === undefined ? [] : [{ role: "user", content: input }],
    },
  } as never) as never as { messages: Array<{ id: string; content: string }> } | null;
  return result?.messages[0] ?? null;
};
/** The plan as recalled without an incoming message or turn. */
const standing = (ctx: never) => ({
  content: plannedRecall(chatMemoryScope(ctx)!) ?? noPlanRecall,
});

let counter = 0;
/**
 * A user message as the chat sends it, archived in the thread's memory as the hook
 * does. `turn` is its Eve turn (`s:<id>`); a steering message passes its turn's.
 */
async function userMessage(
  packId: string,
  threadId: string,
  text: string,
  archive = true,
  turn = `s:turn${counter}`,
) {
  const message = eveMessageBody("gpt-6-luna", text, [], {}).message[0] as { text: string };
  if (archive)
    await withChatMemory(chatMemoryDirectory(packId, threadId), (store) =>
      store.append({
        kind: "user",
        text: message.text,
        key: `s:${counter++}`,
        date: "2026-11-10T00:00:00.000Z",
        turn,
      }),
    );
  return message.text;
}

test("the tool's description is the same whatever the plan, so the prompt cache holds", async () => {
  const pack = createPack("Cart");
  const thread = newThread(pack.id);
  const before = todo.description;
  await run(session(pack.id, thread.id), { todos: [...plan] });
  assert.equal(todo.description, before);
  assert.doesNotMatch(todo.description, /Fix the wheel contact|on each step/);
});

test("the plan survives a new session and is read, counted and replaced as before", async () => {
  const pack = createPack("Cart");
  const thread = newThread(pack.id);
  const result = await run(session(pack.id, thread.id), { todos: [...plan] });
  assert.deepEqual(result.counts, {
    pending: 1,
    in_progress: 1,
    completed: 1,
    cancelled: 0,
    total: 3,
  });
  // CatKit starts a fresh Eve session after each turn; the plan is read from the thread.
  assert.deepEqual((await run(session(pack.id, thread.id), {})).todos, plan);
  const other = newThread(pack.id);
  assert.deepEqual((await run(session(pack.id, other.id), {})).todos, []);
  await run(session(pack.id, thread.id), { todos: [{ ...plan[2], status: "in_progress" }] });
  assert.equal((await run(session(pack.id, thread.id), {})).todos.length, 1);
});

test("an automatic follow-up or resume and a compaction recall an unfinished plan", async () => {
  const pack = createPack("Cart");
  const thread = newThread(pack.id);
  const ctx = session(pack.id, thread.id);
  await userMessage(pack.id, thread.id, "Build the cart");
  assert.equal(recall(ctx, continuationMessage([])), null, "no plan, nothing recalled");
  assert.match(standing(ctx).content, /No unfinished plan/);
  await run(ctx, { todos: [...plan] });
  for (const input of [continuationMessage([]), resumeMessage]) {
    const message = recall(ctx, input)!;
    assert.equal(message.id, "work-plan");
    assert.match(message.content, /Fix the wheel contact/);
    assert.match(message.content, /Review the exported cart/);
    assert.match(message.content, /1 in progress, 1 pending, 1 completed, 0 cancelled/);
    assert.doesNotMatch(message.content, /earlier request/);
  }
  assert.match(standing(ctx).content, /Fix the wheel contact/);
  // Finished, cancelled or cleared plans recall nothing.
  for (const status of ["completed", "cancelled"] as const) {
    await run(ctx, { todos: plan.map((item) => ({ ...item, status })) });
    assert.equal(recall(ctx, continuationMessage([])), null);
    assert.match(standing(ctx).content, /No unfinished plan/);
  }
  await run(ctx, { todos: [...plan] });
  await run(ctx, { todos: [] });
  assert.equal(recall(ctx, continuationMessage([])), null);
});

test("the next user message recalls a plan updated in the turn before, labelled with its request", async () => {
  const pack = createPack("Cart");
  const thread = newThread(pack.id);
  const ctx = session(pack.id, thread.id);
  await userMessage(pack.id, thread.id, "Build the cart with four wheels");
  await run(ctx, { todos: [...plan] });
  // The automatic follow-up is still the same user turn.
  assert.ok(recall(ctx, continuationMessage([])));
  // The new message may or may not be archived yet when memory recalls.
  for (const archive of [false, true]) {
    const next = await userMessage(pack.id, thread.id, "Carry on, and make it blue", archive);
    const message = recall(ctx, next)!;
    assert.match(
      message.content,
      /earlier request \("Build the cart with four wheels"\) on \d{4}-\d{2}-\d{2}/,
    );
    assert.match(message.content, /only if the latest user message continues that work/);
    assert.match(message.content, /Fix the wheel contact/);
  }
  // Updating it in this turn makes it this request's plan.
  await run(ctx, { todos: [...plan] });
  assert.doesNotMatch(standing(ctx).content, /earlier request/);
  const third = await userMessage(pack.id, thread.id, "And add a roof", false);
  // The label keeps the request that started the unfinished plan.
  assert.match(recall(ctx, third)!.content, /Build the cart with four wheels/);
});

test("a plan not updated during the turn before is expired and never comes back", async () => {
  const pack = createPack("Cart");
  const thread = newThread(pack.id);
  const ctx = session(pack.id, thread.id);
  await userMessage(pack.id, thread.id, "Build the cart");
  await run(ctx, { todos: [...plan] });
  // A stale plan, then an unrelated message: nothing is recalled.
  await userMessage(pack.id, thread.id, "Review the lantern");
  const unrelated = await userMessage(pack.id, thread.id, "Make a barrel", false);
  assert.equal(recall(ctx, unrelated), null);
  assert.equal(readPlan(chatMemoryScope(ctx)!).length, 0, "expired, not merely hidden");
  assert.equal(recall(ctx, continuationMessage([])), null);
  assert.equal(recall(ctx, resumeMessage), null);
  assert.equal((await run(ctx, {})).todos.length, 0);

  // One user turn that recalled a plan but never updated it: gone at the next message.
  await userMessage(pack.id, thread.id, "Build the cart again");
  await run(ctx, { todos: [...plan] });
  const second = await userMessage(pack.id, thread.id, "Continue");
  assert.ok(recall(ctx, second), "recalled for the message right after");
  const third = await userMessage(pack.id, thread.id, "Continue again", false);
  assert.equal(recall(ctx, third), null);
  assert.equal(readPlan(chatMemoryScope(ctx)!).length, 0);

  // A plan saved without a readable user message is never carried to a new one.
  const other = session(pack.id, newThread(pack.id).id);
  await run(other, { todos: [...plan] });
  assert.equal(recall(other, await userMessage(pack.id, thread.id, "Hello", false)), null);
});

test("a large plan has a bounded recall, with the current task first and full reads intact", async () => {
  const pack = createPack("Cart");
  const thread = newThread(pack.id);
  const ctx = session(pack.id, thread.id);
  await userMessage(pack.id, thread.id, "Build the cart");
  const todos = [
    ...Array.from({ length: 99 }, (_, index) => ({
      content: `${index}: ${"Long milestone ".repeat(30)}`,
      priority: "low" as const,
      status: "pending" as const,
    })),
    { ...plan[1] },
  ];
  await run(ctx, { todos });
  const { content } = recall(ctx, continuationMessage([]))!;
  assert.ok(content.length < 10_000);
  assert.match(content, /Plan shortened here/);
  assert.ok(content.indexOf(plan[1].content) < content.indexOf("0: Long milestone"));
  assert.deepEqual((await run(ctx, {})).todos, todos);
});

test("a steering message joins its turn, so the plan stays that request's plan", async () => {
  const pack = createPack("Props");
  const thread = newThread(pack.id);
  const ctx = session(pack.id, thread.id);
  await userMessage(pack.id, thread.id, "Build six props", true, "s:first");
  await run(ctx, { todos: [...plan] });
  await userMessage(pack.id, thread.id, "Use oak instead", true, "s:first");
  // The automatic follow-up of the same turn: no earlier-request label.
  const followUp = recall(ctx, continuationMessage([]), "s:follow")!;
  assert.doesNotMatch(followUp.content, /earlier request/);
  assert.equal(readSavedPlan(chatMemoryScope(ctx)!)!.userTurn, "s:first");
  // Updating it after the steer is still the same turn.
  await run(ctx, { todos: [...plan] });
  assert.equal(readSavedPlan(chatMemoryScope(ctx)!)!.userTurn, "s:first");
  assert.doesNotMatch(standing(ctx).content, /earlier request/);
  // The next message recalls it as the earlier request's plan instead of deleting it.
  const next = await userMessage(pack.id, thread.id, "Continue", true, "s:second");
  const message = recall(ctx, next, "s:second")!;
  assert.match(message.content, /earlier request \("Build six props"\)/);
  assert.equal(readPlan(chatMemoryScope(ctx)!).length, 3);
});

test("a re-run of the turn-start recall gives the same answer and keeps the plan", async () => {
  const pack = createPack("Cart");
  const thread = newThread(pack.id);
  const ctx = session(pack.id, thread.id);
  await userMessage(pack.id, thread.id, "Build the cart", true, "s:first");
  await run(ctx, { todos: [...plan] });
  const next = await userMessage(pack.id, thread.id, "Carry on", true, "s:second");
  const first = recall(ctx, next, "s:second")!;
  assert.match(first.content, /earlier request/);
  assert.deepEqual(recall(ctx, next, "s:second"), first);
  // todo saves the plan in this turn; a re-run after a restart must not delete it.
  await run(ctx, { todos: [...plan] });
  for (let attempt = 0; attempt < 2; attempt++) {
    const rerun = recall(ctx, next, "s:second")!;
    assert.ok(rerun, "the plan saved in this turn is current");
    assert.doesNotMatch(rerun.content, /earlier request/);
  }
  assert.equal(readPlan(chatMemoryScope(ctx)!).length, 3);
});

test("a later turn of a session replaces an earlier recalled plan; a first turn says nothing", async () => {
  const pack = createPack("Cart");
  const thread = newThread(pack.id);
  const ctx = session(pack.id, thread.id);
  await userMessage(pack.id, thread.id, "Build the cart", true, "s:first");
  await run(ctx, { todos: [...plan] });
  assert.ok(recall(ctx, continuationMessage([]), "s:follow"));
  // No plan left on a later turn of the same session: the earlier record is superseded.
  await run(ctx, { todos: plan.map((item) => ({ ...item, status: "completed" as const })) });
  const placeholder = recall(ctx, continuationMessage([]), "s:later", true)!;
  assert.equal(placeholder.id, "work-plan");
  assert.match(placeholder.content, /No unfinished plan/);
  // An expired plan is cleared and superseded too.
  await run(ctx, { todos: [...plan] });
  await userMessage(pack.id, thread.id, "Review the lantern", true, "s:review");
  const unrelated = await userMessage(pack.id, thread.id, "Make a barrel", true, "s:barrel");
  assert.match(recall(ctx, unrelated, "s:barrel", true)!.content, /No unfinished plan/);
  assert.equal(recall(ctx, unrelated, "s:barrel", false), null, "a fresh session has none");
});

test("the plan keeps its original request while unfinished, and the date is local", async () => {
  const pack = createPack("Cart");
  const thread = newThread(pack.id);
  const ctx = session(pack.id, thread.id);
  const saved = () => readSavedPlan(chatMemoryScope(ctx)!)!;
  await userMessage(pack.id, thread.id, "Build the cart", true, "s:first");
  await run(ctx, { todos: [...plan] });
  await userMessage(pack.id, thread.id, "Continue", true, "s:second");
  await run(ctx, { todos: [...plan] });
  assert.equal(saved().request, "Build the cart");
  assert.equal(saved().userTurn, "s:second");
  const message = recall(
    ctx,
    await userMessage(pack.id, thread.id, "Again", false, "s:third"),
    "s:third",
  )!;
  const local = new Date(saved().updatedAt).toLocaleDateString("en-CA");
  assert.ok(message.content.includes(`on ${local}.`));
  // A finished plan makes the next one a new plan with the current request.
  await run(ctx, { todos: plan.map((item) => ({ ...item, status: "completed" as const })) });
  await userMessage(pack.id, thread.id, "Build a lantern", true, "s:fourth");
  await run(ctx, { todos: [...plan] });
  assert.equal(saved().request, "Build a lantern");
});
