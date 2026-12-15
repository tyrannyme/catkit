import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { BlenderTimeoutError, mayStillRun, sendCommand } from "../../agent/lib/blender.ts";
import { blenderScript, findBlender } from "../main/blender.ts";
import { lowerPriority } from "../main/low-priority.ts";
import { CatkitError } from "../shared/errors.ts";
import type { BlenderConnection } from "./context.ts";
import type { BlenderState } from "./protocol.ts";
import type { Scheduler, Turn } from "./scheduler.ts";

/** Older ones lack the slotted actions API that CatKit's clip and FBX scripts use. */
export const minimumBlender = [4, 5] as const;

const installNext =
  "Install Blender from https://www.blender.org/download/ or set CATKIT_BLENDER to its executable, then make the same call again.";

export interface BlenderProgram {
  command: string[];
  version: string;
}

/** Finds Blender and asks its version, naming both in the error when it won't do. */
export async function checkBlender(command = findBlender()): Promise<BlenderProgram> {
  if (!command) throw new CatkitError("blender_missing", "Blender was not found.", installNext);
  const [program, ...before] = command as [string, ...string[]];
  const output = await new Promise<string>((resolve, reject) =>
    execFile(
      program,
      [...before, "--version"],
      { timeout: 60_000, windowsHide: true },
      (error, stdout) =>
        error
          ? reject(
              new CatkitError(
                "blender_missing",
                `${program} did not start: ${error.message.trim()}`,
                installNext,
              ),
            )
          : resolve(stdout),
    ),
  );
  const [, major, minor, rest] = /Blender (\d+)\.(\d+)(\S*)/.exec(output) ?? [];
  if (!major || !minor)
    throw new CatkitError(
      "blender_missing",
      `${program} doesn't answer like Blender: ${output.slice(0, 200).trim() || "nothing printed"}`,
      installNext,
    );
  const version = `${major}.${minor}${rest}`;
  if (
    Number(major) < minimumBlender[0] ||
    (Number(major) === minimumBlender[0] && Number(minor) < minimumBlender[1])
  )
    throw new CatkitError(
      "blender_missing",
      `${program} is Blender ${version}; CatKit needs ${minimumBlender.join(".")} or newer.`,
      installNext,
    );
  return { command, version };
}

/** One headless Blender. Tests stand in their own. */
export interface Worker {
  connection: BlenderConnection;
  /** Settles when the process has ended, with the last of what it printed. */
  ended: Promise<string>;
  alive: boolean;
  stop(): void;
}

/** Starts one headless Blender and waits until it listens. */
async function startWorker(program: BlenderProgram, signal?: AbortSignal): Promise<Worker> {
  const token = randomBytes(24).toString("hex");
  const [command, ...before] = program.command as [string, ...string[]];
  const variables = { WAYLAND_DISPLAY: "no-wayland-headless" };
  // Flatpak passes on only the variables it is given.
  const given = path.basename(command) === "flatpak";
  const blenderArguments = [
    "--background",
    "--factory-startup",
    "--python",
    blenderScript("blender_headless_server.py"),
    "--",
    "0",
    "--with-parent",
  ];
  const child: ChildProcess = spawn(
    command,
    given
      ? [
          before[0]!,
          `--env=WAYLAND_DISPLAY=${variables.WAYLAND_DISPLAY}`,
          ...before.slice(1),
          ...blenderArguments,
        ]
      : [...before, ...blenderArguments],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...process.env, ...variables } },
  );
  lowerPriority(child);
  let log = "";
  const listening = new Promise<number>((resolve) => {
    const read = (chunk: Buffer) => {
      log = (log + chunk.toString()).slice(-8_000);
      const port = /listening on 127\.0\.0\.1:(\d+)/.exec(log)?.[1];
      if (port) resolve(Number(port));
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
  });
  const worker: Worker = {
    connection: { host: "127.0.0.1", port: 0, token },
    alive: true,
    ended: new Promise((resolve) => {
      const end = (reason: string) => {
        worker.alive = false;
        resolve(`${log}\n${reason}`.trim());
      };
      child.once("error", (error) => end(error.message));
      child.once("close", (code, killed) =>
        end(killed ? `Ended by ${killed}.` : `Ended with code ${code}.`),
      );
    }),
    stop() {
      worker.alive = false;
      child.stdin!.destroy();
      child.kill("SIGKILL");
    },
  };
  // Writing to a Blender that has gone must not take the engine with it.
  child.stdin!.on("error", () => undefined);
  child.stdin!.write(token + "\n");
  let timer: NodeJS.Timeout | undefined;
  const abort = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new CatkitError("blender_crashed", "Blender took over a minute to start.")),
      60_000,
    );
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  try {
    worker.connection.port = await Promise.race([
      listening,
      worker.ended.then((last): never => {
        throw new CatkitError(
          "blender_crashed",
          `Blender ended while starting. ${lastLines(last)}`,
          "Run `catkit doctor` to check the Blender it found.",
        );
      }),
      abort,
    ]);
    return worker;
  } catch (error) {
    worker.stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Runs a Blender that takes jobs on a port of your choice, in the foreground, until it is closed. */
export async function serveBlender(port: number): Promise<number> {
  const { command } = await checkBlender();
  const [program, ...before] = command as [string, ...string[]];
  const child = spawn(
    program,
    [
      ...before,
      "--background",
      "--factory-startup",
      "--python",
      blenderScript("blender_headless_server.py"),
      "--",
      String(port),
    ],
    { stdio: "inherit", env: { ...process.env, WAYLAND_DISPLAY: "no-wayland-headless" } },
  );
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
}

const lastLines = (log: string) => log.split("\n").slice(-12).join("\n").slice(-1_500);

export interface BlenderPool {
  /** Runs one command on a worker when the owner's turn comes. */
  run<T>(turn: Turn, work: (connection: BlenderConnection) => Promise<T>): Promise<T>;
  /** A turn without a worker, for work that starts its own Blender. */
  turn<T>(turn: Turn, work: () => Promise<T>): Promise<T>;
  state(): BlenderState;
  close(): void;
}

/**
 * The engine's own Blenders: started when work comes, replaced after a crash, a timeout
 * or a cancelled job, and stopped when nothing has used them for a while. `external`
 * is a Blender someone else runs: it is used as it is, and never stopped.
 */
export function createBlenderPool(options: {
  scheduler: Scheduler;
  external?: number | undefined;
  idleMs?: number;
  start?: (signal?: AbortSignal) => Promise<Worker>;
}): BlenderPool {
  const { scheduler, external, idleMs = 10 * 60_000 } = options;
  const idle: Worker[] = [];
  const all = new Set<Worker>();
  let program: Promise<BlenderProgram> | undefined;
  let idleTimer: NodeJS.Timeout | undefined;

  const start =
    options.start ??
    (async (signal?: AbortSignal) => {
      // Checked once, and again only after it failed: someone may install Blender meanwhile.
      program ??= checkBlender();
      program.catch(() => (program = undefined));
      return startWorker(await program, signal);
    });

  const take = async (signal?: AbortSignal): Promise<Worker> => {
    clearTimeout(idleTimer);
    for (let worker = idle.pop(); worker; worker = idle.pop()) if (worker.alive) return worker;
    const worker = await start(signal);
    all.add(worker);
    void worker.ended.then(() => all.delete(worker));
    return worker;
  };

  const restWhenIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      for (const worker of idle.splice(0)) worker.stop();
    }, idleMs);
    idleTimer.unref();
  };

  const onExternal = async <T>(work: (connection: BlenderConnection) => Promise<T>): Promise<T> => {
    const connection = { host: "127.0.0.1", port: external! };
    try {
      return await work(connection);
    } catch (error) {
      // It can't be replaced, so the next job waits until it answers again.
      if (mayStillRun(error))
        await sendCommand({ type: "get_scene_info", params: {} }, { connection }).catch(
          () => undefined,
        );
      throw error;
    }
  };

  return {
    run: (turn, work) =>
      scheduler.use("blender", turn, async () => {
        if (external) return onExternal(work);
        const worker = await take(turn.signal);
        try {
          const result = await work(worker.connection);
          idle.push(worker);
          return result;
        } catch (error) {
          // An error the script raised leaves a working Blender. Anything else may not.
          if (!mayStillRun(error)) {
            if (worker.alive) idle.push(worker);
            throw error;
          }
          if (turn.signal?.aborted || error instanceof BlenderTimeoutError) {
            worker.stop();
            throw error;
          }
          // A closed connection comes a moment before the process is seen to end.
          const crash = await Promise.race([
            worker.ended,
            new Promise<undefined>((resolve) => setTimeout(resolve, 1_000, undefined)),
          ]);
          worker.stop();
          if (crash === undefined) throw error;
          throw new CatkitError(
            "blender_crashed",
            `Blender crashed during this job, and the next job gets a fresh one. Its last output:\n${lastLines(crash)}`,
            "Simplify the step that crashed, then make the call again.",
            undefined,
            { cause: error },
          );
        } finally {
          restWhenIdle();
        }
      }),
    turn: (turn, work) => scheduler.use("blender", turn, work),
    state: () =>
      external
        ? { state: "external", workers: 1, port: external }
        : { state: all.size ? "running" : "idle", workers: all.size },
    close() {
      clearTimeout(idleTimer);
      for (const worker of all) worker.stop();
    },
  };
}
