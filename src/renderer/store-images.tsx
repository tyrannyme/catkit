import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Check, CircleAlert, Images, LoaderCircle, X } from "@/icons.tsx";
import type { Pack, PlaygroundScene } from "@shared/pack.ts";
import type { Box } from "@shared/scene-arrange.ts";
import { clock } from "@shared/generation-jobs.ts";
import {
  SPIN_FRAMES,
  STORE_IMAGES,
  STORE_IMAGES_MANIFEST,
  coverScene,
  gridShot,
  pieceShot,
  planStoreImages,
  spinScenes,
  stageScene,
  storeImagesManifest,
} from "@shared/store-images.ts";
import { StudioViewport, type ViewportHandle } from "./viewport.tsx";
import type { GifReply, GifRequest } from "./store-images-worker.ts";
import "./generate-dialog.css";

export type StoreImagesJob = {
  id: number;
  pack: Pack;
  folder: string;
  startedAt: number;
  endedAt: number | null;
  state: "running" | "done" | "failed" | "cancelled";
  /** What it is rendering now, and how many of its images are done. */
  label: string;
  done: number;
  total: number;
  pieces: number;
  error: string | null;
  /** The saved cover and grid, to show. */
  previews: { cover: string; grid: string } | null;
  dismissed: boolean;
};

let job: StoreImagesJob | null = null;
let controller: AbortController | null = null;
let lastId = 0;
const listeners = new Set<() => void>();

function update(patch: Partial<StoreImagesJob>): void {
  if (!job) return;
  job = { ...job, ...patch };
  for (const listener of listeners) listener();
}

function release(previews: StoreImagesJob["previews"]): void {
  if (!previews) return;
  URL.revokeObjectURL(previews.cover);
  URL.revokeObjectURL(previews.grid);
}

/**
 * One store images run at a time. It outlives the Releases dialog that started it,
 * and its card stays above the status bar until dismissed.
 */
export const storeImages = {
  current: () => job,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  start(pack: Pack, folder: string): void {
    if (job?.state === "running") throw new Error("Store images are already rendering.");
    release(job?.previews ?? null);
    const { pieces } = planStoreImages(pack);
    controller = new AbortController();
    job = {
      id: ++lastId,
      pack,
      folder,
      startedAt: Date.now(),
      endedAt: null,
      state: "running",
      label: "Starting the renderer",
      done: 0,
      // The cover, each piece, the grid, every frame of the turn, and the GIF.
      total: 1 + pieces.length + 1 + SPIN_FRAMES + 1,
      pieces: pieces.length,
      error: null,
      previews: null,
      dismissed: false,
    };
    update({});
  },
  /** Stops rendering; nothing is saved. */
  cancel(): void {
    controller?.abort(new Error("Cancelled."));
  },
  dismiss(): void {
    if (job && job.state !== "running") update({ dismissed: true });
  },
};

export const useStoreImages = () =>
  useSyncExternalStore(storeImages.subscribe, storeImages.current);

const decode = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

/** Encodes the turn in a worker, so the window stays responsive for the seconds it takes. */
function encodeSpin(frames: Uint8Array[], signal: AbortSignal): Promise<Uint8Array> {
  const worker = new Worker(new URL("./store-images-worker.ts", import.meta.url), {
    type: "module",
  });
  return new Promise<Uint8Array>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<GifReply>) =>
      "error" in data ? reject(new Error(data.error)) : resolve(data.gif);
    worker.onerror = (event) => reject(new Error(event.message || "The GIF encoder failed."));
    const [width, height] = STORE_IMAGES.spin;
    worker.postMessage({ frames, width, height } satisfies GifRequest);
  }).finally(() => worker.terminate());
}

/** A piece with nothing to measure still gets a place: a one-metre box. */
const unitBox: Box = { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] };

async function renderAll(viewport: ViewportHandle, current: StoreImagesJob, signal: AbortSignal) {
  const { pack } = current;
  const plan = planStoreImages(pack);
  if (plan.problem || !plan.scene) throw new Error(plan.problem ?? "The pack has no scene.");
  const showcase = plan.scene;
  const files: Array<[string, Uint8Array]> = [];
  let done = 0;
  const render = async (
    label: string,
    scene: PlaygroundScene,
    [width, height]: readonly [number, number],
    trace = false,
  ) => {
    update({ label, done });
    const image = decode(await viewport.render(pack, scene, width, height, { trace, signal }));
    done += 1;
    return image;
  };

  // The stills are traced, as playground captures are: the cover is what the user sees once
  // the view settles, and the pieces get real contact shadows. The turn is raster.
  const cover = await render(
    `Rendering the cover from ${showcase.name}`,
    coverScene(showcase),
    STORE_IMAGES.cover,
    true,
  );
  files.push(["cover.png", cover]);
  const sizes = await viewport.footprints(plan.pieces.map((piece) => piece.modelId));
  const boxes = plan.pieces.map((piece) => sizes.get(piece.modelId)?.box ?? unitBox);
  const square = [STORE_IMAGES.piece, STORE_IMAGES.piece] as const;
  for (const [index, piece] of plan.pieces.entries()) {
    const { object, camera } = pieceShot(piece.modelId, boxes[index]!);
    const image = await render(
      `Rendering ${piece.name}`,
      stageScene([object], camera),
      square,
      true,
    );
    files.push([piece.image, image]);
  }
  const { objects, camera } = gridShot(
    plan.pieces.map((piece, index) => ({ modelId: piece.modelId, box: boxes[index]! })),
    ...STORE_IMAGES.grid,
  );
  const grid = await render(
    "Rendering the grid",
    stageScene(objects, camera),
    STORE_IMAGES.grid,
    true,
  );
  files.push(["grid.png", grid]);
  const frames: Uint8Array[] = [];
  for (const scene of spinScenes(showcase))
    frames.push(await render(`Turning around ${showcase.name}`, scene, STORE_IMAGES.spin));
  update({ label: "Encoding the turn as a GIF", done });
  files.push(["spin.gif", await encodeSpin(frames, signal)]);
  files.push([
    STORE_IMAGES_MANIFEST,
    new TextEncoder().encode(
      `${JSON.stringify(storeImagesManifest(pack.name, plan.pieces), null, 2)}\n`,
    ),
  ]);
  update({ label: "Saving", done: done + 1 });
  signal.throwIfAborted();
  await window.catkit.saveStoreImages(current.folder, files);
  const url = (bytes: Uint8Array) =>
    URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/png" }));
  return { cover: url(cover), grid: url(grid) };
}

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const noop = () => {};
const noopAsync = async () => {};

/**
 * Renders the running store images out of sight, in a viewport of their own, so the user's
 * view, selection and camera stay as they are and they can keep working.
 */
export function StoreImagesRunner() {
  const current = useStoreImages();
  const running = current?.state === "running" ? current : null;
  const viewport = useRef<ViewportHandle>(null);
  const id = running?.id;
  // The first scene it shows; each image then shows its own.
  const scene = useMemo(() => (running ? planStoreImages(running.pack).scene : undefined), [id]);
  useEffect(() => {
    if (!running) return;
    // Started on the next task: a development build mounts effects twice, and only the
    // viewport that stays mounted can render.
    const start = setTimeout(() => {
      const signal = controller!.signal;
      renderAll(viewport.current!, running, signal).then(
        (previews) => update({ state: "done", endedAt: Date.now(), previews, label: "Saved" }),
        (cause: unknown) =>
          update(
            signal.aborted
              ? { state: "cancelled", endedAt: Date.now(), error: "Cancelled. Nothing was saved." }
              : { state: "failed", endedAt: Date.now(), error: message(cause) },
          ),
      );
    });
    return () => clearTimeout(start);
  }, [id]);
  if (!running || !scene) return null;
  return (
    <div className="agent-viewport" aria-hidden="true" inert>
      <StudioViewport
        background
        ref={viewport}
        pack={running.pack}
        mode="playground"
        model={undefined}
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

/** Re-renders each second while `active`, so the elapsed time ticks. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export const elapsed = (current: StoreImagesJob, now: number) =>
  clock(Math.round(((current.endedAt ?? now) - current.startedAt) / 1000));

/** The run's progress above the status bar, with Cancel, then where it saved and Show. */
export function StoreImagesCard({ packId }: { packId: string }) {
  const current = useStoreImages();
  const now = useNow(current?.state === "running");
  if (!current || current.dismissed || current.pack.id !== packId) return null;
  const { state } = current;
  const folderName = current.folder.split(/[\\/]/).at(-1);
  return (
    <div className="generation-card" data-state={state} role="status" aria-label="Store images">
      <span className="generation-card-icon">
        {state === "running" ? (
          <LoaderCircle size={16} className="spin" />
        ) : state === "done" ? (
          <Check size={16} />
        ) : (
          <CircleAlert size={16} />
        )}
      </span>
      <div className="generation-card-body">
        <strong>
          <Images size={13} aria-hidden="true" /> Store images · {current.pack.name}
        </strong>
        {state === "running" && (
          <>
            <span>
              {current.label} · {current.done} of {current.total} ·{" "}
              <span className="generation-clock">{elapsed(current, now)}</span>
            </span>
            <div
              className="generation-bar"
              role="progressbar"
              aria-label="Store images progress"
              aria-valuenow={current.done}
              aria-valuemin={0}
              aria-valuemax={current.total}
            >
              <i style={{ width: `${(current.done / current.total) * 100}%` }} />
            </div>
          </>
        )}
        {state === "done" && (
          <span title={current.folder}>
            Saved to {folderName} · {elapsed(current, now)}
          </span>
        )}
        {state !== "running" && state !== "done" && (
          <span className="generation-error">{current.error}</span>
        )}
      </div>
      <div className="generation-card-actions">
        {state === "running" && (
          <button type="button" className="small-button" onClick={storeImages.cancel}>
            Cancel
          </button>
        )}
        {state === "done" && (
          <button
            type="button"
            className="small-button"
            onClick={() => void window.catkit.showStoreImages(current.folder)}
          >
            Show
          </button>
        )}
        {state !== "running" && (
          <button
            type="button"
            className="generation-dismiss"
            aria-label="Dismiss"
            onClick={storeImages.dismiss}
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
}
