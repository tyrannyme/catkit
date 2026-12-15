import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { health as askHealth, noConnections } from "./client.ts";
import { createEngine, type Engine, type EngineOptions } from "./engine.ts";
import { serveEngine } from "./http.ts";
import { setTimeout as delay } from "node:timers/promises";
import { openLibrary } from "../main/library-format.ts";
import { sweepTemporary } from "../main/temporary.ts";
import {
  ownLibrary,
  processRuns,
  publishDiscovery,
  readDiscovery,
  withdrawDiscovery,
  type Discovery,
} from "./library.ts";
import { protocol, type Health } from "./protocol.ts";

export interface DaemonOptions extends EngineOptions {
  /** The folder CatKit's scripts, skills and fixtures are in. */
  root: string;
  version: string;
  /** When the engine's program was built. */
  built: number;
  idleMs?: number;
}

/** Takes the library and opens an engine on it, or returns undefined when another has it. */
export function openEngine(
  options: DaemonOptions,
): { engine: Engine; close(): Promise<void> } | undefined {
  const { library, userData } = options;
  const owned = ownLibrary(library);
  if (!owned) return undefined;
  try {
    openLibrary(library);
    sweepTemporary();
    sweepTemporary(path.join(library, "packs"));
    fs.mkdirSync(userData, { recursive: true });
    process.env.CATKIT_APP_ROOT = options.root;
    // Reviews by a Codex model use the person's own login, never one of CatKit's.
    process.env.CODEX_HOME ??= path.join(os.homedir(), ".codex");
    const engine = createEngine(options);
    return {
      engine,
      async close() {
        await engine.close();
        owned.release();
      },
    };
  } catch (error) {
    owned.release();
    throw error;
  }
}

/**
 * Serves one library until it is told to stop or nobody has used it for a while.
 * Returns undefined when the library already has an engine.
 */
export async function runDaemon(options: DaemonOptions) {
  const { library, version, built, idleMs = 30 * 60_000 } = options;
  const deadline = Date.now() + 10_000;
  let opened = openEngine(options);
  while (!opened) {
    // The other one may be on its way out. One that is here to stay has its record.
    const pid = readDiscovery(library)?.pid;
    if ((pid && processRuns(pid)) || Date.now() > deadline) return undefined;
    await delay(100);
    opened = openEngine(options);
  }
  const { engine, close } = opened;
  const token = randomBytes(32).toString("hex");
  const health = (): Health => ({
    protocol,
    version,
    built,
    pid: process.pid,
    library,
    jobs: engine.jobs.active,
    blender: engine.blender,
  });
  let stopped: Promise<void> | undefined;
  const { promise: ended, resolve: end } = Promise.withResolvers<void>();
  const stop = () =>
    (stopped ??= (async () => {
      clearInterval(idling);
      withdrawDiscovery(library, token);
      server.close();
      await close();
      server.closeAllConnections();
      end();
    })());
  const server = await serveEngine(engine, { token, health, stop: () => void stop() });
  const idling = setInterval(
    () => {
      const watched = engine.events.listenerCount("event") > 0;
      if (!watched && engine.idleMs > idleMs && engine.closeIfIdle()) void stop();
    },
    Math.min(30_000, idleMs),
  );
  const discovery: Discovery = {
    port: server.port,
    pid: process.pid,
    token,
    protocol,
    version,
    built,
    startedAt: new Date().toISOString(),
  };
  // A sandbox that started it allows it no more than itself: nobody could even tell it to stop.
  if ((await askHealth(discovery)) === "gone") {
    await stop();
    throw noConnections();
  }
  publishDiscovery(library, discovery);
  return { engine, port: server.port, token, stop, ended };
}
