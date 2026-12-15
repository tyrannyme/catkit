import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { processRuns } from "../engine/library.ts";
import { CatkitError } from "../shared/errors.ts";
import { replaceFile } from "./json-file.ts";
import { LINK_UNSUPPORTED } from "./pack-lock.ts";
import { processNamespace } from "./temporary.ts";

// A file is written beside its place and moved there once it is whole, so a full disk or a
// killed process never leaves half of one under a name that says it is there.

/** This machine and its process namespace: elsewhere a process ID says nothing. */
const here = createHash("sha256")
  .update(`${os.hostname()} ${processNamespace()}`)
  .digest("hex")
  .slice(0, 8);
const staged = /\.(\d+)-([0-9a-f]{8})-[0-9a-f]{8}\.tmp$/;

/** Where this process writes a file before it takes its place. */
export const stagedName = (target: string) =>
  `${target}.${process.pid}-${here}-${randomUUID().slice(0, 8)}.tmp`;

/** Whether a file is one CatKit is still writing, or left when it was killed. */
export const isStaged = (name: string) => staged.test(name);

/** Removes a staged file. One that can't be removed goes with the next sweep. */
export function discard(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Windows keeps a file that another program, such as a virus scanner, has open.
  }
}

/** Removes the staged files of ended processes from a folder and those in it. */
export function sweepStaged(folder: string): void {
  try {
    for (const name of fs.readdirSync(folder, { recursive: true, encoding: "utf8" })) {
      const [, pid, place] = staged.exec(name) ?? [];
      if (place === here && !processRuns(Number(pid))) discard(path.join(folder, name));
    }
  } catch {
    // They take space and nothing else.
  }
}

export const alreadyThere = (file: string) =>
  new CatkitError(
    "conflict",
    `${file} already exists.`,
    "Pass overwrite: true to replace it, or choose another place.",
  );

/** Writes a file beside its place, and returns where. */
export function stageFile(target: string, contents: Uint8Array | string, flush = false): string {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const file = stagedName(target);
  try {
    fs.writeFileSync(file, contents, { flag: "wx", flush });
    return file;
  } catch (cause) {
    discard(file);
    throw cause;
  }
}

/** Moves a staged file to its place. Without `overwrite`, a file that is there by now stays. */
export function placeFile(file: string, target: string, overwrite = true): void {
  if (overwrite) return replaceFile(file, target);
  try {
    fs.linkSync(file, target);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code ?? "";
    if (code === "EEXIST") throw alreadyThere(target);
    if (!LINK_UNSUPPORTED.has(code)) throw cause;
    copyNew(file, target);
  }
  discard(file);
}

/** For disks without hard links, such as most USB sticks. A copy that fails is removed. */
function copyNew(file: string, target: string): void {
  try {
    fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") throw alreadyThere(target);
    throw cause;
  }
  const copy = fs.openSync(target, "r+");
  try {
    fs.fsyncSync(copy);
  } finally {
    fs.closeSync(copy);
  }
}

/** Writes a file whole or not at all. */
export function writeWhole(
  target: string,
  contents: Uint8Array | string,
  { overwrite = true, flush = false } = {},
): void {
  const file = stageFile(target, contents, flush);
  try {
    placeFile(file, target, overwrite);
  } catch (cause) {
    discard(file);
    throw cause;
  }
}

/** Whether a file is there and holds exactly this. A file named for its contents may not. */
export function holds(file: string, contents: Uint8Array): boolean {
  if (fs.statSync(file, { throwIfNoEntry: false })?.size !== contents.length) return false;
  return fs.readFileSync(file).equals(contents);
}
