import fs from "node:fs";
import path from "node:path";
import { STORE_IMAGES_MANIFEST } from "../shared/store-images.ts";
import { safeArchivePath } from "./project-archives.ts";

const written = new Set(["cover.png", "grid.png", "spin.gif", STORE_IMAGES_MANIFEST]);

const onlyPngs = (folder: string): boolean =>
  fs
    .readdirSync(folder, { withFileTypes: true })
    .every((entry) =>
      entry.isDirectory()
        ? onlyPngs(path.join(folder, entry.name))
        : entry.isFile() && entry.name.toLowerCase().endsWith(".png"),
    );

/**
 * Whether a folder holds an earlier run's images and nothing more: the manifest, the
 * cover, grid and turn, and `pieces/` of PNGs. A rerun replaces the whole folder, so a
 * description or a ZIP kept beside the images must stop it.
 */
function isEarlierRun(folder: string): boolean {
  const entries = fs.readdirSync(folder, { withFileTypes: true });
  return (
    entries.some((entry) => entry.name === STORE_IMAGES_MANIFEST) &&
    entries.every((entry) =>
      entry.name === "pieces"
        ? entry.isDirectory() && onlyPngs(path.join(folder, entry.name))
        : entry.isFile() && written.has(entry.name),
    )
  );
}

/** Refuses a folder that holds anything but the images of an earlier run. */
export function checkStoreImagesFolder(folder: string): void {
  if (!fs.existsSync(folder)) return;
  if (!fs.statSync(folder).isDirectory())
    throw new Error(`${folder} is a file. Choose a folder for the store images.`);
  if (fs.readdirSync(folder).length && !isEarlierRun(folder))
    throw new Error(
      `${folder} already has files in it that CatKit didn't render. Choose an empty folder, or move them out.`,
    );
}

/** The images' folder for a folder the person chose: itself if it is one, else inside it. */
export const storeImagesFolderIn = (chosen: string, name: string) =>
  path.basename(chosen) === name ? chosen : path.join(chosen, name);

/**
 * Writes the images into `folder`, replacing an earlier run's. They are written beside
 * it first and swapped in, so a run that fails leaves the earlier images as they were.
 */
export function writeStoreImages(folder: string, files: ReadonlyArray<[string, Uint8Array]>): void {
  // Through a link to the folder, not over it.
  const target = fs.existsSync(folder) ? fs.realpathSync(folder) : path.resolve(folder);
  checkStoreImagesFolder(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const staged = fs.mkdtempSync(path.join(path.dirname(target), `.${path.basename(target)}-`));
  try {
    for (const [name, bytes] of files) {
      const file = path.join(staged, safeArchivePath(name));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
    }
    // The earlier images step aside until the new ones are in place, and come back
    // if they can't be put there.
    const earlier = fs.existsSync(target) ? `${staged}-earlier` : undefined;
    if (earlier) fs.renameSync(target, earlier);
    try {
      // Something else may have been put there while the new ones were written.
      if (earlier) checkStoreImagesFolder(earlier);
      fs.renameSync(staged, target);
    } catch (cause) {
      if (earlier) fs.renameSync(earlier, target);
      throw cause;
    }
    if (earlier) fs.rmSync(earlier, { recursive: true, force: true });
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
}
