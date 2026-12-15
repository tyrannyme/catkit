import assert from "node:assert/strict";
import { test } from "node:test";
import {
  drainDecision,
  emptyQueue,
  followUpAllowed,
  loadQueue,
  queueReducer,
  queueStorageKey,
  saveQueue,
  waitLabel,
  type MessageQueue,
  type QueueAction,
  type QueuedMessage,
  type TurnState,
} from "../src/renderer/message-queue.ts";
import { modelCitation, quoteCitation } from "../src/renderer/citations.ts";

const message = (id: string, text = id): QueuedMessage => ({ id, text });
const apply = (...actions: QueueAction[]) => actions.reduce(queueReducer, emptyQueue);
const ids = (items: QueuedMessage[]) => items.map((item) => item.id);
const ready: TurnState = {
  status: "ready",
  pendingInputs: 0,
  failed: false,
  busy: false,
  offline: false,
  editingId: null,
};

test("messages queue in order and edits keep their place", () => {
  const queue = apply(
    { type: "add", item: message("a") },
    { type: "add", item: message("b") },
    { type: "add", item: message("c") },
    { type: "edit", id: "b", text: "better b" },
    { type: "remove", id: "a" },
  );
  assert.deepEqual(ids(queue.queued), ["b", "c"]);
  assert.equal(queue.queued[0]!.text, "better b");
});

test("moving reorders within a list and clamps to its ends", () => {
  const start = apply(
    { type: "add", item: message("a") },
    { type: "add", item: message("b") },
    { type: "add", item: message("c") },
  );
  assert.deepEqual(ids(queueReducer(start, { type: "move", id: "c", index: 0 }).queued), [
    "c",
    "a",
    "b",
  ]);
  assert.deepEqual(ids(queueReducer(start, { type: "move", id: "a", index: 9 }).queued), [
    "b",
    "c",
    "a",
  ]);
  assert.equal(queueReducer(start, { type: "move", id: "missing", index: 0 }), start);
});

test("the stash keeps messages aside until they are queued again", () => {
  const stashed = apply(
    { type: "add", item: message("a") },
    { type: "add", item: message("b") },
    { type: "transfer", id: "a", to: "stash" },
    { type: "add", item: message("draft"), to: "stash" },
  );
  assert.deepEqual(ids(stashed.queued), ["b"]);
  assert.deepEqual(ids(stashed.stash), ["a", "draft"]);
  const requeued = queueReducer(stashed, { type: "transfer", id: "a", to: "queued" });
  assert.deepEqual(ids(requeued.queued), ["b", "a"]);
  assert.deepEqual(ids(requeued.stash), ["draft"]);
  // Stashed messages never send.
  assert.deepEqual(drainDecision({ ...stashed, queued: [] }, ready), { kind: "empty" });
});

test("a finished turn sends the first queued message, one at a time", () => {
  const queue = apply({ type: "add", item: message("a") }, { type: "add", item: message("b") });
  assert.deepEqual(drainDecision(queue, ready), { kind: "send", item: queue.queued[0] });
  assert.deepEqual(drainDecision(queue, { ...ready, status: "streaming" }), {
    kind: "wait",
    reason: "working",
  });
  assert.deepEqual(drainDecision(queue, { ...ready, busy: true }), {
    kind: "wait",
    reason: "working",
  });
  // The sender takes the head; the next decision waits for that turn.
  const rest = queueReducer(queue, { type: "remove", id: "a" });
  assert.deepEqual(drainDecision(rest, { ...ready, status: "streaming" }), {
    kind: "wait",
    reason: "working",
  });
  assert.deepEqual(drainDecision(rest, ready), { kind: "send", item: rest.queued[0] });
});

test("an open approval holds the queue until it is answered", () => {
  const queue = apply({ type: "add", item: message("a") });
  assert.deepEqual(drainDecision(queue, { ...ready, pendingInputs: 1 }), {
    kind: "wait",
    reason: "approval",
  });
});

test("a stopped or failed turn holds the queue until the user resumes", () => {
  const queue = apply({ type: "add", item: message("a") }, { type: "hold" });
  assert.deepEqual(drainDecision(queue, ready), { kind: "wait", reason: "held" });
  assert.deepEqual(drainDecision(queueReducer(queue, { type: "resume" }), ready), {
    kind: "send",
    item: queue.queued[0],
  });
  const failed = apply({ type: "add", item: message("a") });
  assert.deepEqual(drainDecision(failed, { ...ready, failed: true }), {
    kind: "wait",
    reason: "failed",
  });
});

test("a failed send goes back to the front and holds", () => {
  const queue = apply({ type: "add", item: message("a") }, { type: "add", item: message("b") });
  const taken = queueReducer(queue, { type: "remove", id: "a" });
  const restored = queueReducer(taken, { type: "restore", item: message("a"), hold: true });
  assert.deepEqual(ids(restored.queued), ["a", "b"]);
  assert.equal(restored.held, true);
});

test("holding needs queued messages, and removing the last one releases it", () => {
  assert.equal(queueReducer(emptyQueue, { type: "hold" }), emptyQueue);
  const held = apply({ type: "add", item: message("a") }, { type: "hold" });
  assert.equal(queueReducer(held, { type: "remove", id: "a" }).held, false);
});

test("the message being edited is not sent mid-edit", () => {
  const queue = apply({ type: "add", item: message("a") }, { type: "add", item: message("b") });
  assert.deepEqual(drainDecision(queue, { ...ready, editingId: "a" }), {
    kind: "wait",
    reason: "editing",
  });
  assert.equal(drainDecision(queue, { ...ready, editingId: "b" }).kind, "send");
});

test("an unreachable agent waits rather than failing the send", () => {
  const queue = apply({ type: "add", item: message("a") });
  assert.deepEqual(drainDecision(queue, { ...ready, offline: true }), {
    kind: "wait",
    reason: "offline",
  });
});

test("queued messages take priority over the automatic follow-up", () => {
  assert.equal(followUpAllowed(emptyQueue), true);
  assert.equal(followUpAllowed(apply({ type: "add", item: message("a") })), false);
  // Stashed messages are not waiting to send, so they don't block it.
  assert.equal(followUpAllowed(apply({ type: "add", item: message("a"), to: "stash" })), true);
});

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

test("the queue persists per thread and clears its key when empty", () => {
  const storage = memoryStorage();
  const key = queueStorageKey("pack", "thread");
  assert.notEqual(key, queueStorageKey("pack", "other"));
  const annotated: QueuedMessage = {
    id: "b",
    text: "",
    annotation: { path: "annotations/x.png", marks: 2, context: { kind: "scene" } },
  };
  const pasted: QueuedMessage = { id: "c", text: "", images: ["chat-images/x.png"] };
  const queue: MessageQueue = {
    queued: [message("a"), annotated, pasted],
    stash: [message("s")],
    held: true,
  };
  saveQueue(storage, key, queue);
  assert.deepEqual(loadQueue(storage, key), queue);
  saveQueue(storage, key, emptyQueue);
  assert.equal(storage.values.has(key), false);
  assert.deepEqual(loadQueue(storage, key), emptyQueue);
});

test("queued messages keep their citations through edits, moves and reloads", () => {
  const citations = [
    modelCitation("c1", ["Lantern", "Crate"], "match these"),
    quoteCitation("q1", "Both use the shared palette.", "They don't"),
  ];
  const cited: QueuedMessage = { id: "a", text: "first draft", citations };
  let queue = apply(
    { type: "add", item: cited },
    { type: "edit", id: "a", text: "" },
    { type: "transfer", id: "a", to: "stash" },
    { type: "transfer", id: "a", to: "queued" },
  );
  assert.deepEqual(queue.queued, [{ id: "a", text: "", citations }]);
  queue = queueReducer(queueReducer(queue, { type: "remove", id: "a" }), {
    type: "restore",
    item: queue.queued[0]!,
    hold: true,
  });
  assert.deepEqual(queue.queued[0]!.citations, citations);

  // A message with only citations is still worth sending after a reload.
  const storage = memoryStorage();
  saveQueue(storage, "key", queue);
  assert.deepEqual(loadQueue(storage, "key"), queue);
  storage.setItem(
    "bad",
    JSON.stringify({ queued: [{ id: "b", text: "", citations: [{ id: "c", kind: "models" }] }] }),
  );
  assert.deepEqual(loadQueue(storage, "bad"), emptyQueue);
});

test("unreadable saved queues load as empty and drop invalid entries", () => {
  const storage = memoryStorage();
  storage.setItem("broken", "{not json");
  assert.deepEqual(loadQueue(storage, "broken"), emptyQueue);
  storage.setItem(
    "mixed",
    JSON.stringify({
      queued: [{ id: "a", text: "keep" }, { id: 3 }, { id: "blank", text: "  " }, null],
      held: true,
    }),
  );
  assert.deepEqual(loadQueue(storage, "mixed"), {
    queued: [{ id: "a", text: "keep" }],
    stash: [],
    held: true,
  });
});

test("a message being sent stays queued until Eve reports receiving it", () => {
  const sending = apply(
    { type: "add", item: message("a") },
    { type: "add", item: message("b") },
    { type: "sending", id: "a" },
  );
  assert.deepEqual(ids(sending.queued), ["a", "b"]);
  assert.equal(sending.queued[0]!.sending, true);
  // It is not taken a second time, even with the turn ready.
  assert.deepEqual(drainDecision(sending, ready), { kind: "wait", reason: "sending" });
  assert.equal(waitLabel("sending"), "Sending…");

  const received = queueReducer(sending, { type: "received", id: "a" });
  assert.deepEqual(ids(received.queued), ["b"]);
  assert.equal(drainDecision(received, ready).kind, "send");
  // A message Eve reports that isn't queued here changes nothing.
  assert.equal(queueReducer(received, { type: "received", id: "elsewhere" }), received);
});

test("a send that fails puts the message back first, held and unmarked", () => {
  const item = message("a");
  const failed = apply(
    { type: "add", item },
    { type: "add", item: message("b") },
    { type: "sending", id: "a" },
    { type: "restore", item, hold: true },
  );
  assert.deepEqual(ids(failed.queued), ["a", "b"]);
  assert.equal(failed.queued[0]!.sending, undefined);
  assert.equal(failed.held, true);
});

test("a send cut off by a restart comes back held, labelled as maybe sent, and never auto-sent", () => {
  const storage = new Map<string, string>();
  const key = queueStorageKey("pack", "thread");
  const queue = apply(
    { type: "add", item: message("a", "build the tower") },
    { type: "add", item: message("b") },
    { type: "sending", id: "a" },
  );
  saveQueue(
    { setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
    key,
    queue,
  );

  const loaded = loadQueue({ getItem: (k) => storage.get(k) ?? null }, key);
  assert.deepEqual(ids(loaded.queued), ["a", "b"]);
  assert.equal(loaded.queued[0]!.maybeSent, true);
  assert.equal(loaded.queued[0]!.sending, undefined);
  assert.equal(loaded.queued[1]!.maybeSent, undefined);
  assert.deepEqual(drainDecision(loaded, ready), { kind: "wait", reason: "maybe-sent" });
  assert.match(waitLabel("maybe-sent"), /may already have been sent/);

  // Eve's replay of the message it did get takes it off the queue, and the rest go on.
  const replayed = queueReducer(loaded, { type: "received", id: "a" });
  assert.deepEqual(ids(replayed.queued), ["b"]);
  assert.equal(drainDecision(replayed, ready).kind, "send");
  // Otherwise the user decides: Resume sends it again, marked as sending anew.
  const resumed = queueReducer(queueReducer(loaded, { type: "resume" }), {
    type: "sending",
    id: "a",
  });
  assert.equal(resumed.queued[0]!.sending, true);
  assert.equal(resumed.queued[0]!.maybeSent, undefined);
  // Or removes it, which also ends the hold when nothing else waits.
  const removed = apply({ type: "restore", item: loaded.queued[0]!, hold: true });
  assert.equal(queueReducer(removed, { type: "remove", id: "a" }).held, false);
});

test("a message that only reached its send before a crash reads back like any other", () => {
  const key = queueStorageKey("pack", "thread");
  const items: Record<string, string> = {};
  const storage = {
    setItem: (k: string, v: string) => void (items[k] = v),
    removeItem: (k: string) => void delete items[k],
    getItem: (k: string) => items[k] ?? null,
  };
  saveQueue(storage, key, apply({ type: "add", item: message("a") }));
  const loaded = loadQueue(storage, key);
  assert.equal(loaded.held, false);
  assert.equal(drainDecision(loaded, ready).kind, "send");
});

test("a send Eve accepted but never confirmed before a reset is kept, as maybe sent", () => {
  const queue = apply(
    { type: "add", item: message("a") },
    { type: "add", item: message("b") },
    { type: "sending", id: "a" },
    { type: "maybe-sent", id: "a" },
  );
  assert.deepEqual(ids(queue.queued), ["a", "b"]);
  assert.equal(queue.queued[0]!.sending, undefined);
  assert.equal(queue.queued[0]!.maybeSent, true);
  assert.equal(queue.held, false);
  assert.deepEqual(drainDecision(queue, ready), { kind: "wait", reason: "maybe-sent" });
  // Its echo arriving late lets the rest go on by themselves.
  assert.equal(
    drainDecision(queueReducer(queue, { type: "received", id: "a" }), ready).kind,
    "send",
  );
  // Resume sends it again.
  const resumed = queueReducer(queue, { type: "resume" });
  assert.equal(resumed.queued[0]!.maybeSent, undefined);
  assert.equal(drainDecision(resumed, ready).kind, "send");
});

test("a queue the user held stays held after an uncertain message is echoed", () => {
  const queue = apply(
    { type: "add", item: message("a") },
    { type: "add", item: message("b") },
    { type: "sending", id: "a" },
    { type: "maybe-sent", id: "a" },
    { type: "hold" },
  );
  const echoed = queueReducer(queue, { type: "received", id: "a" });
  assert.equal(echoed.held, true);
  assert.deepEqual(drainDecision(echoed, ready), { kind: "wait", reason: "held" });
});
