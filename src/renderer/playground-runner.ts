import type { RefObject } from "react";
import { flushSync } from "react-dom";
import type { Pack } from "../shared/pack.ts";
import {
  playgroundTimeoutMs,
  type ModelClipsResult,
  type PlaygroundRequest,
  type PlaygroundResult,
} from "../shared/playground-agent.ts";
import type { ViewportHandle } from "./viewport.tsx";
import { groundSceneFromInspection } from "./viewport-agent.ts";
import { readPack, replaceScene } from "./pack-read.ts";
import type { ChangeSource } from "./scene-history.ts";

/** Runs an agent's viewport command in one viewport, after showing what it asks for. */
export type PlaygroundHandler = (
  request: PlaygroundRequest,
  signal: AbortSignal,
) => Promise<PlaygroundResult | ModelClipsResult>;

/** Told that a request saved a grounded scene; returns the name its step goes under, if any. */
export type GroundedStep = (request: PlaygroundRequest) => ChangeSource | undefined;

let offscreen: PlaygroundHandler | null = null;

/** The offscreen viewport's handler, while one is mounted. */
export const offscreenPlayground = (): PlaygroundHandler | null => offscreen;

/** The offscreen viewport takes requests from conversations nobody is looking at. */
export function registerOffscreenPlayground(handle: PlaygroundHandler): () => void {
  offscreen = handle;
  return () => {
    if (offscreen === handle) offscreen = null;
  };
}

/**
 * Show what a request asks for in the given viewport, then run it there. `show`
 * and `showModel` must render synchronously, since the command reads the viewport.
 */
export async function runPlaygroundRequest(
  request: PlaygroundRequest,
  signal: AbortSignal,
  viewport: RefObject<ViewportHandle | null>,
  show: (pack: Pack, sceneId: string, source?: ChangeSource) => void,
  showModel: (pack: Pack, modelId: string) => void,
  active: () => boolean = () => true,
  onGrounded?: GroundedStep,
  timeoutMs = playgroundTimeoutMs,
): Promise<PlaygroundResult | ModelClipsResult> {
  const packId = request.packId;
  // The bridge gives up after `timeoutMs`; every step of this request fits inside.
  const deadline = performance.now() + timeoutMs - 2000;
  const pack = await readPack(packId);
  signal.throwIfAborted();
  if ("modelId" in request) {
    const model = pack.models.find((item) => item.id === request.modelId);
    if (!model) throw new Error("The model no longer exists.");
    if (!active()) throw new Error("The playground was closed.");
    flushSync(() => showModel(pack, model.id));
    if (!viewport.current) throw new Error("The viewport is not ready.");
    return viewport.current.playClips(pack, model, request.command.revisionId, signal);
  }
  const scene = pack.scenes.find((item) => item.id === request.sceneId);
  if (!scene) throw new Error("The requested playground scene no longer exists.");
  if (!active()) throw new Error("The playground was closed.");
  flushSync(() => show(pack, scene.id));
  if (!viewport.current) throw new Error("The playground is not ready.");
  if (request.command.type !== "ground")
    return viewport.current.playground(pack, scene, request.command, signal, deadline);
  const before = await viewport.current.playground(
    pack,
    scene,
    { type: "inspect" },
    signal,
    deadline,
  );
  const grounded = groundSceneFromInspection(before, request.command.objectIds);
  signal.throwIfAborted();
  // Only versions used for these measurements must still be selected at save time.
  const ids = request.command.objectIds && new Set(request.command.objectIds);
  const selected = new Map(before.models.map((model) => [model.id, model.selectedRevisionId]));
  const revisions: Record<string, string> = {};
  for (const object of before.scene.objects) {
    if (ids && !ids.has(object.id)) continue;
    const revision = selected.get(object.modelId);
    if (!revision) throw new Error("A grounded model has no selected version. Inspect it again.");
    revisions[object.modelId] = revision;
  }
  const saved = await replaceScene(packId, before.scene, grounded, revisions);
  signal.throwIfAborted();
  const updated = saved.scenes.find((item) => item.id === scene.id);
  if (!updated) throw new Error("The grounded playground scene was not saved.");
  // Shown under the step's name, since showing the pack is where the Scene view's
  // history first sees it.
  const source = onGrounded?.(request);
  flushSync(() => show(saved, updated.id, source));
  if (!viewport.current) throw new Error("The playground was closed.");
  return viewport.current.playground(saved, updated, { type: "inspect" }, signal, deadline);
}
