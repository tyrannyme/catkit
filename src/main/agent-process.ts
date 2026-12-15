import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { terminateProcessTree } from "./child-process.ts";

interface Options {
  command: string;
  args: string[];
  spawnOptions: SpawnOptions;
  isHealthy(signal: AbortSignal): Promise<boolean>;
  restart: boolean;
  log(message: string): void;
  startupTimeoutMs?: number;
  restartDelayMs?: number;
}

/** Own the agent for the lifetime of the app, including failed development builds. */
export function createAgentProcess(options: Options) {
  const shutdown = new AbortController();
  let child: ChildProcess | undefined;
  let task: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;

  const run = async () => {
    if (await options.isHealthy(shutdown.signal)) {
      options.log("Using the running agent.");
      return;
    }
    while (!shutdown.signal.aborted) {
      const attempt = new AbortController();
      const signal = AbortSignal.any([shutdown.signal, attempt.signal]);
      try {
        options.log("Starting agent…");
        const current = spawn(options.command, options.args, {
          detached: process.platform !== "win32",
          windowsHide: true,
          ...options.spawnOptions,
        });
        child = current;
        const exited = new Promise<Error>((resolve) => {
          current.once("error", resolve);
          current.once("exit", (code, exitSignal) => {
            resolve(new Error(`Agent exited (${exitSignal ?? `code ${code}`}).`));
          });
        });
        const ready = async () => {
          const deadline = Date.now() + (options.startupTimeoutMs ?? 120_000);
          while (!signal.aborted && Date.now() < deadline) {
            if (await options.isHealthy(signal)) return;
            await delay(250, undefined, { signal });
          }
          throw new Error("Agent did not become ready within the startup timeout.");
        };
        const result = await Promise.race([ready(), exited]);
        if (result instanceof Error) throw result;
        if (shutdown.signal.aborted) return;
        options.log("Agent ready.");
        throw await exited;
      } catch (cause) {
        if (!shutdown.signal.aborted)
          options.log(cause instanceof Error ? cause.message : String(cause));
      } finally {
        attempt.abort();
        if (child) await (stopping ?? terminateProcessTree(child));
        stopping = undefined;
        child = undefined;
      }
      if (!options.restart || shutdown.signal.aborted) return;
      options.log("Retrying agent startup shortly…");
      await delay(options.restartDelayMs ?? 3000, undefined, { signal: shutdown.signal }).catch(
        () => {},
      );
    }
  };

  return {
    start() {
      return (task ??= run());
    },
    stop() {
      shutdown.abort();
      if (child) stopping ??= terminateProcessTree(child);
      return task ?? Promise.resolve();
    },
  };
}
