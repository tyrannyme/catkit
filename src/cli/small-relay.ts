import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Place } from "../engine/client.ts";
import { commandProgram } from "./install.ts";

/**
 * The relay written in Blood, in `relay/`. It does what relay.ts does in a small part of the
 * memory, and every agent keeps one. An install may lack it: then relay.ts serves.
 */
export interface SmallRelay {
  program: string;
  /** What `relayFacts` says, written when the command was built. */
  facts: string;
}

export function smallRelay(): SmallRelay | undefined {
  const folder = path.dirname(commandProgram);
  const ending = process.platform === "win32" ? ".exe" : "";
  const name = `catkit-mcp-${process.platform}-${process.arch}${ending}`;
  const relay = { program: path.join(folder, name), facts: path.join(folder, "mcp.json") };
  try {
    fs.accessSync(relay.program, fs.constants.X_OK);
    return relay;
  } catch {
    return undefined;
  }
}

/** The one argument it takes: `Setup` in relay/main.blood. */
export function relaySetup(
  { facts }: SmallRelay,
  { library, blenderPort }: Place,
  { allTools = false, owner }: { allTools?: boolean; owner?: string | undefined },
): string {
  return JSON.stringify({
    facts,
    catkit: [process.execPath, commandProgram],
    place: ["--library", library, ...(blenderPort ? ["--blender-port", String(blenderPort)] : [])],
    library,
    cwd: process.cwd(),
    all_tools: allTools,
    owner: owner ?? null,
  });
}

/** Becomes the relay, with the same process and streams. Windows can't, so there this one waits for it. */
export function becomeRelay(
  { program }: SmallRelay,
  setup: string,
  { userData }: Place,
): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...process.env, CATKIT_USER_DATA: userData };
  // The app stands in for Node in the commands that the relay runs, too.
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  if (process.platform !== "win32") process.execve!(program, [program, setup], env);
  return new Promise((resolve, reject) => {
    const child = spawn(program, [setup], { stdio: "inherit", env, windowsHide: true });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}
