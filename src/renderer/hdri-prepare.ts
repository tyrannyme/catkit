import { DataUtils } from "three";
import { fitHdri, prepareHdri, type HdriImage } from "../shared/hdri.ts";
import { decodeHdri } from "../shared/hdri-decode.ts";

/** The path tracer's copy is smaller: the sun is out of it, so the sky is smooth. */
export const TRACE_WIDTH = 2048;

export type HdriMaps = {
  width: number;
  height: number;
  /** The prepared map (sun clipped, scaled) in half float RGBA, for the backdrop and reflections. */
  half: Uint16Array;
  /** The same map at most {@link TRACE_WIDTH} wide, in float, for the path tracer. */
  trace: HdriImage;
};

/** Decodes and prepares an HDRI file where it stands. The worker runs exactly this. */
export function prepareHdriMaps(bytes: Uint8Array): HdriMaps {
  const prepared = prepareHdri(decodeHdri(bytes));
  const half = new Uint16Array(prepared.data.length);
  for (let index = 0; index < half.length; index++)
    half[index] = DataUtils.toHalfFloat(prepared.data[index]!);
  return {
    width: prepared.width,
    height: prepared.height,
    half,
    trace: fitHdri(prepared, TRACE_WIDTH),
  };
}

type Reply = { maps: HdriMaps } | { error: string };

/**
 * Decodes and prepares an HDRI in a Web Worker, so a 4K map doesn't hold the main
 * thread for a second. The decoded pixels come back by transfer, not copy. Where
 * workers are missing (Node, tests) or fail to start, it runs inline. Aborting
 * terminates the worker at once and rejects, so a map nobody wants any more stops
 * costing memory and CPU.
 */
export function prepareHdriOffThread(bytes: Uint8Array, signal?: AbortSignal): Promise<HdriMaps> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (typeof Worker === "undefined") return Promise.resolve().then(() => prepareHdriMaps(bytes));
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./hdri-worker.ts", import.meta.url), { type: "module" });
    } catch {
      resolve(prepareHdriMaps(bytes));
      return;
    }
    const abort = () => {
      worker.terminate();
      reject(signal!.reason);
    };
    const done = () => {
      signal?.removeEventListener("abort", abort);
      worker.terminate();
    };
    signal?.addEventListener("abort", abort, { once: true });
    worker.onmessage = (event: MessageEvent<Reply>) => {
      done();
      if ("error" in event.data) reject(new Error(event.data.error));
      else resolve(event.data.maps);
    };
    // The script itself failed to load or start; the file is fine, so decode it here.
    worker.onerror = (event) => {
      done();
      console.warn("[catkit] HDRI worker failed, decoding inline:", event.message);
      try {
        resolve(prepareHdriMaps(bytes));
      } catch (cause) {
        reject(cause);
      }
    };
    // The file is copied in (a few MB, and kept for the inline fallback); the pixels come back by transfer.
    worker.postMessage(bytes);
  });
}
