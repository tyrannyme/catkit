import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { createAgentProcess } from "./agent-process.ts";
import { startRelays } from "./eve-relays.ts";
import { freePort, savedPort, savePort } from "./ports.ts";

const eveHost = "127.0.0.1";
let agent: ReturnType<typeof createAgentProcess> | undefined;
let token: string | undefined;
let agentLogFd: number | undefined;
let evePort: number | undefined;
let relayOrigins: string[] = [];

export function eveToken(): string {
  if (token) return token;
  const file = path.join(app.getPath("userData"), "eve-token");
  try {
    token = fs.readFileSync(file, "utf8").trim();
  } catch {
    token = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(file, token, { mode: 0o600 });
  }
  return token;
}

const originFor = (port: number) => `http://${eveHost}:${port}`;

export function eveOrigin(): string {
  if (evePort === undefined) throw new Error("The agent port has not been chosen yet.");
  return originFor(evePort);
}

/** Origins that forward to Eve, for conversations to spread their open streams over. */
export function eveRelayOrigins(): string[] {
  return relayOrigins.length ? relayOrigins : [eveOrigin()];
}

async function eveInfo(origin: string, shutdown?: AbortSignal): Promise<unknown> {
  try {
    const timeout = AbortSignal.timeout(2000);
    const signal = shutdown ? AbortSignal.any([shutdown, timeout]) : timeout;
    const response = await fetch(`${origin}/eve/v1/health`, { signal });
    if (!response.ok) return undefined;
    const info = await fetch(`${origin}/eve/v1/info`, {
      headers: { Authorization: `Bearer ${eveToken()}` },
      signal,
    });
    return info.ok ? await info.json() : undefined;
  } catch {
    return undefined;
  }
}

const eveIsHealthy = async (origin: string, shutdown?: AbortSignal) =>
  (await eveInfo(origin, shutdown)) !== undefined;

export const agentReady = () => eveIsHealthy(eveOrigin());

/**
 * Eve's development server accepts any loopback caller, so a healthy response on a
 * saved port may come from another worktree's agent. Only reuse one running this code.
 */
async function eveIsOurs(origin: string): Promise<boolean> {
  const info = (await eveInfo(origin)) as { agent?: { appRoot?: unknown } } | undefined;
  const appRoot = info?.agent?.appRoot;
  if (typeof appRoot !== "string") return false;
  const relative = path.relative(app.getAppPath(), appRoot);
  return (
    !!relative &&
    !path.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`)
  );
}

/** Reuse this checkout's running agent, its saved port, or a free one. */
export async function chooseEvePort(): Promise<void> {
  const dataDir = app.getPath("userData");
  const saved = savedPort(dataDir, "eve");
  evePort =
    saved !== undefined && (await eveIsOurs(originFor(saved))) ? saved : await freePort(saved);
  savePort(dataDir, "eve", evePort);
  if (!relayOrigins.length) {
    const relays = await startRelays(eveHost, () => evePort!, 12);
    relayOrigins = relays.ports.map(originFor);
  }
}

export function ensureEve(): Promise<void> {
  if (agent) return agent.start();
  const origin = eveOrigin();
  const logFd = fs.openSync(path.join(app.getPath("userData"), "agent.log"), "a", 0o600);
  agentLogFd = logFd;
  const cwd = app.isPackaged ? process.resourcesPath : app.getAppPath();
  const args = app.isPackaged
    ? [path.join(cwd, ".output", "server", "index.mjs")]
    : [
        path.join(cwd, "node_modules", "eve", "bin", "eve.js"),
        "dev",
        "--no-ui",
        // Since Eve 0.68, dev leaves earlier conversations dormant after a restart
        // unless asked to resume them; CatKit threads continue across launches.
        "--resume",
        "--host",
        eveHost,
        "--port",
        String(evePort),
      ];
  agent = createAgentProcess({
    command: process.execPath,
    args,
    spawnOptions: {
      // Eve stores workflow state relative to cwd. Packaged resources may be
      // read-only and are replaced by updates; keep state with the user's data.
      cwd: app.isPackaged ? app.getPath("userData") : cwd,
      windowsHide: true,
      // Eve and its dev-server child outlive the launching terminal. Keep their
      // output on a durable file rather than passing them a pipe that may close.
      stdio: ["ignore", logFd, logFd],
      env: {
        ...process.env,
        CODEX_HOME: path.join(os.homedir(), ".codex"),
        CATKIT_APP_ROOT: cwd,
        CATKIT_EVE_TOKEN: eveToken(),
        ELECTRON_RUN_AS_NODE: "1",
        ...(app.isPackaged ? { PORT: String(evePort), HOST: eveHost } : {}),
      },
    },
    isHealthy: (signal) => eveIsHealthy(origin, signal),
    restart: !app.isPackaged,
    log: (message) => {
      fs.writeSync(logFd, `[catkit] ${message}\n`);
      console.log(`[catkit] ${message}`);
    },
  });
  return agent.start();
}

export async function stopEve(): Promise<void> {
  await agent?.stop();
  if (agentLogFd !== undefined) {
    fs.closeSync(agentLogFd);
    agentLogFd = undefined;
  }
}
