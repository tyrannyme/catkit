import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createViewportRenderScheduler,
  viewportActivity,
} from "../src/renderer/viewport-render-scheduler.ts";
import { createStillAccumulation, createTraceProgress } from "../src/renderer/viewport-progress.ts";

const FRAME_MS = 16;

/** A frame clock that runs on simulated time. */
function simulatedClock() {
  let now = 0;
  let nextId = 1;
  const frames = new Map<number, FrameRequestCallback>();
  return {
    frames,
    now: () => now,
    requestFrame(callback: FrameRequestCallback) {
      frames.set(nextId, callback);
      return nextId++;
    },
    cancelFrame(id: number) {
      frames.delete(id);
    },
    setTimer: () => 0,
    clearTimer() {},
    /** Run frames for `ms` of simulated time; returns how many were drawn. */
    run(ms: number) {
      let drawn = 0;
      for (const end = now + ms; now < end; now += FRAME_MS) {
        const pending = [...frames.entries()];
        frames.clear();
        for (const [, callback] of pending) {
          callback(now);
          drawn++;
        }
      }
      return drawn;
    },
  };
}

/**
 * The viewport's progressive state as a still scene settles: a tracer whose sample
 * count arrives a few frames late, as the GPU readback does, and the still view's
 * anti-aliasing average.
 */
function settlingViewport(options: { tracer: boolean; samplesPerFrame: number; stallAt?: number }) {
  const clock = simulatedClock();
  const progress = createTraceProgress(256, 12000);
  const still = createStillAccumulation(16);
  let traced = 0;
  let renderedSamples = 0;
  progress.reset(0);
  const tracing = () => options.tracer && !progress.done(clock.now());
  const scheduler = createViewportRenderScheduler(
    // As postprocessing.draw: a changing traced image restarts the average, and each
    // frame folds one more sample until the average is complete.
    () => {
      if (tracing()) {
        traced = Math.min(options.stallAt ?? Infinity, traced + options.samplesPerFrame);
        // Counts come back from the GPU every fourth frame.
        if (++renderedSamples % 4 === 1) progress.record(traced);
        still.restart();
      }
      if (!still.complete()) still.add();
    },
    () =>
      viewportActivity({
        motions: 0,
        clipPlaying: false,
        tracing: tracing(),
        accumulating: still.gathering(),
        particles: false,
      }),
    clock,
  );
  return { clock, scheduler, progress, still };
}

test("a still traced scene draws until the tracer and anti-aliasing finish, then no frames at all", () => {
  const { clock, scheduler, progress, still } = settlingViewport({
    tracer: true,
    samplesPerFrame: 2,
  });
  scheduler.invalidate();
  const settling = clock.run(30_000);
  assert.ok(progress.samples() >= 256, "the tracer reached its samples");
  assert.ok(still.complete(), "the still view gathered every sample");
  assert.ok(settling < 200, `settled in ${settling} frames`);
  assert.equal(clock.frames.size, 0, "no frame is requested once settled");
  assert.equal(clock.run(60_000), 0, "a minute idle draws nothing");
  scheduler.dispose();
});

test("a tracer whose samples stop arriving still stops at its time limit", () => {
  const { clock, scheduler, progress, still } = settlingViewport({
    tracer: true,
    samplesPerFrame: 2,
    stallAt: 100,
  });
  scheduler.invalidate();
  const settling = clock.run(30_000);
  assert.equal(progress.samples(), 100);
  assert.ok(progress.done(clock.now()));
  assert.ok(still.complete());
  assert.ok(settling <= 12000 / FRAME_MS + 20, `settled in ${settling} frames`);
  assert.equal(clock.run(60_000), 0, "a minute idle draws nothing");
  scheduler.dispose();
});

test("a raster scene draws its sixteen anti-aliasing frames once, then idles until a change", () => {
  const { clock, scheduler, still } = settlingViewport({ tracer: false, samplesPerFrame: 0 });
  scheduler.invalidate();
  assert.equal(clock.run(5_000), 16);
  assert.ok(still.complete());
  assert.equal(clock.run(60_000), 0);
  // A camera nudge that changes nothing draws one frame (the finished average), not a loop.
  scheduler.invalidate();
  assert.equal(clock.run(5_000), 1);
  assert.equal(clock.frames.size, 0);
  scheduler.dispose();
});

test("progress counters stop at their targets", () => {
  const progress = createTraceProgress(10, 1000);
  progress.reset(500);
  progress.record(4);
  progress.record(3);
  assert.equal(progress.samples(), 4, "late counts never go backwards");
  assert.equal(progress.done(600), false);
  assert.equal(progress.done(1500), true, "the time limit ends it");
  progress.record(10);
  assert.equal(progress.done(600), true, "so does reaching the samples");
  const still = createStillAccumulation(3);
  assert.equal(still.gathering(), false);
  for (let index = 0; index < 5; index++) still.add();
  assert.equal(still.samples(), 3);
  assert.equal(still.complete(), true);
  assert.equal(still.gathering(), false);
  assert.equal(
    viewportActivity({
      motions: 0,
      clipPlaying: false,
      tracing: false,
      accumulating: false,
      particles: false,
    }),
    "idle",
  );
});
