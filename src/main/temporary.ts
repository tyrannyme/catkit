import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { processRuns } from "../engine/library.ts";

/** Linux numbers processes per namespace, so in a container another one's ID says nothing. */
export function processNamespace(): string {
  try {
    return /\[(\d+)\]/.exec(fs.readlinkSync("/proc/self/ns/pid"))?.[1] ?? "0";
  } catch {
    return "0";
  }
}

const owned = /^catkit-[a-z-]+-(\d+)-(\d+)-[A-Za-z0-9]{6}$/;

/**
 * A folder for one piece of work, which removes it when done. Its name says which process
 * made it, so `sweepTemporary` can tell one that a killed process left behind.
 */
export const temporaryFolder = (kind: string, parent = os.tmpdir()): string =>
  fs.mkdtempSync(path.join(parent, `catkit-${kind}-${process.pid}-${processNamespace()}-`));

/** Removes what killed CatKit processes left. Whatever starts for a while calls it first. */
export function sweepTemporary(parent = os.tmpdir()): void {
  const here = processNamespace();
  try {
    for (const name of fs.readdirSync(parent)) {
      const [, pid, namespace] = owned.exec(name) ?? [];
      if (pid && namespace === here && !processRuns(Number(pid)))
        removeTemporary(path.join(parent, name));
    }
  } catch {
    // Without reading the folder there is nothing to remove.
  }
}

/** A file still in use on Windows, or another user's folder, must not fail any work. */
export function removeTemporary(folder: string): void {
  try {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // The system clears its temporary folder too.
  }
}
