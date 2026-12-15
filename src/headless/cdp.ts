import type { Readable, Writable } from "node:stream";

type Reply = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string };
  sessionId?: string;
};

/** The browser is gone, or going: it can't be asked anything more. */
export class PipeClosed extends Error {}

/**
 * The DevTools protocol over `--remote-debugging-pipe`: JSON messages ending in a zero
 * byte. Unlike a debugging port, nothing else on the machine can connect to it.
 */
export function connectPipe(
  input: Writable,
  output: Readable,
  onEvent: (method: string, params: Record<string, unknown>) => void = () => {},
) {
  let lastId = 0;
  let closed: Error | undefined;
  let chunks: Buffer[] = [];
  const pending = new Map<number, { resolve(value: unknown): void; reject(cause: Error): void }>();
  const receive = (message: Reply) => {
    if (message.id === undefined) {
      if (message.method) onEvent(message.method, message.params ?? {});
      return;
    }
    const call = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) call?.reject(new Error(message.error.message ?? "The browser refused."));
    else call?.resolve(message.result);
  };
  output.on("data", (data: Buffer) => {
    let start = 0;
    for (let end = data.indexOf(0); end >= 0; end = data.indexOf(0, start)) {
      chunks.push(data.subarray(start, end));
      const text = Buffer.concat(chunks).toString("utf8");
      chunks = [];
      start = end + 1;
      receive(JSON.parse(text) as Reply);
    }
    if (start < data.length) chunks.push(data.subarray(start));
  });
  const close = () => {
    closed ??= new PipeClosed("The browser closed.");
    for (const call of pending.values()) call.reject(closed);
    pending.clear();
    // A browser without its pipe quits, also where the process we started was only a script
    // around it, as on Debian.
    input.destroy();
    output.destroy();
  };
  output.on("close", close);
  output.on("error", close);
  input.on("error", close);
  return {
    send<T = unknown>(method: string, params: object = {}, sessionId?: string): Promise<T> {
      if (closed) return Promise.reject(closed);
      return new Promise<T>((resolve, reject) => {
        const id = ++lastId;
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
        input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
      });
    },
    close,
  };
}

export type CdpPipe = ReturnType<typeof connectPipe>;
