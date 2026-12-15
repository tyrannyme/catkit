import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { commandLine } from "../main/command.ts";
import { CatkitError, type ErrorInfo } from "../shared/errors.ts";
import { ownLibrary, readDiscovery, type Discovery } from "./library.ts";
import type { CallRequest, Health, Reply } from "./protocol.ts";

export interface Place {
  library: string;
  userData: string;
  /** Use a Blender that runs already, on this port, when this starts the engine. */
  blenderPort?: number | undefined;
}

/** Calls the engine, wherever it runs. */
export interface Client {
  call(operation: { name: string; kind: string }, request: CallRequest): Promise<Reply>;
  close(): Promise<void>;
}

type Answer = { status: number; body: unknown } | "refused" | "silent" | "broken";

/** One request. What went wrong matters: a refused one never arrived, a broken one may have. */
async function ask(
  { port, token }: Discovery,
  route: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<Answer> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      ...(timeoutMs !== undefined && { signal: AbortSignal.timeout(timeoutMs) }),
    });
    return { status: response.status, body: await response.json() };
  } catch (error) {
    if ((error as Error).name === "TimeoutError") return "silent";
    const { code } = ((error as Error).cause ?? {}) as { code?: string };
    return code === "ECONNREFUSED" ? "refused" : "broken";
  }
}

export async function health(discovery: Discovery): Promise<Health | "gone" | "silent"> {
  const answer = await ask(discovery, "/health", undefined, 2_000);
  if (answer === "silent") return "silent";
  // Another program may have the port by now; it doesn't know the token.
  return typeof answer === "object" && answer.status === 200 ? (answer.body as Health) : "gone";
}

/** The library's engine, if one runs. */
export async function runningEngine(library: string) {
  const discovery = readDiscovery(library);
  const state = discovery && (await health(discovery));
  return discovery && typeof state === "object" ? { discovery, health: state } : undefined;
}

const blocked = "A sandbox can block connections to 127.0.0.1.";

/** For an engine that ended because nobody here could have used it. */
export const noConnections = () =>
  new CatkitError(
    "engine_unreachable",
    "CatKit's engine started, but nothing here can connect to it, so it ended.",
    `${blocked} Allow them, or add --standalone.`,
  );

/** For an engine others may be using, so only they or the person may end it. */
export const unreachable = (pid: number) =>
  new CatkitError(
    "engine_unreachable",
    `CatKit's engine runs as process ${pid}, but this command can't connect to it.`,
    `${blocked} Allow them, or run \`catkit stop\` outside the sandbox and then add --standalone here. If it hangs, end process ${pid} yourself. An idle engine ends after 30 minutes.`,
  );

/** Why a library whose engine doesn't answer can't be had either; undefined when nobody has it. */
export function heldLibrary(library: string): CatkitError | undefined {
  if (!fs.existsSync(library)) return undefined;
  const owned = ownLibrary(library);
  owned?.release();
  if (owned) return undefined;
  const pid = readDiscovery(library)?.pid;
  if (pid !== undefined) return unreachable(pid);
  return new CatkitError(
    "busy",
    "A --standalone command, or an engine that is starting or ending, has this library open.",
    "Try again when it is done.",
  );
}

/** Asks an engine to stop; false when it has work and `ifIdle` was asked. */
export async function stopEngine(discovery: Discovery, ifIdle: boolean): Promise<boolean> {
  const answer = await ask(discovery, "/stop", { ifIdle }, 10_000);
  return typeof answer !== "object" || (answer.body as { stopping?: boolean }).stopping === true;
}

/**
 * Calls the library's shared engine. A call whose connection broke is asked again with
 * the same request ID: the engine, or the one after it, answers with what became of the
 * first, so nothing is ever done twice. `version` is the caller's CatKit.
 */
export function connectEngine(find: () => Promise<Discovery>, version?: string): Client {
  let engine: Promise<Discovery> | undefined;
  return {
    async call({ name, kind }, request) {
      const input = kind === "read" ? request.input : { requestId: randomUUID(), ...request.input };
      for (let attempt = 1; ; attempt += 1) {
        engine ??= find();
        const found = await engine.catch((error: unknown) => {
          engine = undefined;
          throw error;
        });
        const resent = attempt > 1 && { resent: true };
        const answer = await ask(found, `/api/${name}`, { ...request, input, ...resent });
        if (typeof answer === "object" && answer.status === 200) {
          const reply = answer.body as Reply;
          if (version && version !== found.version && !reply.ok && reply.error.code === "bad_input")
            reply.error.next = `This is CatKit ${version} and the library's engine is ${found.version}, which may take other input. Restart the older one: the program that asks, or the engine with \`catkit stop\`.`;
          return reply;
        }
        engine = undefined;
        if (attempt === 4)
          throw new CatkitError(
            "engine_unreachable",
            "CatKit's engine stopped answering during this call.",
            "See what was saved with workspace_status and list_jobs before you repeat it.",
          );
      }
    },
    close: async () => undefined,
  };
}

/**
 * Finds the engine through the install's own `catkit start`, which starts one, or replaces
 * an older one that has no work. So the app needs neither the engine's program nor the rules.
 */
export const engineByCommand =
  ({ library, userData }: Place, root = process.cwd()) =>
  (): Promise<Discovery> =>
    new Promise((resolve, reject) => {
      const { program, args, env } = commandLine(root, ["start", "--json", "--library", library]);
      execFile(
        program,
        args,
        { env: { ...env, CATKIT_USER_DATA: userData }, windowsHide: true },
        (failed, stdout, stderr) => {
          const discovery = failed ? undefined : readDiscovery(library);
          if (discovery) return resolve(discovery);
          let error: ErrorInfo | undefined;
          try {
            ({ error } = JSON.parse(stdout) as { error?: ErrorInfo });
          } catch {
            // It ended without an answer; what it printed has to do.
          }
          const { message = stderr.trim() || failed?.message || "no engine", next } = error ?? {};
          reject(
            new CatkitError(
              error?.code ?? "engine_unreachable",
              error ? message : `CatKit's engine didn't start: ${message}`,
              next,
            ),
          );
        },
      );
    });
