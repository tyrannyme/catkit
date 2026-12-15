import fs from "node:fs";
import path from "node:path";

interface SaveOptions {
  title: string;
  defaultPath: string;
  filters: Array<{ name: string; extensions: string[] }>;
}

/**
 * Where to save an export. A development build with CATKIT_SAVE_DIR set skips the
 * native dialog, which browser automation can't drive, and saves into that folder
 * under the default file name, replacing an earlier file of that name. Returns
 * null when the person cancels the dialog.
 */
export async function chooseSavePath(
  options: SaveOptions,
  app: {
    packaged: boolean;
    show(options: SaveOptions): Promise<{ canceled: boolean; filePath?: string }>;
  },
  directory = process.env.CATKIT_SAVE_DIR,
): Promise<string | null> {
  if (directory && !app.packaged) {
    fs.mkdirSync(directory, { recursive: true });
    return path.join(path.resolve(directory), path.basename(options.defaultPath));
  }
  const result = await app.show(options);
  return result.canceled || !result.filePath ? null : result.filePath;
}
