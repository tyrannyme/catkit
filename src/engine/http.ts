import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import { CatkitError, errorInfo } from "../shared/errors.ts";
import type { Engine, EngineEvent } from "./engine.ts";
import type { CallRequest, Health } from "./protocol.ts";

const largestBody = 16 * 1024 * 1024;

async function readBody(request: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > largestBody)
      throw new CatkitError(
        "bad_input",
        "The request is larger than 16 MB.",
        "Pass files by path.",
      );
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

const sameText = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The engine's API for CatKit's own commands and app, on this machine only. Not for web
 * pages: any page can send requests to localhost, so each one needs the token from the
 * library's folder, must ask for this very address, and may not come from an origin.
 */
export function serveEngine(
  engine: Engine,
  options: { token: string; health(): Health; stop(): void },
): Promise<http.Server & { port: number }> {
  const authorised = (request: http.IncomingMessage, port: number) =>
    request.headers.origin === undefined &&
    [`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host ?? "") &&
    sameText(request.headers.authorization ?? "", `Bearer ${options.token}`);

  const server = http.createServer((request, response) => {
    const { port } = server.address() as { port: number };
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const handle = async () => {
      if (!authorised(request, port)) return send(403, { error: "Not allowed." });
      const route = `${request.method} ${request.url}`;
      if (route === "GET /health") return send(200, options.health());
      if (route === "GET /events") {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        });
        response.write(": connected\n\n");
        const forward = (event: EngineEvent) =>
          response.write(`data: ${JSON.stringify(event)}\n\n`);
        engine.events.on("event", forward);
        return void response.once("close", () => engine.events.off("event", forward));
      }
      const body = (await readBody(request)) as Record<string, unknown>;
      if (route === "POST /stop") {
        const stopping = !body.ifIdle || engine.closeIfIdle();
        send(200, { stopping });
        if (stopping) response.once("finish", options.stop);
        return;
      }
      const name = /^POST \/api\/([a-z0-9_]+)$/.exec(route)?.[1];
      if (!name) return send(404, { error: "No such address." });
      // It stopped taking work a moment ago; the caller finds or starts the next engine.
      if (engine.closed) return send(503, { error: "The engine is stopping." });
      send(200, await engine.call(name, body as unknown as CallRequest));
    };
    handle().catch((error: unknown) => send(200, { ok: false, error: errorInfo(error) }));
  });
  // A call may wait 45 seconds for its job.
  server.requestTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () =>
      resolve(Object.assign(server, { port: (server.address() as { port: number }).port })),
    );
  });
}
