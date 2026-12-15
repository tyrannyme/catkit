import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { processRuns, readDiscovery } from "../src/engine/library.ts";

const program = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));
const blender = process.env.CATKIT_BLENDER || "blender";
/** For tests that build: Blender is one of the things a checkout may lack. */
export const noBlender =
  spawnSync(blender, ["--version"]).status === 0 ? false : "Blender is not installed";

interface Ended {
  code: number | null;
  out: string;
  err: string;
  /** The one JSON value a piped command prints. */
  json(): any;
}

/**
 * Runs the command and MCP relays as processes of their own, on an empty library in
 * folders with spaces in their names. The engine they start ends with the test.
 */
export function shell(t: TestContext) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit command "));
  const userData = path.join(folder, "user data");
  const library = path.join(userData, "packs-data");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CATKIT_USER_DATA: userData,
    CATKIT_AGENT: "tester",
    CATKIT_PACK: "Market",
  };
  delete env.CATKIT_LIBRARY;
  const start = (args: string[], more: NodeJS.ProcessEnv = {}) => {
    const child = spawn(process.execPath, [program, ...args], {
      cwd: folder,
      env: { ...env, ...more },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let [out, err] = ["", ""];
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    const ended = new Promise<Ended>((resolve) =>
      child.once("close", (code) => resolve({ code, out, err, json: () => JSON.parse(out) })),
    );
    return { child, ended };
  };
  const run = (...args: string[]) => start(args).ended;
  const clients: Client[] = [];
  const engine = () => readDiscovery(library)!;
  /** A plain MCP client of a relay of its own. */
  const relay = async (more: NodeJS.ProcessEnv = {}) => {
    const client = new Client({ name: "plain client", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [program, "mcp"],
        cwd: folder,
        env: { ...env, ...more } as Record<string, string>,
        stderr: "inherit",
      }),
    );
    clients.push(client);
    const use = async (name: string, input: object) => {
      const result = (await client.callTool({ name, arguments: { ...input } })) as CallToolResult;
      assert.ok(!result.isError, JSON.stringify(result.content));
      return result.content;
    };
    return { client, use };
  };
  t.after(async () => {
    // First, as Windows keeps a running process's folder.
    await Promise.all(clients.map((client) => client.close()));
    const pid = readDiscovery(library)?.pid;
    if (pid && processRuns(pid)) {
      process.kill(pid, "SIGKILL");
      await gone(pid);
    }
    // Windows holds a process's files for a moment after it ends.
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10 });
  });
  return { folder, library, start, run, relay, engine };
}

export async function until<T>(read: () => T, what: string): Promise<NonNullable<T>> {
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; await delay(20)) {
    const value = read();
    if (value) return value;
  }
  throw new Error(`Never happened: ${what}`);
}
export const gone = (pid: number) => until(() => !processRuns(pid), `${pid} ended`);

/** Each process and its parent, as two numbers a line. */
const processes = () =>
  process.platform === "win32"
    ? execFileSync("powershell", [
        "-NoProfile",
        "-Command",
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
      ])
    : execFileSync("ps", ["-A", "-o", "pid=,ppid="]);

/** The processes whose parent is this one. */
export const children = (pid: number): number[] =>
  processes()
    .toString()
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .flatMap(([child, parent]) => (parent === pid ? [child!] : []));
