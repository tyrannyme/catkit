import { useEffect, useRef, useState } from "react";
import type { Pack } from "@shared/pack.ts";
import { StudioViewport, type ViewportHandle } from "@/viewport.tsx";
import {
  registerOffscreenPlayground,
  runFilmRequest,
  runPlaygroundRequest,
  type GroundedStep,
} from "./playground-runner.ts";
import "./agent-viewport.css";

/** A viewport no one uses for a minute is released, with its GPU memory. */
const idleMs = 60_000;

type View = { pack: Pack; mode: "playground" | "model"; sceneId?: string; modelId?: string };

const noop = () => {};
const noopAsync = async () => {};

/**
 * A viewport out of sight, for conversations nobody is looking at: their captures,
 * camera moves and clip playback render here, in any pack, while the person's own view
 * stays where they left it. It exists only while they use it, with one renderer for every
 * pack, and draws only when a request captures. It is also all the headless page mounts.
 */
export function AgentViewport({
  onGrounded,
  timeoutMs,
}: {
  onGrounded?: GroundedStep;
  /** How long the bridge waits for one command, when not the studio's usual time. */
  timeoutMs?: number;
}) {
  const [view, setView] = useState<View | null>(null);
  const viewport = useRef<ViewportHandle>(null);
  const grounded = useRef(onGrounded);
  grounded.current = onGrounded;
  useEffect(() => {
    let idle: ReturnType<typeof setTimeout> | undefined;
    const showScene = (pack: Pack, sceneId: string) =>
      setView({ pack, mode: "playground", sceneId });
    const using = async <T,>(work: Promise<T>): Promise<T> => {
      clearTimeout(idle);
      try {
        return await work;
      } finally {
        clearTimeout(idle);
        idle = setTimeout(() => setView(null), idleMs);
      }
    };
    const unregister = registerOffscreenPlayground(
      (request, signal) =>
        using(
          runPlaygroundRequest(
            request,
            signal,
            viewport,
            showScene,
            (pack, modelId) => setView({ pack, mode: "model", modelId }),
            undefined,
            grounded.current,
            timeoutMs,
          ),
        ),
      (request, signal, onFrame) =>
        using(runFilmRequest(request, signal, onFrame, viewport, showScene)),
    );
    return () => {
      clearTimeout(idle);
      unregister();
    };
  }, [timeoutMs]);
  if (!view) return null;
  const { pack } = view;
  const scene = pack.scenes.find((item) => item.id === view.sceneId) ?? pack.scenes[0]!;
  return (
    <div className="agent-viewport" aria-hidden="true" inert>
      <StudioViewport
        // One renderer serves every pack; it frees a pack's assets once it moves on.
        background
        ref={viewport}
        pack={pack}
        mode={view.mode}
        model={pack.models.find((item) => item.id === view.modelId)}
        scene={scene}
        selectedObjectIds={[]}
        draggingModelId={null}
        canUndo={false}
        canRedo={false}
        onUndo={noop}
        onRedo={noop}
        onDelete={noop}
        onPick={noop}
        onTransform={noopAsync}
        onDropModel={noop}
        onDropFile={noop}
      />
    </div>
  );
}
