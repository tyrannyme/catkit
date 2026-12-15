import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Where a list's rendered part starts: the newest items already on screen stay, and at
 * most `budget` more join them, newest first. Older items wait for a later frame.
 */
export function stagedStart(
  ids: readonly string[],
  mounted: ReadonlySet<string>,
  budget: number,
): number {
  let start = ids.length;
  while (start > 0 && (mounted.has(ids[start - 1]!) || budget-- > 0)) start -= 1;
  return start;
}

/**
 * Mounts a long list newest first, `perFrame` new items per frame. Opening a long
 * conversation mounted its whole history (Markdown and all) in one task, and the
 * viewport stopped drawing until it was done; now the newest items show at once and
 * older ones fill in above them between frames. Returns where the rendered part starts.
 */
export function useStagedStart(ids: readonly string[], perFrame: number): number {
  const mounted = useRef<ReadonlySet<string>>(new Set());
  const [, setStep] = useState(0);
  const start = stagedStart(ids, mounted.current, perFrame);
  useLayoutEffect(() => {
    mounted.current = new Set(ids.slice(start));
  });
  useEffect(() => {
    if (start === 0) return;
    // After the next frame is drawn, so each step leaves the viewport a frame. A
    // window that draws no frames (hidden, minimized) still fills in, on the timer.
    let frame = 0;
    let fallback: number | undefined;
    let timer: number | undefined;
    const stop = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
      window.clearTimeout(timer);
    };
    const next = () => {
      stop();
      timer = window.setTimeout(() => setStep((step) => step + 1));
    };
    frame = requestAnimationFrame(next);
    fallback = window.setTimeout(next, 100);
    return stop;
  }, [ids, start]);
  return start;
}
