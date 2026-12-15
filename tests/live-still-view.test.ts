import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createViewportRenderScheduler,
  viewportActivity,
} from "../src/renderer/viewport-render-scheduler.ts";
import { createLiveStillView, createLiveViewState } from "../src/renderer/viewport-progress.ts";

const FRAME_MS = 16;
const SETTLE_MS = 120;

/** Frames on simulated time, as `viewport-idle.test.ts` runs them. */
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
    /** Let time pass with no frames, as while the window is hidden. */
    wait(ms: number) {
      now += ms;
    },
  };
}

/**
 * The live viewport under the render scheduler, with the rules the live tracer uses
 * (`createLiveViewState`): each frame updates the scene's key, rebuilds once it has held
 * still, and draws what `show` says; `active()` is what the viewport reports as `tracing`.
 */
function liveViewport({ traces = true } = {}) {
  const clock = simulatedClock();
  const view = createLiveViewState({ settleMs: SETTLE_MS, frames: 256, limitMs: 12_000 });
  const still = view.still;
  let sceneKey = 1;
  let traced = 0;
  let rasters = 0;
  let builds = 0;
  const scheduler = createViewportRenderScheduler(
    () => {
      const now = clock.now();
      view.scene(sceneKey, now);
      if (view.needsBuild(now)) {
        view.built(now);
        builds++;
      }
      const show = view.show(now, true);
      if (show === "raster") rasters++;
      if (show === "trace" && traces) {
        still.traced();
        traced++;
      }
    },
    () =>
      viewportActivity({
        motions: 0,
        clipPlaying: false,
        tracing: view.active(clock.now(), false),
        accumulating: false,
        particles: false,
      }),
    clock,
  );
  return {
    clock,
    view,
    still,
    scheduler,
    traced: () => traced,
    rasters: () => rasters,
    builds: () => builds,
    /** Something in the scene moved: a new key. */
    change() {
      sceneKey++;
    },
  };
}

test("a live still view traces its 256 frames, then requests no frame at all", () => {
  const { clock, still, scheduler, traced, rasters } = liveViewport();
  scheduler.invalidate();
  clock.run(30_000);
  assert.ok(rasters() <= SETTLE_MS / FRAME_MS + 1, "raster only until the first build");
  assert.equal(still.frames(), 256);
  assert.equal(traced(), 256, "no frame is traced past the target");
  assert.ok(still.converged(clock.now()));
  assert.equal(clock.frames.size, 0, "no frame is pending once converged");
  assert.equal(clock.run(60_000), 0, "a minute idle draws nothing");
  scheduler.dispose();
});

test("a still view whose frames stall stops at its time limit", () => {
  const { clock, still, scheduler } = liveViewport({ traces: false });
  scheduler.invalidate();
  const drawn = clock.run(30_000);
  assert.equal(still.frames(), 0);
  assert.ok(still.converged(clock.now()), "the time limit ends it");
  // Raster until the first build, then the limit counts from it.
  assert.ok(drawn <= (SETTLE_MS + 12_000) / FRAME_MS + 2, `stopped after ${drawn} frames`);
  assert.equal(clock.run(60_000), 0);
  scheduler.dispose();
});

test("time the viewport spends hidden doesn't count against the limit", () => {
  const still = createLiveStillView(256, 12_000);
  still.restart(0);
  still.pause(1_000);
  assert.equal(still.converged(60_000), false, "a minute hidden uses none of it");
  still.resume(60_000);
  assert.equal(still.converged(70_000), false, "11 s of visible time so far");
  assert.equal(still.converged(71_000), true);
  // Restarting while hidden starts the clock when the view shows again.
  still.pause(80_000);
  still.restart(90_000);
  assert.equal(still.converged(200_000), false);
  still.resume(200_000);
  assert.equal(still.converged(211_999), false);
  assert.equal(still.converged(212_000), true);
});

test("a capture's frames are held: converged at once, until the view changes", () => {
  const { clock, still, scheduler, traced } = liveViewport();
  scheduler.invalidate();
  clock.run(300);
  const before = traced();
  // The capture gathered 40 frames off the canvas and holds them.
  still.hold(40);
  assert.equal(still.held(), true);
  assert.equal(still.frames(), 40);
  assert.ok(still.converged(clock.now()));
  clock.run(1_000);
  assert.equal(traced(), before, "a held capture traces nothing more");
  assert.equal(clock.frames.size, 0);
  // Any change (the camera, the scene, the size) starts the mean over.
  still.restart(clock.now());
  assert.equal(still.held(), false);
  assert.equal(still.frames(), 0);
  scheduler.invalidate();
  clock.run(30_000);
  assert.equal(still.frames(), 256);
  assert.equal(clock.run(60_000), 0);
  scheduler.dispose();
});

test("a scene that changes under a still camera shows raster, then traces once it settles", () => {
  const { clock, view, still, scheduler, traced, rasters, builds, change } = liveViewport();
  scheduler.invalidate();
  clock.run(1_000);
  assert.equal(builds(), 1);
  assert.ok(traced() > 0);
  // A clip plays for two seconds: the scene's key changes on every frame.
  const tracedBefore = traced();
  const rastersBefore = rasters();
  const frames = 2_000 / FRAME_MS;
  for (let frame = 0; frame < frames; frame++) {
    change();
    clock.run(FRAME_MS);
    assert.equal(view.opacity(), 0, "no traced layer while it changes");
    assert.equal(view.settling(), true);
  }
  assert.equal(traced(), tracedBefore, "nothing is traced on the old scene");
  assert.ok(rasters() - rastersBefore >= frames - 1, "every frame is raster");
  assert.equal(builds(), 1, "no rebuild while it keeps changing");
  assert.equal(still.frames(), 0, "the old mean is gone");
  // It stops: rebuilt after the settle time, then traced from scratch to convergence.
  clock.run(SETTLE_MS + 2 * FRAME_MS);
  assert.equal(builds(), 2);
  assert.equal(view.opacity(), 1);
  assert.ok(traced() > tracedBefore);
  clock.run(30_000);
  assert.equal(still.frames(), 256);
  assert.equal(clock.run(60_000), 0, "then idle");
  scheduler.dispose();
});

test("a capture that gathered no frames shows raster, not an empty traced layer", () => {
  const { clock, view, scheduler, traced } = liveViewport();
  scheduler.invalidate();
  clock.run(300);
  // The capture started with its deadline spent: no frames.
  view.restart(clock.now());
  view.hold(0);
  assert.equal(view.show(clock.now(), true), "raster");
  assert.equal(view.opacity(), 0);
  assert.equal(view.empty(), true);
  assert.equal(view.active(clock.now(), false), false, "and the viewport may idle");
  const before = traced();
  clock.run(1_000);
  assert.equal(traced(), before);
  // The next change (endCapture restarts after an empty capture) traces again.
  view.restart(clock.now());
  assert.equal(view.show(clock.now(), true), "trace");
  scheduler.invalidate();
  clock.run(30_000);
  assert.equal(view.still.frames(), 256);
  scheduler.dispose();
});

test("a held capture shows only at its size, and goes when the scene changes", () => {
  const { clock, view, scheduler, change } = liveViewport();
  scheduler.invalidate();
  clock.run(300);
  view.hold(40);
  assert.equal(view.show(clock.now(), true), "held");
  assert.equal(view.show(clock.now(), false), "trace");
  change();
  scheduler.invalidate();
  clock.run(FRAME_MS);
  assert.equal(view.show(clock.now(), true), "raster");
  assert.equal(view.still.held(), false);
  clock.run(SETTLE_MS + FRAME_MS);
  assert.equal(view.show(clock.now(), true), "trace");
  scheduler.dispose();
});
