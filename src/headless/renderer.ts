import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { getPackText, readAssetBytes, replaceScene } from "../main/store.ts";
import type { Drawing, PageCommands, PageReply } from "../shared/headless-page.ts";
import { launchBrowser, type Graphics, type HeadlessBrowser } from "./browser.ts";
import { PipeClosed } from "./cdp.ts";

/**
 * How long one command may take, or a film may go without a new frame. A GPU answers in
 * seconds; a small machine without one can need 20 for a big scene.
 */
const commandTimeoutMs = 120_000;

type OnFrame = (done: number, total: number) => void;

/** The browser ended under a command, which another browser may yet finish. */
export class BrowserEnded extends Error {}

/**
 * Waits for the page and for a frame that really shows what was drawn. A browser's GPU
 * process can refuse its first callers while it settles, and WebGL may answer before
 * WebGPU does, so anything but a WebGPU answer is asked again for a moment.
 */
const probeExpression = `(async () => {
  const limit = performance.now() + 20000;
  while (!window.catkitHeadless) {
    if (performance.now() > limit) throw new Error("The renderer's page did not start.");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  let drawing = null;
  for (let attempt = 0; attempt < 15; attempt++) {
    drawing = (await catkitHeadless.probe()) ?? drawing;
    if (drawing?.backend === "WebGPU") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return drawing;
})()`;

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
};

/**
 * The page and the packs it draws, for the headless browser alone: every path starts
 * with a secret, since other programs on the machine can reach a loopback port.
 */
export async function servePage(pageRoot: string) {
  const secret = crypto.randomBytes(24).toString("base64url");
  const uploads = new Map<string, Buffer>();
  const watched = new Map<string, OnFrame>();
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const [, key, ...parts] = url.pathname.split("/");
      if (key !== secret) return void response.writeHead(404).end();
      const [kind, id = "", action] = parts;
      const send = (type: string, bytes: string | Buffer) => {
        response.writeHead(200, { "Content-Type": type }).end(bytes);
      };
      const body = async () => Buffer.concat(await request.toArray());
      if (kind === "uploads" && request.method === "POST") {
        uploads.set(id, await body());
        return void response.writeHead(204).end();
      }
      if (kind === "progress" && request.method === "POST") {
        const [done = 0, total = 0] = (await body()).toString("utf8").split(" ").map(Number);
        watched.get(id)?.(done, total);
        return void response.writeHead(204).end();
      }
      if (kind === "packs" && !action) return send("application/json", getPackText(id));
      if (kind === "packs" && action === "file")
        return send(
          "application/octet-stream",
          readAssetBytes(id, url.searchParams.get("path") ?? ""),
        );
      if (kind === "packs" && action === "scene" && request.method === "POST") {
        const change = JSON.parse((await body()).toString("utf8")) as {
          expected: Parameters<typeof replaceScene>[1];
          next: Parameters<typeof replaceScene>[2];
          revisions?: Record<string, string>;
        };
        replaceScene(id, change.expected, change.next, change.revisions);
        return send("application/json", getPackText(id));
      }
      const file = path.join(pageRoot, ...parts);
      if (!file.startsWith(pageRoot + path.sep)) return void response.writeHead(404).end();
      send(types[path.extname(file)] ?? "application/octet-stream", fs.readFileSync(file));
    } catch (cause) {
      response
        .writeHead(request.method === "GET" ? 404 : 409)
        .end(cause instanceof Error ? cause.message : String(cause));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/${secret}/`,
    /** What a command uploaded, once. */
    take(id: string): Buffer | undefined {
      const bytes = uploads.get(id);
      uploads.delete(id);
      return bytes;
    },
    /** Tells `onFrame` how far the command is, until the returned function is called. */
    watch(id: string, onFrame: OnFrame): () => void {
      watched.set(id, onFrame);
      return () => void watched.delete(id);
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

export interface HeadlessRenderer {
  drawing: Drawing;
  /** Settles when the browser has ended, however it did. */
  closed: Promise<void>;
  /** What the command returned, or the bytes it uploaded. The page runs one at a time. */
  run<Name extends keyof PageCommands>(
    command: Name,
    given: Parameters<PageCommands[Name]>,
    signal?: AbortSignal,
    onFrame?: OnFrame,
  ): Promise<{ result?: unknown; bytes?: Buffer | undefined }>;
  close(): Promise<void>;
}

/**
 * Starts a headless browser on the studio's offscreen viewport. The GPU is tried first; a
 * machine without one gets a second, software launch.
 */
export async function startHeadlessRenderer(options: {
  executable: string;
  /** The folder of the built page. */
  pageRoot: string;
  graphics?: Graphics | undefined;
}): Promise<HeadlessRenderer> {
  const { executable, pageRoot, graphics } = options;
  const page = await servePage(pageRoot);
  let browser: HeadlessBrowser | undefined;
  try {
    const start = async (graphics: Graphics) => {
      browser = await launchBrowser(executable, graphics);
      const session = await browser.open(`${page.url}headless.html?timeout=${commandTimeoutMs}`);
      const drawing = await browser.evaluate<Drawing | null>(session, probeExpression);
      return { browser, session, drawing };
    };
    let started = await start(graphics ?? "gpu");
    if (!graphics && (!started.drawing || started.drawing.software)) {
      await started.browser.close();
      started = await start("software");
    }
    const { browser: running, session, drawing } = started;
    if (!drawing) throw new Error(`${executable} can draw neither WebGPU nor WebGL here.`);
    const closed = running.closed.then(() => page.close());
    return {
      drawing,
      closed,
      async run(command, given, signal, onFrame) {
        signal?.throwIfAborted();
        const id = crypto.randomUUID();
        const cancel = () =>
          void running
            .evaluate(session, `catkitHeadless.cancel(${JSON.stringify(id)})`)
            .catch(() => undefined);
        const { promise: stopped, reject } = Promise.withResolvers<never>();
        const abort = () => {
          cancel();
          reject(signal!.reason);
        };
        signal?.addEventListener("abort", abort, { once: true });
        const stopPage = () => {
          // A page that doesn't answer won't answer the next command either.
          reject(new Error("The renderer didn't answer within two minutes, so it was stopped."));
          void running.close();
        };
        let timer = setTimeout(stopPage, commandTimeoutMs + 5_000);
        const unwatch = page.watch(id, (done, total) => {
          clearTimeout(timer);
          timer = setTimeout(stopPage, commandTimeoutMs + 5_000);
          onFrame?.(done, total);
        });
        const expression = `catkitHeadless.run(${[id, command, given].map((value) => JSON.stringify(value)).join()})`;
        try {
          const reply = await Promise.race([
            running.evaluate<PageReply>(session, expression).catch(async (cause: unknown) => {
              if (!(cause instanceof PipeClosed)) throw cause;
              // The pipe closes before the process is seen to end, seconds before on a busy machine.
              await running.close();
              await closed;
              throw new BrowserEnded("The browser ended.", { cause });
            }),
            stopped,
          ]);
          if (!reply.ok) throw new Error(reply.error);
          return { result: reply.result, bytes: page.take(id) };
        } finally {
          unwatch();
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
        }
      },
      async close() {
        await running.close();
        await closed;
      },
    };
  } catch (cause) {
    await browser?.close();
    page.close();
    throw cause;
  }
}
