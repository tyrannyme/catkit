import { useEffect, useState } from "react";
import { Download, Repeat } from "@/icons.tsx";
import type { UpdateState } from "@shared/updates.ts";
import { useConversationStatuses } from "./conversations.ts";

/** Offers a newer release: downloads it on the first click, restarts into it on the second. */
export function UpdateButton() {
  const [state, setState] = useState<UpdateState>({ status: "none" });
  useEffect(() => {
    const unsubscribe = window.catkit.onUpdateChanged(setState);
    void window.catkit.updateState().then(setState);
    return unsubscribe;
  }, []);
  // Restarting stops the agent, so it waits for the conversations at work.
  const working = useConversationStatuses().filter(
    ({ state }) => state === "running" || state === "approval",
  ).length;
  if (state.status === "none") return null;
  const view = updateView(state, working);
  return (
    <button
      type="button"
      className="app-bar-action app-bar-update"
      aria-label={view.title}
      title={view.title}
      aria-disabled={!view.action}
      onClick={() => {
        if (view.action === "download") void window.catkit.downloadUpdate();
        if (view.action === "install") void window.catkit.installUpdate();
      }}
    >
      {state.status === "ready" ? <Repeat size={16} /> : <Download size={16} />}
      {view.label}
    </button>
  );
}

export function updateView(
  state: Exclude<UpdateState, { status: "none" }>,
  working: number,
): { label: string; title: string; action?: "download" | "install" } {
  const { version } = state;
  switch (state.status) {
    case "available":
      return {
        label: "Update",
        title: state.failed
          ? `CatKit ${version} didn't download. Click to try again.`
          : `Download CatKit ${version}`,
        action: "download",
      };
    case "downloading":
      return { label: `${state.progress}%`, title: `Downloading CatKit ${version}` };
    case "ready":
      if (!working)
        return { label: "Restart", title: `Restart to CatKit ${version}`, action: "install" };
      return {
        label: "Restart",
        title: `CatKit ${version} is ready. Restart once ${
          working === 1 ? "1 conversation finishes" : `${working} conversations finish`
        }, or get it the next time you open CatKit.`,
      };
  }
}
