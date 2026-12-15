import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readDisposable, writeJson } from "../main/json-file.ts";
import { CatkitError } from "../shared/errors.ts";

/** The app's own folder: settings, provider keys and, unless told otherwise, the library. */
export function userDataFolder(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CATKIT_USER_DATA) return path.resolve(env.CATKIT_USER_DATA);
  const home = os.homedir();
  const base =
    process.platform === "win32"
      ? (env.APPDATA ?? path.join(home, "AppData", "Roaming"))
      : process.platform === "darwin"
        ? path.join(home, "Library", "Application Support")
        : env.XDG_CONFIG_HOME || path.join(home, ".config");
  return path.join(base, "CatKit");
}

/** The folder that holds `packs/`: `--library`, then CATKIT_LIBRARY, then the app's own. */
export function libraryFolder(given?: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(given || env.CATKIT_LIBRARY || path.join(userDataFolder(env), "packs-data"));
}

export const notWritable = (library: string, cause: unknown) =>
  new CatkitError(
    "failed",
    `CatKit can't write to its library at ${library}: ${(cause as Error).message}.`,
    "Check that the folder is yours to write and that its disk isn't full.",
  );

/**
 * Takes the library for one engine, or returns undefined when another has it. The
 * system holds the lock on SQLite's file and frees it however the process ends, so
 * there is no dead owner to recognise, on Windows either.
 */
export function ownLibrary(library: string): { release(): void } | undefined {
  let database: DatabaseSync | undefined;
  try {
    fs.mkdirSync(library, { recursive: true });
    const opened = (database = new DatabaseSync(path.join(library, "engine.lock")));
    opened.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE");
    return { release: () => opened.close() };
  } catch (error) {
    database?.close();
    if ((error as { errcode?: number }).errcode === 5) return undefined;
    throw notWritable(library, error);
  }
}

/** How to reach a library's engine, published by the engine itself. */
export interface Discovery {
  port: number;
  pid: number;
  token: string;
  protocol: number;
  version: string;
  /** When the engine's program file was written, so a rebuilt one counts as newer. */
  built: number;
  startedAt: string;
}

export function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Someone else's process, but a process.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const discoveryFile = (library: string) => path.join(library, "engine.json");

export const readDiscovery = (library: string) => readDisposable<Discovery>(discoveryFile(library));

export const publishDiscovery = (library: string, discovery: Discovery): void =>
  writeJson(discoveryFile(library), discovery);

/** Removes the record only while it is still this engine's. */
export function withdrawDiscovery(library: string, token: string): void {
  if (readDiscovery(library)?.token === token) fs.rmSync(discoveryFile(library), { force: true });
}
