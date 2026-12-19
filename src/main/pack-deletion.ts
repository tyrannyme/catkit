import fs from "node:fs";
import path from "node:path";
import { CatkitError } from "../shared/errors.ts";
import { releaseSlug } from "../shared/project-exports.ts";
import { inWorker } from "../engine/worker.ts";
import { checkLibrary, packLock } from "./library-format.ts";
import type { ArchiveRun } from "./project-archives.ts";
import { acquireFileLock } from "./pack-lock.ts";
import { getPack, packFile } from "./store.ts";
import { temporaryFolder } from "./temporary.ts";

/** Studio releases render in the window before writing their ZIP, outside the engine's jobs. */
export function reservePack(library: string, packId: string): () => void {
  getPack(packId);
  try {
    return acquireFileLock(packLock(library, packId) + ".release");
  } catch (cause) {
    if (!(cause instanceof CatkitError && cause.code === "busy")) throw cause;
    throw new CatkitError(
      "busy",
      "A studio release or deletion is in progress for this pack.",
      "Wait for it to finish.",
    );
  }
}

/** Only move the pack out of the library once its backup has been published. */
export async function deletePack(
  library: string,
  packId: string,
  confirm: string,
  checkIdle: () => void,
  run: ArchiveRun,
) {
  checkIdle();
  const release = reservePack(library, packId);
  try {
    const unlock = acquireFileLock(packLock(library, packId));
    try {
      const { name } = getPack(packId);
      if (confirm !== name)
        throw new CatkitError(
          "bad_input",
          "To delete a pack, confirm its exact name, including capitals.",
        );
      const folder = path.join(library, "deleted-packs");
      fs.mkdirSync(folder, { recursive: true });
      if (!fs.lstatSync(folder).isDirectory())
        throw new Error("The backup folder must be a directory, not a link.");
      const file = path.join(folder, `${releaseSlug(name)}-${crypto.randomUUID()}.catkit.zip`);
      const { bytes } = await inWorker("backup", [packId, file, false], run);
      run.signal?.throwIfAborted();
      checkLibrary(library);
      checkIdle();
      if (!bytes || fs.statSync(file).size !== bytes)
        throw new Error("The backup changed before deletion.");
      const source = packFile(packId, "");
      const removed = temporaryFolder("deleted", path.dirname(source));
      let warning: string | undefined;
      try {
        fs.renameSync(source, path.join(removed, packId));
      } finally {
        await fs.promises.rm(removed, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
          warning = `The pack was deleted but some files remain at ${removed}.`;
        });
      }
      return { packId, name, file, ...(warning && { warning }) };
    } finally {
      unlock();
    }
  } finally {
    release();
  }
}
