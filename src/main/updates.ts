import type { AppUpdater } from "electron-updater";
import type { UpdateState } from "../shared/updates.ts";

const checkIntervalMs = 60 * 60 * 1000;

/**
 * Looks for a newer release at launch and hourly. It downloads only when asked, and
 * leaves installing to the caller. Being offline, or GitHub failing, changes nothing.
 */
export function createUpdates(
  updater: Pick<
    AppUpdater,
    "autoDownload" | "logger" | "on" | "checkForUpdates" | "downloadUpdate"
  >,
  onChange: (state: UpdateState) => void,
) {
  let state: UpdateState = { status: "none" };
  const set = (next: UpdateState) => {
    state = next;
    onChange(state);
  };
  // A download in flight or waiting to install is not replaced by a newer release.
  const settled = () => state.status === "downloading" || state.status === "ready";

  updater.autoDownload = false;
  // Its own log prints a stack trace for every check made offline.
  updater.logger = null;
  updater.on("update-available", ({ version }) => {
    if (!settled()) set({ status: "available", version, failed: false });
  });
  // The release was withdrawn.
  updater.on("update-not-available", () => {
    if (state.status === "available") set({ status: "none" });
  });
  updater.on("download-progress", ({ percent }) => {
    if (state.status === "downloading") set({ ...state, progress: Math.floor(percent) });
  });
  // An "error" event without a listener throws. Both callers below get the same error.
  updater.on("error", () => {});

  const log = (action: string, cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    console.warn(`[catkit] ${action}: ${message.split("\n")[0]}`);
  };
  const check = async () => {
    if (settled()) return;
    await updater
      .checkForUpdates()
      .catch((cause: unknown) => log("Could not check for updates", cause));
  };

  return {
    state: () => state,
    check,
    start() {
      void check();
      setInterval(() => void check(), checkIntervalMs);
    },
    /** Resolves to the downloaded file, or undefined when the download failed or wasn't offered. */
    async download(): Promise<string | undefined> {
      if (state.status !== "available") return undefined;
      const { version } = state;
      set({ status: "downloading", version, progress: 0 });
      try {
        const [file] = await updater.downloadUpdate();
        set({ status: "ready", version });
        return file;
      } catch (cause) {
        log("Could not download the update", cause);
        set({ status: "available", version, failed: true });
        return undefined;
      }
    },
  };
}
