/**
 * Progressive work that always ends: the path tracer's samples and the still
 * view's anti-aliasing. Each stops at its target, and the tracer also stops after
 * a time limit, so a sample count that never arrives can't keep the viewport
 * drawing. Once both are done the viewport draws nothing until something changes.
 */

/**
 * How long a capture waits for OIDN after its samples, on top of their budget. The
 * first pass also loads the weights and compiles the network.
 */
export const CAPTURE_DENOISE_LIMIT_MS = 4000;

/**
 * Samples gathered towards a target, given up after `limitMs` of tracing. Time spent
 * paused, while the viewport is hidden, doesn't count against the limit.
 */
export function createTraceProgress(target: number, limitMs: number) {
  let started = 0;
  let pausedAt: number | null = null;
  let samples = 0;
  const elapsed = (now: number) => (pausedAt ?? now) - started;
  return {
    /** Start over, as after any change to the scene or the view. */
    reset(now: number) {
      started = now;
      if (pausedAt !== null) pausedAt = now;
      samples = 0;
    },
    record(count: number) {
      samples = Math.max(samples, count);
    },
    pause(now: number) {
      pausedAt ??= now;
    },
    resume(now: number) {
      if (pausedAt === null) return;
      started += now - pausedAt;
      pausedAt = null;
    },
    samples: () => samples,
    done: (now: number) => samples >= target || elapsed(now) >= limitMs,
  };
}

/** Jittered frames a still view averages; it stops once it has them all. */
export function createStillAccumulation(target: number) {
  let samples = 0;
  return {
    restart() {
      samples = 0;
    },
    /** Count one more frame folded into the average. */
    add() {
      samples = Math.min(target, samples + 1);
    },
    samples: () => samples,
    /** Whether another frame would still change the picture. */
    gathering: () => samples > 0 && samples < target,
    complete: () => samples >= target,
  };
}

/**
 * The live trace's still view: the frames in its mean since the view last changed. It is
 * converged at `target` frames or after `limitMs` of visible time, and at once when a
 * capture's frames are held, which they are until the view changes. Once converged the
 * viewport traces nothing more.
 */
export function createLiveStillView(target: number, limitMs: number) {
  const progress = createTraceProgress(target, limitMs);
  let frames = 0;
  let held = false;
  return {
    /** Start over, as after any change to the scene, the view or the frame's size. */
    restart(now: number) {
      frames = 0;
      held = false;
      progress.reset(now);
    },
    /** One more frame folded into the mean. */
    traced() {
      frames++;
      progress.record(frames);
    },
    /** A capture's `count` frames, shown as they are until the next restart. */
    hold(count: number) {
      frames = count;
      held = true;
      progress.record(count);
    },
    held: () => held,
    frames: () => frames,
    converged: (now: number) => held || progress.done(now),
    pause: (now: number) => progress.pause(now),
    resume: (now: number) => progress.resume(now),
  };
}

/** What a live frame draws: raster, a traced frame, or the still view's image as it is. */
export type LiveShow = "raster" | "trace" | "held";

/**
 * The live trace's rules for what each frame shows and when the viewport may stop
 * drawing, as the progressive tracer keeps them: raster until the traced scene is built
 * and while the scene changes (a dragged object, a playing clip), rebuilt once it has held
 * still for `settleMs`; then traced frames into the still view's mean until it converges,
 * or a capture's frames held. A capture that gathered no frames shows raster, not an
 * empty traced layer, until the next restart.
 */
export function createLiveViewState({
  settleMs,
  frames,
  limitMs,
}: {
  settleMs: number;
  frames: number;
  limitMs: number;
}) {
  const still = createLiveStillView(frames, limitMs);
  let built = false;
  let dirty = true;
  let changedAt = -Infinity;
  let sceneKey: number | null = null;
  let empty = false;
  const restart = (now: number) => {
    still.restart(now);
    empty = false;
  };
  return {
    still,
    /** The scene's key now; a new one shows raster until it is built again. Returns whether it changed. */
    scene(key: number, now: number) {
      if (key === sceneKey) return false;
      sceneKey = key;
      dirty = true;
      changedAt = now;
      restart(now);
      return true;
    },
    /** Whether to rebuild the traced scene now: it changed and has held still, or `force`. */
    needsBuild: (now: number, force = false) => dirty && (force || now - changedAt >= settleMs),
    /** The traced scene was built from the scene as it is: tracing starts over. */
    built(now: number) {
      built = true;
      dirty = false;
      restart(now);
    },
    /** Any change to the view: the mean starts over and a held capture goes. */
    restart,
    /** A capture's `count` frames, held until the next restart; none leaves raster showing. */
    hold(count: number) {
      if (count > 0) still.hold(count);
      else empty = true;
    },
    /** What the next frame draws; a held image only shows at the size it was made. */
    show(now: number, sameSize: boolean): LiveShow {
      if (!built || dirty || empty) return "raster";
      return still.converged(now) && sameSize ? "held" : "trace";
    },
    /** Whether the viewport must keep drawing frames: `denoising` while a pass is under way. */
    active: (now: number, denoising: boolean) =>
      dirty || !built || (!empty && !still.converged(now)) || denoising,
    opacity: () => (built && !dirty && !empty ? 1 : 0),
    settling: () => dirty,
    empty: () => empty,
  };
}
