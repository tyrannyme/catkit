import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createFlushScheduler } from "../src/renderer/stream-flush.ts";
import {
  createStreamPosition,
  repeatsToolInput,
  replayedEvent,
  updateToolMessages,
  type ChatMessage,
} from "../src/renderer/eve-chat-state.ts";

function scheduler() {
  mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 0;
  let flushes = 0;
  const flusher = createFlushScheduler(() => (flushes += 1), {
    quietMs: 100,
    maxWaitMs: 1000,
    now: () => clock,
  });
  const advance = (ms: number) => {
    clock += ms;
    mock.timers.tick(ms);
  };
  return { flusher, advance, flushes: () => flushes };
}

test("live stream changes flush at once", (t) => {
  t.after(() => mock.timers.reset());
  const { flusher, flushes } = scheduler();
  flusher.schedule(false);
  flusher.schedule(false);
  assert.equal(flushes(), 2);
});

test("a replay flushes once it goes quiet, not once per chunk", (t) => {
  t.after(() => mock.timers.reset());
  const { flusher, advance, flushes } = scheduler();
  for (let chunk = 0; chunk < 8; chunk++) {
    flusher.schedule(true);
    advance(50);
  }
  assert.equal(flushes(), 0);
  advance(100);
  assert.equal(flushes(), 1);
});

test("a long replay still shows its progress every second", (t) => {
  t.after(() => mock.timers.reset());
  const { flusher, advance, flushes } = scheduler();
  for (let chunk = 0; chunk < 50; chunk++) {
    flusher.schedule(true);
    advance(50);
  }
  assert.equal(flushes(), 2);
});

test("a live event ends the wait, and cancel drops it", (t) => {
  t.after(() => mock.timers.reset());
  const { flusher, advance, flushes } = scheduler();
  flusher.schedule(true);
  flusher.schedule(false);
  assert.equal(flushes(), 1);
  advance(1000);
  assert.equal(flushes(), 1);
  flusher.schedule(true);
  flusher.cancel();
  advance(1000);
  assert.equal(flushes(), 1);
});

test("events from before the stream opened are replayed", () => {
  const openedAt = Date.parse("2026-11-01T12:00:00.000Z");
  const at = (iso: string) => ({ type: "turn.started", meta: { at: iso } });
  assert.equal(replayedEvent(at("2026-11-01T11:59:59.000Z"), openedAt), true);
  assert.equal(replayedEvent(at("2026-11-01T12:00:01.000Z"), openedAt), false);
  assert.equal(replayedEvent({ type: "turn.started" }, openedAt), false);
});

test("only a call's first input delta changes the chat", () => {
  const position = createStreamPosition();
  const delta = (callId: string, text: string) => ({
    type: "call.input",
    data: { callId, name: "blender_create_model", kind: "tool", delta: text },
  });
  let skipped = 0;
  let messages: ChatMessage[] = [];
  for (const event of [delta("a", "{"), delta("a", '"name"'), delta("b", "{"), delta("a", "}")]) {
    if (repeatsToolInput(position, event)) {
      skipped += 1;
      // Skipping is safe because applying it would change nothing.
      assert.equal(updateToolMessages(messages, event), messages);
      continue;
    }
    messages = updateToolMessages(messages, event);
  }
  assert.equal(skipped, 2);
  assert.equal(messages.length, 2);
  assert.equal(repeatsToolInput(position, { type: "call.requested", data: {} }), false);
});

function frameScheduler() {
  mock.timers.enable({ apis: ["setTimeout"] });
  let flushes = 0;
  const frames: Array<() => void> = [];
  let cancelled = 0;
  const flusher = createFlushScheduler(() => (flushes += 1), {
    nextFrame: (run) => {
      frames.push(run);
      return () => {
        cancelled += 1;
        frames.splice(frames.indexOf(run), 1);
      };
    },
  });
  return {
    flusher,
    flushes: () => flushes,
    frames,
    cancelled: () => cancelled,
    draw: () => frames.shift()?.(),
  };
}

test("live reply text flushes once per frame, however many chunks arrive", (t) => {
  t.after(() => mock.timers.reset());
  const { flusher, flushes, frames, draw } = frameScheduler();
  for (let chunk = 0; chunk < 20; chunk++) flusher.schedule(false, true);
  assert.equal(flushes(), 0);
  assert.equal(frames.length, 1);
  draw();
  assert.equal(flushes(), 1);
  flusher.schedule(false, true);
  draw();
  assert.equal(flushes(), 2);
});

test("any other live event flushes at once and takes the waiting frame with it", (t) => {
  t.after(() => mock.timers.reset());
  const { flusher, flushes, frames, cancelled } = frameScheduler();
  flusher.schedule(false, true);
  flusher.schedule(false, false);
  assert.equal(flushes(), 1);
  assert.equal(frames.length, 0);
  assert.equal(cancelled(), 1);
});

test("a replay's text still waits for quiet, not for a frame", (t) => {
  t.after(() => mock.timers.reset());
  const { flusher, flushes, frames } = frameScheduler();
  flusher.schedule(true, true);
  assert.equal(frames.length, 0);
  assert.equal(flushes(), 0);
  flusher.flushNow();
  assert.equal(flushes(), 1);
});

test("cancel drops a waiting frame", (t) => {
  t.after(() => mock.timers.reset());
  const { flusher, flushes, frames } = frameScheduler();
  flusher.schedule(false, true);
  flusher.cancel();
  assert.equal(frames.length, 0);
  assert.equal(flushes(), 0);
});
