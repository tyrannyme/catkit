import crypto from "node:crypto";
import http from "node:http";
import { errorInfo, type ErrorInfo } from "../shared/errors.ts";
import {
  playgroundInputSchema,
  playgroundMaxResponseBytes,
  playgroundQueueMs,
  playgroundTimeoutMs,
  type PlaygroundInput,
  type PlaygroundReply,
  type PlaygroundRequest,
} from "../shared/playground-agent.ts";

export interface PlaygroundTarget {
  id: number;
  send(request: PlaygroundRequest): void;
  cancel?(requestId: string): void;
}

/**
 * One command per renderer at a time; others wait in order, since several
 * conversations can use the viewport at once. Replies are bound to both the
 * request and its sender. A request's timeout starts when the renderer gets it.
 */
export function createPlaygroundBroker(
  timeoutMs = playgroundTimeoutMs,
  queueMs = playgroundQueueMs,
) {
  type Resolve = (reply: PlaygroundReply) => void;
  const pending = new Map<
    number,
    {
      requestId: string;
      resolve: Resolve;
      timer: ReturnType<typeof setTimeout>;
      cleanup(): void;
      cancel(): void;
    }
  >();
  const waiting = new Map<number, Array<{ start(): void; fail(reply: PlaygroundReply): void }>>();
  const finish = (senderId: number, reply: PlaygroundReply, cancel = false) => {
    const entry = pending.get(senderId);
    if (!entry) return;
    pending.delete(senderId);
    clearTimeout(entry.timer);
    entry.cleanup();
    if (cancel) {
      try {
        entry.cancel();
      } catch {
        /* A closed renderer cannot receive cancellation. */
      }
    }
    entry.resolve(reply);
    const queue = waiting.get(senderId);
    const next = queue?.shift();
    if (!queue?.length) waiting.delete(senderId);
    next?.start();
  };
  const failWaiting = (senderId: number, reply: PlaygroundReply) => {
    const queue = waiting.get(senderId) ?? [];
    waiting.delete(senderId);
    for (const waiter of queue) waiter.fail(reply);
  };
  const start = (
    target: PlaygroundTarget,
    input: PlaygroundInput,
    signal: AbortSignal | undefined,
    resolve: Resolve,
  ) => {
    if (signal?.aborted) {
      resolve({ ok: false, error: "Playground command cancelled." });
      return;
    }
    const requestId = crypto.randomUUID();
    const timer = setTimeout(
      () =>
        finish(
          target.id,
          {
            ok: false,
            error: "The playground did not become ready in time. Reopen the pack and retry.",
          },
          true,
        ),
      timeoutMs,
    );
    const abort = () =>
      finish(target.id, { ok: false, error: "Playground command cancelled." }, true);
    pending.set(target.id, {
      requestId,
      resolve,
      timer,
      cleanup: () => signal?.removeEventListener("abort", abort),
      cancel: () => target.cancel?.(requestId),
    });
    signal?.addEventListener("abort", abort, { once: true });
    try {
      target.send({ ...input, requestId });
    } catch (error) {
      finish(target.id, {
        ok: false,
        error: error instanceof Error ? error.message : "Playground unavailable.",
      });
    }
  };
  return {
    request(
      target: PlaygroundTarget,
      input: PlaygroundInput,
      signal?: AbortSignal,
    ): Promise<PlaygroundReply> {
      if (signal?.aborted)
        return Promise.resolve({ ok: false, error: "Playground command cancelled." });
      return new Promise((resolve) => {
        if (!pending.has(target.id)) {
          start(target, input, signal, resolve);
          return;
        }
        const leave = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          const queue = waiting.get(target.id);
          const index = queue?.indexOf(waiter) ?? -1;
          if (index >= 0) queue!.splice(index, 1);
          if (queue && !queue.length) waiting.delete(target.id);
        };
        const waiter = {
          start() {
            leave();
            start(target, input, signal, resolve);
          },
          fail(reply: PlaygroundReply) {
            leave();
            resolve(reply);
          },
        };
        const abort = () => waiter.fail({ ok: false, error: "Playground command cancelled." });
        const timer = setTimeout(
          () =>
            waiter.fail({
              ok: false,
              error:
                "The playground stayed busy with other conversations' commands. Retry in a moment.",
            }),
          queueMs,
        );
        signal?.addEventListener("abort", abort, { once: true });
        waiting.set(target.id, [...(waiting.get(target.id) ?? []), waiter]);
      });
    },
    reply(senderId: number, requestId: unknown, reply: unknown): boolean {
      if (typeof requestId !== "string" || pending.get(senderId)?.requestId !== requestId)
        return false;
      if (!reply || typeof reply !== "object" || !("ok" in reply)) return false;
      if (reply.ok === false && "error" in reply && typeof reply.error === "string") {
        finish(senderId, { ok: false, error: reply.error.slice(0, 2000) });
        return true;
      }
      if (
        reply.ok !== true ||
        !("result" in reply) ||
        !reply.result ||
        typeof reply.result !== "object"
      )
        return false;
      try {
        if (Buffer.byteLength(JSON.stringify(reply)) > playgroundMaxResponseBytes) {
          finish(senderId, {
            ok: false,
            error: "Playground response is too large. Capture at a smaller resolution.",
          });
          return true;
        }
      } catch {
        return false;
      }
      finish(senderId, reply as PlaygroundReply);
      return true;
    },
    disconnect(senderId: number) {
      const closed = { ok: false as const, error: "The playground window closed or reloaded." };
      failWaiting(senderId, closed);
      finish(senderId, closed, true);
    },
    close() {
      const closing = { ok: false as const, error: "CatKit is shutting down." };
      for (const senderId of waiting.keys()) failWaiting(senderId, closing);
      for (const senderId of pending.keys()) finish(senderId, closing, true);
    },
  };
}

/** A short request's text. */
async function textOf(request: http.IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 8 * 1024) break;
  }
  return body;
}

export async function startPlaygroundAgent(options: {
  token: string;
  /** The folder whose packs the window has. */
  library?: string;
  target(): PlaygroundTarget | undefined;
  /** An agent outside CatKit's chat, such as the MCP server, changed a pack. */
  onPackChanged?(packId: string, tool?: string): void;
  /** `catkit open` asks for the window. Returns the name of the pack it shows. */
  onOpen?(request: { library?: unknown; pack?: unknown }): string | undefined;
  port?: number;
  timeoutMs?: number;
}) {
  const broker = createPlaygroundBroker(options.timeoutMs);
  const server = http.createServer(async (request, response) => {
    const send = (status: number, reply: PlaygroundReply) => {
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(reply));
    };
    const auth = Buffer.from(request.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${options.token}`);
    if (auth.length !== expected.length || !crypto.timingSafeEqual(auth, expected)) {
      send(401, { ok: false, error: "Unauthorized." });
      return;
    }
    if (request.method === "GET" && request.url === "/library") {
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ library: options.library }));
      return;
    }
    if (request.method === "POST" && request.url === "/pack-changed") {
      try {
        const { packId, tool } = JSON.parse(await textOf(request)) as {
          packId?: unknown;
          tool?: unknown;
        };
        if (typeof packId !== "string" || !/^[a-f0-9-]{36}$/.test(packId)) throw new SyntaxError();
        // The tool's name labels its scene change in the undo history.
        const named = typeof tool === "string" && /^[a-z0-9_]{1,64}$/.test(tool) ? tool : undefined;
        options.onPackChanged?.(packId, named);
        response.writeHead(204).end();
      } catch {
        send(400, { ok: false, error: "Invalid pack change." });
      }
      return;
    }
    if (request.method === "POST" && request.url === "/open") {
      let answer: { ok: true; pack?: string | undefined } | { ok: false; error: ErrorInfo };
      try {
        answer = { ok: true, pack: options.onOpen?.(JSON.parse(await textOf(request)) as object) };
      } catch (error) {
        answer = { ok: false, error: errorInfo(error) };
      }
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer));
      return;
    }
    if (request.method !== "POST" || request.url !== "/playground") {
      send(404, { ok: false, error: "Unknown playground endpoint." });
      return;
    }
    const abort = new AbortController();
    response.on("close", () => {
      if (!response.writableEnded) abort.abort();
    });
    try {
      let length = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk);
        length += bytes.length;
        if (length > 128 * 1024) {
          send(413, { ok: false, error: "Playground request is too large." });
          return;
        }
        chunks.push(bytes);
      }
      const parsed = playgroundInputSchema.safeParse(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
      if (!parsed.success) {
        send(400, { ok: false, error: "Invalid playground command." });
        return;
      }
      const target = options.target();
      if (!target) {
        send(503, { ok: false, error: "Open a pack in CatKit to use the playground." });
        return;
      }
      const result = await broker.request(target, parsed.data, abort.signal);
      send(result.ok ? 200 : 409, result);
    } catch (error) {
      send(400, {
        ok: false,
        error:
          error instanceof SyntaxError ? "Invalid JSON." : "Could not execute playground command.",
      });
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 4218, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not bind playground bridge.");
  return {
    port: address.port,
    origin: `http://127.0.0.1:${address.port}`,
    reply: broker.reply,
    disconnect: broker.disconnect,
    close() {
      broker.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
