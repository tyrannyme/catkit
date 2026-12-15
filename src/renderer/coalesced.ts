/**
 * Share one async refresh between overlapping callers. While a run is in flight,
 * every call waits for a single follow-up run that starts after it, so each caller
 * still sees state at least as new as its call, and a burst of calls costs two runs.
 */
export function coalesced(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let next: Promise<void> | null = null;
  const start = (): Promise<void> => {
    const current: Promise<void> = run().finally(() => {
      if (running === current) running = null;
    });
    running = current;
    return current;
  };
  return () => {
    // A queued follow-up hasn't started in the moment after a run ends; join it then too.
    if (next) return next;
    if (!running) return start();
    next = running
      .catch(() => undefined)
      .then(() => {
        next = null;
        return start();
      });
    return next;
  };
}
