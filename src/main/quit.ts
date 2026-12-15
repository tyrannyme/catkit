import type { App } from "electron";

/**
 * Ends the app once `cleanUp` is done, however often it is asked to quit meanwhile. A clean-up
 * that hangs is given up after `limitMs`. Returns whether the app is on its way out.
 */
export function quitAfter(
  app: Pick<App, "on" | "quit">,
  cleanUp: () => Promise<void>,
  limitMs = 30_000,
): () => boolean {
  let state: "open" | "cleaning" | "clean" = "open";
  app.on("before-quit", (event) => {
    if (state === "clean") return;
    event.preventDefault();
    if (state === "cleaning") return;
    state = "cleaning";
    const failed = (cause: unknown) => console.error("[catkit] Could not stop:", cause);
    const limit = setTimeout(() => end(`it took over ${limitMs / 1000} seconds`), limitMs);
    const end = (problem?: unknown) => {
      if (state === "clean") return;
      state = "clean";
      clearTimeout(limit);
      if (problem) failed(problem);
      app.quit();
    };
    void cleanUp().then(() => end(), end);
  });
  return () => state !== "open";
}
