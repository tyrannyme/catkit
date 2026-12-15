import net from "node:net";
import { CatkitError } from "../../src/shared/errors.ts";
import { currentInvocation, type BlenderConnection } from "../../src/engine/context.ts";

/** Blender may still be running the job: CatKit stopped waiting, not Blender. */
const stillRunning = Symbol("blender job may still be running");
export const mayStillRun = (error: unknown) => error instanceof Error && stillRunning in error;

/** The largest reply CatKit reads; a job that prints more is cut off. */
const replyLimit = 4 * 1024 * 1024;

/** A closed connection with no reply: Blender quit, or dropped the client. */
const noReply =
  "Blender closed the connection without answering. The Blender operation may still be running; inspect Blender before retrying.";

type Reply = { status?: unknown; result?: unknown; message?: unknown };

/**
 * A job that ran past its time limit. Its own class so the tools can tell a slow
 * script from a broken one and don't ask the agent to rewrite code that only took long.
 */
export class BlenderTimeoutError extends CatkitError {
  constructor(timeoutMs: number) {
    super(
      "blender_timeout",
      `The Blender job ran past CatKit's ${Math.round(timeoutMs / 1000)} s time limit and was abandoned, so no revision was saved; the script may be correct, just too slow. Make it cheaper (fewer subdivisions, modifiers or loops over vertices) or split the work into stages saved by separate calls, then retry.`,
      "Make the script cheaper, or allow it more time with timeoutSeconds (up to 600).",
    );
    this.name = "BlenderTimeoutError";
  }
}

/** Runs Python in Blender and returns what it printed, waiting in the engine for a Blender's turn. */
export async function callBlender(
  code: string,
  options: {
    timeoutMs?: number;
    abortSignal?: AbortSignal | undefined;
    /** What the job does, short, for those queued behind it: "Golem build". */
    subject?: string | undefined;
  } = {},
): Promise<string> {
  options.abortSignal?.throwIfAborted();
  const run = async (connection: BlenderConnection, timeoutMs?: number) => {
    const reply = (await sendCommand(
      { type: "execute_code", params: { code } },
      { ...(timeoutMs !== undefined && { timeoutMs }), ...options, connection },
    )) as { result?: unknown } | null;
    return `Code executed successfully: ${reply?.result ?? ""}`;
  };
  const invocation = currentInvocation();
  if (invocation)
    return invocation.blender(options.subject ?? "Blender job", run, options.abortSignal);
  // Scripts and tests that start no engine name the Blender they brought.
  const port = Number(process.env.CATKIT_BLENDER_PORT);
  if (!port)
    throw new Error("Blender jobs run in CatKit's engine, or on CATKIT_BLENDER_PORT without one.");
  return run({ host: "127.0.0.1", port });
}

/**
 * Sends one command to Blender's socket and reads its reply: one JSON object
 * each way, with no framing, so the reply is complete once it parses. Blender
 * keeps the connection open, so CatKit closes it.
 */
export function sendCommand(
  command: { type: string; params: Record<string, string> },
  options: {
    timeoutMs?: number;
    abortSignal?: AbortSignal | undefined;
    connection: BlenderConnection;
  },
): Promise<unknown> {
  options.abortSignal?.throwIfAborted();
  const { host, port, token } = options.connection;
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const chunks: Buffer[] = [];
    let size = 0;
    let connected = false;
    let settled = false;
    const finish = (error: Error | undefined, result?: unknown, mayStillRun = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.abortSignal?.removeEventListener("abort", onAbort);
      socket.destroy();
      if (!error) return resolve(result);
      if (mayStillRun) Object.assign(error, { [stillRunning]: true });
      reject(error);
    };
    const onAbort = () =>
      finish(
        new Error(
          "Blender request was cancelled. The Blender operation may still be running; inspect Blender before retrying. No revision was saved.",
        ),
        undefined,
        true,
      );
    const timeoutMs = options.timeoutMs ?? 180_000;
    const timeout = setTimeout(
      () => finish(new BlenderTimeoutError(timeoutMs), undefined, true),
      timeoutMs,
    );
    options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    // The last byte that isn't whitespace: a whole reply ends with a brace.
    let last = 0;
    const read = (final: boolean) => {
      if (!final && last !== 0x7d) return;
      const text = Buffer.concat(chunks).toString("utf8").trimEnd();
      let reply: Reply;
      try {
        reply = JSON.parse(text) as Reply;
      } catch {
        if (final)
          finish(
            new Error(
              `Blender returned an invalid response. ${text.slice(-4000) || "Blender closed the connection without answering."}`,
            ),
          );
        return;
      }
      if (reply?.status === "success") return finish(undefined, reply.result);
      if (reply?.status === "error")
        return finish(
          new Error(
            typeof reply.message === "string" && reply.message
              ? reply.message
              : "Blender raised an error without a message.",
          ),
        );
      finish(new Error(`Blender returned an invalid response. ${text.slice(-4000)}`));
    };
    socket.once("connect", () => {
      connected = true;
      socket.write(JSON.stringify(token ? { ...command, token } : command));
    });
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > replyLimit)
        return finish(
          new Error("Blender's reply exceeded 4 MB. Reduce printed output before retrying."),
        );
      for (let index = chunk.length - 1; index >= 0; index -= 1)
        if (![0x20, 0x09, 0x0a, 0x0d].includes(chunk[index]!)) {
          last = chunk[index]!;
          break;
        }
      read(false);
    });
    socket.on("error", (error) =>
      finish(
        connected
          ? new Error(
              `Lost the connection to Blender: ${error.message}. The Blender operation may still be running; inspect Blender before retrying.`,
            )
          : new Error(
              `Could not connect to Blender at ${host}:${port} (${error.message}). Start one with \`catkit blender serve --port ${port}\`.`,
            ),
        undefined,
        connected,
      ),
    );
    socket.on("close", () => {
      if (settled) return;
      if (size) read(true);
      else finish(new Error(noReply), undefined, true);
    });
  });
}
