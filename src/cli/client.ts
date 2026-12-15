import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  health,
  heldLibrary,
  noConnections,
  runningEngine,
  stopEngine,
  unreachable,
  type Client,
  type Place,
} from "../engine/client.ts";
import { notWritable, processRuns, readDiscovery, type Discovery } from "../engine/library.ts";
import { protocol, type Health } from "../engine/protocol.ts";
import { runningAppImage } from "../main/app-image.ts";
import { CatkitError, type ErrorInfo } from "../shared/errors.ts";
import { commandProgram, install, loadEngine } from "./install.ts";

const startLimit = 60_000;
/** How long an engine that has the library may be out of reach: it may be starting or ending. */
const reachLimit = 3_000;
const logName = "engine.log";

/** Why an engine ended: the error it printed, or what this start of it left in the log. */
function startError(log: string, from: number, how: string): CatkitError {
  let said: string[] = [];
  try {
    said = fs.readFileSync(log).subarray(from).toString("utf8").trim().split("\n");
  } catch {
    // What is known without the log has to do.
  }
  for (const line of said.toReversed())
    try {
      const { code, message, next, details } = (JSON.parse(line) as { error: ErrorInfo }).error;
      if (message) return new CatkitError(code, message, next, details);
    } catch {
      // Not the error, then.
    }
  const last = said.slice(-6).join("\n") || `it ended with ${how} and gave no reason`;
  return new CatkitError(
    "engine_unreachable",
    `CatKit's engine didn't start: ${last}.`,
    `Run \`catkit doctor\`, or read ${log}.`,
  );
}

/** Starts an engine that outlives this process. */
function launch({ library, blenderPort }: Place) {
  // Inside an AppImage these files vanish with this process, so the engine mounts its own.
  const appImage = runningAppImage();
  const [program, ...before] = appImage ? [appImage] : [process.execPath, commandProgram];
  const env = { ...process.env };
  if (appImage) delete env.ELECTRON_RUN_AS_NODE;
  else if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  const log = path.join(library, logName);
  let output: number;
  try {
    fs.mkdirSync(library, { recursive: true });
    if ((fs.statSync(log, { throwIfNoEntry: false })?.size ?? 0) > 5 * 1024 * 1024)
      fs.rmSync(log, { force: true });
    output = fs.openSync(log, "a");
  } catch (error) {
    throw notWritable(library, error);
  }
  const from = fs.fstatSync(output).size;
  const child = spawn(
    program!,
    [
      ...before,
      "daemon",
      "--library",
      library,
      ...(blenderPort ? ["--blender-port", String(blenderPort)] : []),
    ],
    // Elsewhere than the caller's folder, which it would keep in use on Windows.
    {
      detached: true,
      stdio: ["ignore", output, output],
      windowsHide: true,
      env,
      cwd: os.homedir(),
    },
  );
  fs.closeSync(output);
  const state: {
    pid: number | undefined;
    failed?: CatkitError;
    ended?: true;
    end(): Promise<void>;
  } = {
    pid: child.pid,
    async end() {
      child.kill();
      for (let waited = 0; !state.ended && waited < 5_000; waited += 50) await delay(50);
    },
  };
  child.once("error", (error) => {
    state.ended = true;
    state.failed = startError(log, from, error.message);
  });
  // An engine that finds the library taken ends with 0: the other one is the engine.
  child.once("exit", (code, signal) => {
    state.ended = true;
    if (code !== 0) state.failed = startError(log, from, signal ?? `code ${code}`);
  });
  child.unref();
  return state;
}

const newer = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }) > 0;

/** Whether this install's engine should take over from the one that runs. */
function supersedes(running: Health): boolean {
  const { version, built } = install();
  return version === running.version ? built > running.built : newer(version, running.version);
}

/** Finds the library's engine or starts it. There is never a second one, however slow it is. */
export async function findEngine(place: Place): Promise<Discovery> {
  const deadline = Date.now() + startLimit;
  let started: ReturnType<typeof launch> | undefined;
  let replaced: string | undefined;
  let lostSince: number | undefined;
  for (;;) {
    // Taken before looking: an engine that came up meanwhile counts for more than this one's end.
    const failed = started?.failed;
    const discovery = readDiscovery(place.library);
    const state = discovery ? await health(discovery) : "gone";
    if (discovery && typeof state === "object" && discovery.token !== replaced) {
      if (state.protocol > protocol)
        throw new CatkitError(
          "engine_unreachable",
          `A newer CatKit (${state.version}) runs this library's engine.`,
          "Update this one. If you have, restart the program that asks, such as your MCP client.",
        );
      const { blenderPort } = place;
      const other = blenderPort !== undefined && state.blender.port !== blenderPort;
      if (!other && !supersedes(state)) return discovery;
      // Work in progress outranks a newer build, as long as the two understand each other.
      if (await stopEngine(discovery, true)) replaced = discovery.token;
      else if (other || state.protocol < protocol)
        throw new CatkitError(
          "busy",
          other
            ? "The engine is busy with another Blender, so it can't change to that port now."
            : `An older CatKit (${state.version}) is busy in this library.`,
          "Try again when its jobs are done; `catkit status` shows them.",
        );
      else return discovery;
    } else {
      if (failed) throw failed;
      const pid = discovery?.token === replaced ? undefined : discovery?.pid;
      const mine = started && !started.ended && pid === started.pid;
      // Its process runs, and it has the library: another start would only find it taken.
      if (state === "gone" && pid && (started?.ended || mine) && processRuns(pid)) {
        lostSince ??= Date.now();
        if (Date.now() - lostSince > reachLimit) {
          if (!mine) throw unreachable(pid);
          // Left running, it would keep the library from --standalone too.
          await started!.end();
          throw noConnections();
        }
      } else {
        lostSince = undefined;
        if (state === "gone" && (!started || started.ended)) started = launch(place);
      }
      if (Date.now() > deadline)
        throw new CatkitError(
          "engine_unreachable",
          "CatKit's engine hasn't answered for a minute.",
          `It may still be starting: try again, or read ${path.join(place.library, logName)}.`,
        );
    }
    await delay(25);
  }
}

/** Runs the engine inside this process, for sandboxes that allow no connection or lasting process. */
export async function standaloneEngine(place: Place): Promise<Client> {
  const { openEngine } = await loadEngine();
  const opened = openEngine({ ...place, ...install() });
  if (!opened) {
    const running = await runningEngine(place.library);
    throw (
      (!running && heldLibrary(place.library)) ||
      new CatkitError(
        "busy",
        "This library's engine is running, so a standalone one can't open it.",
        "Leave out --standalone, or run `catkit stop` first.",
      )
    );
  }
  return {
    call: ({ name }, request) => opened.engine.call(name, request),
    close: () => opened.close(),
  };
}
