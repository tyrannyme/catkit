import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { notifyPackChanged, postToWindow, type StudioWindow } from "../../agent/lib/playground.ts";
import type { Graphics } from "../headless/browser.ts";
import { findBrowsers, type FoundBrowser } from "../headless/find-browser.ts";
import {
  BrowserEnded,
  startHeadlessRenderer,
  type HeadlessRenderer,
} from "../headless/renderer.ts";
import { savedPort } from "../main/ports.ts";
import { CatkitError } from "../shared/errors.ts";
import type { PlaygroundInput } from "../shared/playground-agent.ts";
import type { FilmRequest, FilmResult } from "../shared/scene-shots.ts";

/**
 * Draws what Blender doesn't: playground scenes and clips as the studio shows them, and
 * the turnarounds and showcase scene of a release. The engine calls it for one job at a
 * time. It starts whatever it needs on the first call, and a call that can't be served
 * throws a CatkitError: `renderer_unavailable` when nothing here can draw.
 */
export interface Renderer {
  /** Whether the last call drew without a GPU: the right shapes and colours in a plain light. */
  readonly plain: boolean;
  /** Draw a strip and encode a single effect on the headless page. */
  effects?(
    request: import("../shared/effects.ts").PreviewRequest,
    signal: AbortSignal,
  ): Promise<{ video: Buffer; result: import("../shared/effects.ts").PreviewResult }>;
  /** Inspects, grounds, frames or captures a scene, or plays a model's clips. */
  playground(input: PlaygroundInput, signal?: AbortSignal): Promise<unknown>;
  /** A model's turnaround sheet, as PNG bytes. */
  turnaround(
    packId: string,
    modelId: string,
    revisionId: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
  /** The showcase scene as one GLB, with the terrain the playground builds. */
  showcase(packId: string, sceneId: string, signal?: AbortSignal): Promise<Uint8Array>;
  /** Films a shot, always out of sight: it would hold the studio's window for the whole film. */
  film(
    request: FilmRequest,
    signal?: AbortSignal,
    onFrame?: (done: number, total: number) => void,
  ): Promise<FilmResult & { bytes?: Uint8Array | undefined }>;
  /** Ends what it started. The engine calls it once, after its last job. */
  close(): Promise<void>;
}

/** What a result says when its pictures were drawn without a GPU. */
export const plainPictures =
  "Drawn without a GPU, so light and shadows are plain: don't judge the lighting by it.";

const fromSource = import.meta.url.endsWith(".ts");

/** The built page: beside the engine's bundle, or where a checkout's own build puts it. */
function pageFolder(): string {
  const root = process.env.CATKIT_APP_ROOT ?? process.cwd();
  const folders = fromSource
    ? [fileURLToPath(new URL("../../dist/headless", import.meta.url))]
    : [fileURLToPath(new URL("page", import.meta.url)), path.join(root, "cli", "page")];
  const built = folders.find((folder) => fs.existsSync(path.join(folder, "headless.html")));
  if (built) return built;
  throw new CatkitError(
    "renderer_unavailable",
    "The page that draws scenes, clips and turnarounds is missing.",
    fromSource ? "Run `pnpm build:page`." : "Install CatKit again: its `cli` folder is incomplete.",
  );
}

const installBrowser =
  "Install Chrome, Edge or Chromium (in a container, such as `apt install chromium-headless-shell` on Debian) or set CATKIT_BROWSER to a browser's path, then make the same call again. Building, reviewing and exporting models that don't move work without one.";

export interface StartedRenderer {
  renderer: HeadlessRenderer;
  browser: FoundBrowser;
}

/** Starts the first browser on this computer that can draw, and says what is wrong with them if none can. */
export async function startRenderer(): Promise<StartedRenderer> {
  const pageRoot = pageFolder();
  const { CATKIT_GRAPHICS: graphics } = process.env;
  if (graphics && graphics !== "gpu" && graphics !== "software")
    throw new CatkitError("bad_input", "CATKIT_GRAPHICS must be gpu or software.");
  const failures: string[] = [];
  for (const browser of findBrowsers())
    try {
      const executable = browser.path;
      return {
        renderer: await startHeadlessRenderer({
          executable,
          pageRoot,
          graphics: (graphics || undefined) as Graphics | undefined,
        }),
        browser,
      };
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  throw new CatkitError(
    "renderer_unavailable",
    failures.length
      ? `No browser here could draw. ${failures.join(" ").slice(0, 1_500)}`
      : "Scenes, clips and turnarounds are drawn by a Chromium-based browser, and none was found.",
    installBrowser,
  );
}

/** Says which browser draws here and with what, as it proved by drawing. */
export async function checkRenderer(): Promise<string> {
  const { renderer, browser } = await startRenderer();
  const { software, backend, vendor, architecture } = renderer.drawing;
  await renderer.close();
  const by = software
    ? "without a GPU: correct shapes and colours, in plain light"
    : `on the GPU (${[vendor, architecture].filter(Boolean).join(" ")}, ${backend})`;
  return `${browser.source}, ${browser.path}, draws ${by}`;
}

/** Settles as the work does, or at once when the signal aborts; the work goes on. */
async function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * The studio's window while it is open on this library, so that you see the work; else its
 * viewport in a browser without a window: started when work comes, replaced after it
 * crashed, and stopped when nothing has used it for a while.
 */
export function createRenderer({
  studio = async () => undefined,
  start = async () => (await startRenderer()).renderer,
  idleMs = 5 * 60_000,
}: {
  studio?: () => Promise<StudioWindow | undefined>;
  start?: () => Promise<HeadlessRenderer>;
  idleMs?: number;
} = {}): Renderer {
  let current: Promise<HeadlessRenderer> | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let closed = false;
  let plain = false;

  const open = () => {
    if (closed) throw new CatkitError("interrupted", "CatKit's engine is stopping.");
    if (current) return current;
    const starting = start();
    const forget = () => {
      if (current === starting) current = undefined;
    };
    starting.then((renderer) => renderer.closed.then(forget), forget);
    return (current = starting);
  };
  const stop = async () => {
    clearTimeout(idleTimer);
    const stopping = current;
    current = undefined;
    const running = await stopping?.catch(() => undefined);
    await running?.close();
  };
  const draw = async <T>(
    signal: AbortSignal | undefined,
    work: (renderer: HeadlessRenderer) => Promise<T>,
  ): Promise<T> => {
    clearTimeout(idleTimer);
    const attempt = async () => {
      const renderer = await unlessAborted(open(), signal);
      plain = renderer.drawing.software;
      return work(renderer);
    };
    try {
      return await attempt().catch((error: unknown) => {
        if (!(error instanceof BrowserEnded) || closed) throw error;
        // Every command may run twice: grounding a grounded scene moves nothing.
        return attempt();
      });
    } catch (error) {
      if (!(error instanceof BrowserEnded)) throw error;
      throw new CatkitError(
        "failed",
        "The browser that draws pictures crashed twice on this.",
        "Try a smaller picture or scene, or another browser through CATKIT_BROWSER.",
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => void stop(), idleMs).unref();
    }
  };
  const file = async (
    signal: AbortSignal | undefined,
    work: (renderer: HeadlessRenderer) => Promise<{ bytes?: Buffer | undefined }>,
  ): Promise<Uint8Array> => {
    const { bytes } = await draw(signal, work);
    if (!bytes) throw new Error("The renderer sent no file.");
    return bytes;
  };

  return {
    get plain() {
      return plain;
    },
    async effects(request, signal) {
      const { result, bytes } = await draw(signal, (page) =>
        page.run("effects", [request], signal),
      );
      if (!bytes || !result) throw new Error("Missing effect preview");
      return { video: bytes, result: result as import("../shared/effects.ts").PreviewResult };
    },
    async playground(input, signal) {
      const window = await studio();
      plain = false;
      if (window) return postToWindow(input, window, signal);
      return (await draw(signal, (page) => page.run("playground", [input], signal))).result;
    },
    turnaround: (packId, modelId, revisionId, signal) =>
      file(signal, (page) => page.run("turnaround", [packId, modelId, revisionId], signal)),
    showcase: (packId, sceneId, signal) =>
      file(signal, (page) => page.run("showcase", [packId, sceneId], signal)),
    async film(request, signal, onFrame) {
      const { result, bytes } = await draw(signal, (page) =>
        page.run("film", [request], signal, onFrame),
      );
      if (!bytes && request.format !== "sheet") throw new Error("The renderer sent no film.");
      return { ...(result as FilmResult), bytes };
    },
    async close() {
      closed = true;
      await stop();
    },
  };
}

/**
 * The open studio window of this data folder, if there is one. It picks its token and
 * port when it starts, so they are read before every use.
 */
export function studioWindow(userData: string): StudioWindow | undefined {
  const port = savedPort(userData, "playground");
  const token = path.join(userData, "eve-token");
  return port && fs.existsSync(token)
    ? { origin: `http://127.0.0.1:${port}`, token: fs.readFileSync(token, "utf8").trim() }
    : undefined;
}

/** The studio's window, if it is open on this library: it only knows the packs of its own. */
export async function openStudio(
  library: string,
  userData: string,
): Promise<StudioWindow | undefined> {
  const window = studioWindow(userData);
  if (!window) return undefined;
  const open = await fetch(`${window.origin}/library`, {
    headers: { Authorization: `Bearer ${window.token}` },
    signal: AbortSignal.timeout(1_000),
  })
    .then((response) => response.json() as Promise<{ library?: unknown }>)
    .catch(() => undefined);
  return open?.library === path.resolve(library) ? window : undefined;
}

/** Tells an open studio window to reload the pack. */
export async function tellStudio(userData: string, packId: string, operation: string) {
  const window = studioWindow(userData);
  if (window) await notifyPackChanged(packId, operation, window);
}
