import { useEffect, useRef, type RefObject } from "react";
import type { Pack } from "../shared/pack.ts";
import type { ViewportHandle } from "./viewport.tsx";
import { conversations, playgroundRoute } from "./conversations.ts";
import {
  offscreenPlayground,
  runPlaygroundRequest,
  type GroundedStep,
  type PlaygroundHandler,
} from "./playground-runner.ts";
import { toolEditLabel, type ChangeSource } from "./scene-history.ts";

let studio: { packId: string; handle: PlaygroundHandler } | null = null;

/** Keep the preload transport outside viewport rendering; one listener routes every request. */
export function usePlaygroundRouter() {
  useEffect(() => {
    if (!window.catkit.onPlaygroundRequest) return;
    const pending = new Map<string, AbortController>();
    const unsubscribeCancel = window.catkit.onPlaygroundCancel((id) => pending.get(id)?.abort());
    const unsubscribe = window.catkit.onPlaygroundRequest(async (request) => {
      const controller = new AbortController();
      pending.set(request.requestId, controller);
      try {
        const route = playgroundRoute(request, studio?.packId ?? null, conversations.visible);
        const handle = route === "studio" ? studio?.handle : offscreenPlayground();
        if (!handle) throw new Error("The playground is not ready.");
        const result = await handle(request, controller.signal);
        window.catkit.replyPlayground(request.requestId, { ok: true, result });
      } catch (cause) {
        window.catkit.replyPlayground(request.requestId, {
          ok: false,
          error: cause instanceof Error ? cause.message : String(cause),
        });
      } finally {
        pending.delete(request.requestId);
      }
    });
    return () => {
      for (const controller of pending.values()) controller.abort();
      unsubscribeCancel();
      unsubscribe();
    };
  }, []);
}

/** Grounding is the agent's step, in the turn that asked for it. */
export const groundedStep: GroundedStep = ({ packId, threadId }) => {
  const tool = "ground_playground";
  const turn = threadId ? conversations.turnOf(packId, threadId) : undefined;
  conversations.packChanged(packId, tool, turn);
  return { label: toolEditLabel(tool), key: turn };
};

/** The open pack's viewport serves the visible conversation's requests. */
export function usePlaygroundAgent(
  packId: string,
  viewport: RefObject<ViewportHandle | null>,
  show: (pack: Pack, sceneId: string, source?: ChangeSource) => void,
  showModel: (pack: Pack, modelId: string) => void,
) {
  const showRef = useRef(show);
  showRef.current = show;
  const showModelRef = useRef(showModel);
  showModelRef.current = showModel;
  useEffect(() => {
    let active = true;
    // Closing the pack stops its viewport's commands.
    const closing = new AbortController();
    const handle: PlaygroundHandler = (request, signal) =>
      runPlaygroundRequest(
        request,
        AbortSignal.any([signal, closing.signal]),
        viewport,
        (pack, sceneId, source) => showRef.current(pack, sceneId, source),
        (pack, modelId) => showModelRef.current(pack, modelId),
        () => active,
        groundedStep,
      );
    const entry = { packId, handle };
    studio = entry;
    return () => {
      active = false;
      closing.abort();
      if (studio === entry) studio = null;
    };
  }, [packId, viewport]);
}
