/**
 * When a conversation's stream events reach React. Live events show at once. Opening
 * a conversation replays its whole session, often thousands of events in megabytes of
 * network chunks; while the stream catches up, changes wait until it goes quiet (or
 * at most `maxWaitMs`), so the chat renders once instead of once per chunk. Each of
 * those renders was a long task that froze the viewport.
 *
 * A live chunk of nothing but reply text waits for the next animation frame instead,
 * so a fast stream costs the chat one render per frame, not one per network chunk.
 */
export function createFlushScheduler(
  flush: () => void,
  {
    quietMs = 120,
    maxWaitMs = 1000,
    now = () => performance.now(),
    // Runs `run` after the next drawn frame; a window that draws none (hidden,
    // minimized) still gets it on the timer. Returns how to cancel it.
    nextFrame = (run: () => void) => {
      const frame = requestAnimationFrame(run);
      const fallback = setTimeout(run, 100);
      return () => {
        cancelAnimationFrame(frame);
        clearTimeout(fallback);
      };
    },
  } = {},
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waitingSince: number | undefined;
  let cancelFrame: (() => void) | undefined;
  function cancel(): void {
    clearTimeout(timer);
    timer = undefined;
    waitingSince = undefined;
    cancelFrame?.();
    cancelFrame = undefined;
  }
  function flushNow(): void {
    cancel();
    flush();
  }
  return {
    /**
     * Changes are waiting; `catchingUp` when they replay the session's history,
     * `textOnly` when a live chunk changed nothing but the reply's text.
     */
    schedule(catchingUp: boolean, textOnly = false): void {
      if (!catchingUp && textOnly) {
        cancelFrame ??= nextFrame(flushNow);
        return;
      }
      if (!catchingUp) return flushNow();
      waitingSince ??= now();
      clearTimeout(timer);
      timer = setTimeout(
        flushNow,
        Math.max(0, Math.min(quietMs, waitingSince + maxWaitMs - now())),
      );
    },
    flushNow,
    cancel,
  };
}
