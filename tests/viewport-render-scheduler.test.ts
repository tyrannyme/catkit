import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createViewportRenderScheduler,
  type RenderActivity,
} from "../src/renderer/viewport-render-scheduler.ts";

function fakeClock() {
  let nextId = 1;
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, () => void>();
  return {
    frames,
    timers,
    requestFrame(callback: FrameRequestCallback) {
      const id = nextId++;
      frames.set(id, callback);
      return id;
    },
    cancelFrame(id: number) {
      frames.delete(id);
    },
    setTimer(callback: () => void, delay: number) {
      assert.equal(delay, 33);
      const id = nextId++;
      timers.set(id, callback);
      return id;
    },
    clearTimer(id: number) {
      timers.delete(id);
    },
    nextFrame(now = 0) {
      const [id, callback] = frames.entries().next().value!;
      frames.delete(id);
      callback(now);
    },
    nextTimer() {
      const [id, callback] = timers.entries().next().value!;
      timers.delete(id);
      callback();
    },
  };
}

test("an idle scene renders once per invalidation and then stops", () => {
  const clock = fakeClock();
  let renders = 0;
  const scheduler = createViewportRenderScheduler(
    () => {
      renders++;
    },
    () => "idle",
    clock,
  );
  scheduler.invalidate();
  scheduler.invalidate();
  assert.equal(clock.frames.size, 1);
  clock.nextFrame();
  assert.equal(renders, 1);
  assert.equal(clock.frames.size, 0);
  assert.equal(clock.timers.size, 0);
  scheduler.invalidate();
  clock.nextFrame();
  assert.equal(renders, 2);
  scheduler.dispose();
});

test("active motion uses consecutive frames and moving particles use paced frames", () => {
  const clock = fakeClock();
  let mode: RenderActivity = "motion";
  let renders = 0;
  const scheduler = createViewportRenderScheduler(
    () => {
      renders++;
    },
    () => mode,
    clock,
  );
  scheduler.invalidate();
  clock.nextFrame();
  assert.equal(clock.frames.size, 1);
  mode = "particles";
  clock.nextFrame();
  assert.equal(clock.frames.size, 0);
  assert.equal(clock.timers.size, 1);
  scheduler.invalidate();
  assert.equal(clock.timers.size, 0);
  assert.equal(clock.frames.size, 1);
  clock.nextFrame();
  assert.equal(clock.timers.size, 1);
  clock.nextTimer();
  clock.nextFrame();
  assert.equal(renders, 4);
  mode = "idle";
  clock.nextTimer();
  clock.nextFrame();
  assert.equal(clock.frames.size, 0);
  assert.equal(clock.timers.size, 0);
  scheduler.dispose();
});

test("a hidden viewport cancels work and redraws once when visible", () => {
  const clock = fakeClock();
  let renders = 0;
  const scheduler = createViewportRenderScheduler(
    () => {
      renders++;
    },
    () => "idle",
    clock,
  );
  scheduler.invalidate();
  scheduler.setVisible(false);
  assert.equal(clock.frames.size, 0);
  scheduler.invalidate();
  assert.equal(clock.frames.size, 0);
  scheduler.setVisible(true);
  assert.equal(clock.frames.size, 1);
  clock.nextFrame();
  assert.equal(renders, 1);
  scheduler.invalidate();
  scheduler.dispose();
  assert.equal(clock.frames.size, 0);
});

test("a frame the browser holds back is drawn by flush, once it is overdue", () => {
  const clock = fakeClock();
  let now = 0;
  let renders = 0;
  let motion = true;
  const scheduler = createViewportRenderScheduler(
    () => {
      renders++;
      motion = false;
    },
    () => (motion ? "motion" : "idle"),
    { ...clock, now: () => now },
  );
  // Nothing waiting: nothing to draw.
  assert.equal(scheduler.flush(1000), false);
  now = 1000;
  scheduler.invalidate();
  assert.equal(scheduler.flush(1100), false, "not yet overdue");
  // The compositor never delivers the frame; the flush draws it instead.
  assert.equal(scheduler.flush(1300), true);
  assert.equal(renders, 1);
  assert.equal(clock.frames.size, 0, "the held frame is cancelled, and idle asks for none");
  // A motion that continues asks for its next frame from the flush's time.
  motion = true;
  now = 2000;
  scheduler.invalidate();
  scheduler.flush(2300);
  assert.equal(renders, 2);
  scheduler.dispose();
});

test("drawAfterPaint lets one frame pass before the next draw", () => {
  const clock = fakeClock();
  let draws = 0;
  const scheduler = createViewportRenderScheduler(
    () => draws++,
    () => "idle",
    clock,
  );
  scheduler.drawAfterPaint();
  scheduler.invalidate();
  clock.nextFrame();
  assert.equal(draws, 0);
  clock.nextFrame();
  assert.equal(draws, 1);
  scheduler.invalidate();
  clock.nextFrame();
  assert.equal(draws, 2);
});
