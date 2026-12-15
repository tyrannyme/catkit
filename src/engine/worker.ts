import fs from "node:fs";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { decodePng } from "../../agent/lib/glb-palette.ts";
import { encodePng, shrink } from "../../agent/lib/image-limits.ts";
import type { ArchiveRun } from "../main/project-archives.ts";
import { writeStorePack, type Showcase } from "../main/store-pack.ts";
import {
  exportBackup,
  getPack,
  prepareStorePack,
  recordRelease,
  restoreBackup,
} from "../main/store.ts";
import { digestOf } from "../main/zip.ts";
import { CatkitError, errorInfo, type ErrorInfo } from "../shared/errors.ts";
import type { Pack } from "../shared/pack.ts";
import { planStorePack } from "../shared/store-pack.ts";
import { inputHash } from "./jobs.ts";

/** Digits as three columns by five rows, so a sheet's cells can be numbered without a font. */
const digitRows: Record<string, number[]> = {
  "0": [7, 5, 5, 5, 7],
  "1": [2, 6, 2, 2, 7],
  "2": [7, 1, 7, 4, 7],
  "3": [7, 1, 7, 1, 7],
  "4": [5, 5, 7, 1, 1],
  "5": [7, 4, 7, 1, 7],
  "6": [7, 4, 7, 5, 7],
  "7": [7, 1, 1, 1, 1],
  "8": [7, 5, 7, 5, 7],
  "9": [7, 5, 7, 1, 7],
};

/** How a sheet lays out its images, all of one size. */
export interface SheetLayout {
  columns: number;
  width: number;
  height: number;
  /** The number on each image; 1, 2, 3… without them. */
  numbers?: number[];
}

/** Puts images in a grid, each with its number in the corner. */
function numberedSheet(images: Uint8Array[], layout: SheetLayout): Uint8Array {
  const { columns, numbers, ...cell } = layout;
  const width = cell.width * Math.min(columns, images.length);
  const height = cell.height * Math.ceil(images.length / columns);
  const pixels = new Uint8Array(width * height * 4).fill(255);
  const fill = (left: number, top: number, size: number, shade: number) => {
    for (let y = top; y < top + size; y += 1)
      for (let x = left; x < left + size; x += 1)
        pixels.fill(shade, (y * width + x) * 4, (y * width + x) * 4 + 3);
  };
  images.forEach((bytes, index) => {
    const left = (index % columns) * cell.width;
    const top = Math.floor(index / columns) * cell.height;
    const { rgba, ...size } = decodePng(bytes);
    const small = shrink(rgba, size, cell);
    for (let y = 0; y < cell.height; y += 1)
      pixels.set(
        small.subarray(y * cell.width * 4, (y + 1) * cell.width * 4),
        ((top + y) * width + left) * 4,
      );
    const dot = 6;
    for (const [place, digit] of [...String(numbers?.[index] ?? index + 1)].entries())
      for (let row = 0; row < 7; row += 1)
        for (let column = 0; column < 5; column += 1) {
          const inked = (digitRows[digit]![row - 1] ?? 0) & (8 >> column);
          fill(left + (place * 4 + column) * dot, top + row * dot, dot, inked ? 0 : 255);
        }
  });
  return encodePng(pixels, { width, height });
}

/** What a release is made of, to tell whether it changed between rendering and packing. */
export function releaseContents(pack: Pack, wip: boolean): string {
  const { pieces, scene } = planStorePack(pack, { wip });
  const objects = pack.scenes.find(({ id }) => id === scene?.sceneId);
  return inputHash([pieces.map(({ revisionId, files }) => [revisionId, files]), objects]);
}

/** Work that would hold up every other caller: zips, hashes and large images. */
const tasks = {
  async backup(run: ArchiveRun, packId: string, destination: string, overwrite: boolean) {
    await exportBackup(packId, destination, { ...run, overwrite });
    return { bytes: fs.statSync(destination).size };
  },
  async restore(run: ArchiveRun, archive: string) {
    const { id, name } = await restoreBackup(archive, run);
    return { packId: id, name };
  },
  async release(
    run: ArchiveRun,
    request: {
      packId: string;
      showcase: Showcase;
      version: string;
      wip: boolean;
      zip: string;
      overwrite: boolean;
      contents: string;
    },
  ) {
    const { packId, showcase, version, wip, zip, overwrite, contents } = request;
    const { files, pieces } = await prepareStorePack(packId, showcase, version, undefined, wip);
    if (releaseContents(getPack(packId), wip) !== contents)
      throw new CatkitError(
        "conflict",
        "The pack changed while its release was being built, so nothing was written.",
        "Make the same call again.",
      );
    await writeStorePack(files, pieces, zip, { ...run, overwrite });
    const digest = digestOf(zip);
    // A draft isn't a release: History, and the version it suggests next, stay as they were.
    if (!wip) recordRelease(packId, version, zip, files, pieces, digest);
    return { files: Object.keys(files).length, ...digest };
  },
  sheet: (_run: ArchiveRun, images: string[], destination: string, layout: SheetLayout) => {
    const bytes = images.map((file) => fs.readFileSync(file));
    fs.writeFileSync(destination, numberedSheet(bytes, layout));
  },
};
type Tasks = typeof tasks;
type Input<Name extends keyof Tasks> =
  Parameters<Tasks[Name]> extends [ArchiveRun, ...infer Rest] ? Rest : never;
type Message = { progress: [number, number] } | { result: unknown } | { error: ErrorInfo };

const running = new Map<Worker, Promise<unknown>>();
const stop = "stop";
// The app's main process is bundled as CommonJS, which has no import.meta.
const thisFile = import.meta.filename ?? __filename;

/** Runs a task on a thread of its own. Aborting `signal` lets it clean up before it ends. */
export function inWorker<Name extends keyof Tasks>(
  task: Name,
  input: Input<Name>,
  { signal, onProgress }: ArchiveRun = {},
): Promise<Awaited<ReturnType<Tasks[Name]>>> {
  signal?.throwIfAborted();
  const worker = new Worker(thisFile, {
    workerData: { catkitTask: task, input },
  });
  const abort = () => worker.postMessage(stop);
  signal?.addEventListener("abort", abort, { once: true });
  const work = new Promise<never>((resolve, reject) => {
    worker.on("message", (message: Message) => {
      if ("progress" in message) return onProgress?.(...message.progress);
      if ("result" in message) return resolve(message.result as never);
      const { error } = message;
      reject(new CatkitError(error.code, error.message, error.next, error.details));
    });
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`The ${task} worker ended with code ${code}.`)));
  }).finally(() => {
    signal?.removeEventListener("abort", abort);
    running.delete(worker);
  });
  running.set(worker, work);
  return work;
}

/** Stops every task, and waits until each has removed what it had half made. */
export async function stopWorkers(): Promise<void> {
  for (const worker of running.keys()) worker.postMessage(stop);
  await Promise.allSettled(running.values());
}

const given = isMainThread
  ? undefined
  : (workerData as { catkitTask?: keyof Tasks; input: never[] } | null);
if (given?.catkitTask) {
  const port = parentPort!;
  const reply = (message: Message) => port.postMessage(message);
  const stopped = new AbortController();
  port.once("message", () =>
    stopped.abort(new CatkitError("cancelled", "It was cancelled before it was done.")),
  );
  const task = tasks[given.catkitTask] as (run: ArchiveRun, ...input: never[]) => unknown;
  const run: ArchiveRun = {
    signal: stopped.signal,
    onProgress: (done, total) => reply({ progress: [done, total] }),
  };
  void (async () => task(run, ...given.input))()
    .then(
      (result) => reply({ result }),
      (cause) =>
        reply({ error: errorInfo(stopped.signal.aborted ? stopped.signal.reason : cause) }),
    )
    // Waiting for a request to stop would keep the thread.
    .finally(() => port.close());
}
