export type RenderActivity = "idle" | "motion" | "particles";

/**
 * What keeps the viewport drawing. Each source ends by itself: motions and clips
 * finish, the tracer stops at its samples or time limit, and the still view at its
 * last anti-aliasing sample. Moving particles restart that average every frame, so
 * they draw at the particle pace instead. Anything else draws once per change.
 */
export function viewportActivity(state: {
  motions: number;
  clipPlaying: boolean;
  tracing: boolean;
  accumulating: boolean;
  particles: boolean;
}): RenderActivity {
  if (state.motions > 0 || state.clipPlaying || state.tracing) return "motion";
  if (state.particles) return "particles";
  return state.accumulating ? "motion" : "idle";
}

type Clock = {
  /** The frames' time base; frames asked for without it count as asked for at 0. */
  now?(): number;
  requestFrame(callback: FrameRequestCallback): number;
  cancelFrame(id: number): void;
  setTimer(callback: () => void, delay: number): number;
  clearTimer(id: number): void;
};

const browserClock: Clock = {
  now: () => performance.now(),
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (id) => cancelAnimationFrame(id),
  setTimer: (callback, delay) => window.setTimeout(callback, delay),
  clearTimer: (id) => window.clearTimeout(id),
};

/** Demand rendering with a paced particle preview and no idle frame requests. */
export function createViewportRenderScheduler(
  render: (now: number) => void,
  activity: () => RenderActivity,
  clock: Clock = browserClock,
  initiallyVisible = true,
) {
  let visible = initiallyVisible;
  let disposed = false;
  let frame: number | null = null;
  let timer: number | null = null;
  // When the frame now waiting was asked for.
  let requestedAt = 0;
  let afterPaint = false;

  const tick = (now: number) => {
    frame = null;
    if (!visible || disposed) return;
    if (afterPaint) {
      afterPaint = false;
      request(now);
      return;
    }
    render(now);
    if (frame !== null || timer !== null || !visible || disposed) return;
    if (activity() === "motion") request(now);
    else if (activity() === "particles")
      timer = clock.setTimer(() => {
        timer = null;
        request();
      }, 33);
  };
  const request = (now = clock.now?.() ?? 0) => {
    if (!disposed && visible && frame === null) {
      requestedAt = now;
      frame = clock.requestFrame(tick);
    }
  };

  return {
    /**
     * Lets the page paint before the next draw. The panels show a click's result at once,
     * even when that draw has a whole scene's shaders to build.
     */
    drawAfterPaint() {
      afterPaint = true;
    },
    /**
     * Draws the frame that is waiting if the browser hasn't delivered it within
     * `stall` ms. A window the compositor isn't drawing (minimized, on another
     * workspace, behind a locked screen) gets no animation frames although the page
     * still counts as visible, so motions would never finish. Returns whether it drew.
     */
    flush(now: number, stall = 250): boolean {
      if (frame === null || now - requestedAt < stall) return false;
      clock.cancelFrame(frame);
      tick(now);
      return true;
    },
    invalidate() {
      if (timer !== null) {
        clock.clearTimer(timer);
        timer = null;
      }
      request();
    },
    setVisible(next: boolean) {
      if (visible === next) return;
      visible = next;
      if (frame !== null) clock.cancelFrame(frame);
      if (timer !== null) clock.clearTimer(timer);
      frame = null;
      timer = null;
      if (visible) request();
    },
    dispose() {
      disposed = true;
      if (frame !== null) clock.cancelFrame(frame);
      if (timer !== null) clock.clearTimer(timer);
      frame = null;
      timer = null;
    },
  };
}
