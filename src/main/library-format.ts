import fs from "node:fs";
import path from "node:path";
import { CatkitError } from "../shared/errors.ts";
import type { Pack } from "../shared/pack.ts";
import { damagedFile, readJson, writeJson } from "./json-file.ts";
import { withFileLock } from "./pack-lock.ts";

/** What `library.json` says about a library this CatKit can read and write. */
export const libraryFormat = 1;
const packSchema: Pack["schemaVersion"] = 1;

const isNewer = (found: unknown, known: number) => Number.isInteger(found) && Number(found) > known;

const savedByNewer = (what: string, found: unknown, known: number) =>
  new CatkitError(
    "missing",
    `${what} was saved by a newer CatKit (format ${String(found)}; this one reads up to ${known}).`,
    "Update CatKit, then try again. Nothing was changed.",
  );

/** Refuses a library in a format this CatKit doesn't know. False when it has no marker yet. */
export function checkLibrary(library: string): boolean {
  const file = path.join(library, "library.json");
  const next =
    "If no newer CatKit has used this library, delete that file and CatKit makes it again. The packs are beside it, unchanged.";
  const marker = readJson<{ format?: unknown } | null>(file, next);
  if (marker === undefined) return false;
  const format = marker?.format;
  if (isNewer(format, libraryFormat))
    throw savedByNewer(`The library at ${library}`, format, libraryFormat);
  if (format !== libraryFormat) throw damagedFile(file, "it names no format CatKit knows", next);
  return true;
}

const locks = (library: string) => path.join(library, "packs", ".locks");
export const packLock = (library: string, packId: string) =>
  path.join(locks(library), `${packId}.lock`);

/** Checks the library as `checkLibrary` does, and marks one that is new. */
export function openLibrary(library: string): void {
  if (checkLibrary(library)) return;
  withFileLock(path.join(locks(library), "library.lock"), () => {
    if (!checkLibrary(library))
      writeJson(path.join(library, "library.json"), { format: libraryFormat });
  });
}

/**
 * Changes one pack, its `pack.json` or any file beside it, under its lock. The library and the
 * pack are checked while the lock is held: a newer CatKit marks the library first and converts
 * each pack under that pack's lock, so a process that was open before then can't write a pack
 * by the old rules.
 */
export const changePack = <T>(library: string, packId: string, change: () => T): T =>
  withFileLock(packLock(library, packId), () => {
    openLibrary(library);
    checkPackFormat(path.join(library, "packs", packId, "pack.json"));
    return change();
  });

/** Refuses a pack in a format this CatKit doesn't know. One that is being created has none yet. */
export function checkPackFormat(file: string): void {
  // CatKit writes the format first, so a large pack needn't be read whole before every change.
  const format = `{"schemaVersion":${packSchema},`;
  const head = Buffer.alloc(format.length);
  let opened: number;
  try {
    opened = fs.openSync(file, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    fs.readSync(opened, head, 0, head.length, 0);
  } finally {
    fs.closeSync(opened);
  }
  if (head.toString() !== format) checkPackFile(readJson(file, repairPack), file);
}

/** Refuses a `pack.json` this CatKit doesn't know, before anything is made of it. */
export function checkPackFile(value: unknown, file: string): asserts value is Pack {
  const pack = value as Partial<Pack> | null | undefined;
  if (isNewer(pack?.schemaVersion, packSchema))
    throw savedByNewer(`The pack in ${path.dirname(file)}`, pack?.schemaVersion, packSchema);
  const whole = [pack?.models, pack?.scenes, pack?.captures, pack?.references].every(Array.isArray);
  if (pack?.schemaVersion !== packSchema || !whole)
    throw damagedFile(file, "it isn't a whole pack", repairPack);
}

export const repairPack =
  "Put back a copy of that file, or restore a backup of the pack. CatKit leaves its folder as it is.";
