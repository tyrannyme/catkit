import fs from "node:fs";
import { isPortablePathPart } from "../shared/portable-path.ts";
import { captureFile, filmFile } from "./store.ts";
import { writeWhole } from "./whole-file.ts";

/** The parts of Electron the capture actions use, so tests can stand in for them. */
export type CaptureDesk = {
  /** Puts the image file on the clipboard; false when it can't be read as an image. */
  writeImage(file: string): boolean;
  writeText(text: string): void;
  showItemInFolder(file: string): void;
  /** The save dialog, or CATKIT_SAVE_DIR in development; null when cancelled. */
  saveAs(options: {
    title: string;
    defaultPath: string;
    filters: Array<{ name: string; extensions: string[] }>;
  }): Promise<string | null>;
};

/** A capture's label as a file name: path characters dropped, `.png` added. */
export function captureFileName(label: string, extension = "png"): string {
  const base = label
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 100)
    .replace(/[. ]+$/, "")
    .trim();
  return `${base && isPortablePathPart(base) ? base : "capture"}.${extension}`;
}

/** What the Captures tray's context menu does with a capture's file. */
export function captureActions(desk: CaptureDesk) {
  return {
    copyImage(packId: string, relative: string): void {
      if (!desk.writeImage(captureFile(packId, relative)))
        throw new Error("The capture could not be read as an image.");
    },
    /** One absolute path per line, in the order given. */
    copyPaths(packId: string, relatives: string[]): string[] {
      const files = relatives.map((relative) => captureFile(packId, relative));
      desk.writeText(files.join("\n"));
      return files;
    },
    /** A capture, or a film that a conversation links to. */
    show(packId: string, relative: string): void {
      const find = relative.startsWith("films/") ? filmFile : captureFile;
      desk.showItemInFolder(find(packId, relative));
    },
    /** A clip video recorded in the viewport, saved where the person chooses. */
    async saveVideo(bytes: Uint8Array, label: string): Promise<string | null> {
      const target = await desk.saveAs({
        title: "Export clip video",
        defaultPath: captureFileName(label, "webm"),
        filters: [{ name: "WebM video", extensions: ["webm"] }],
      });
      if (!target) return null;
      writeWhole(target, bytes);
      return target;
    },
    async saveAs(packId: string, relative: string, label: string): Promise<string | null> {
      const file = captureFile(packId, relative);
      const target = await desk.saveAs({
        title: "Save capture",
        defaultPath: captureFileName(label),
        filters: [{ name: "PNG image", extensions: ["png"] }],
      });
      if (!target) return null;
      writeWhole(target, fs.readFileSync(file));
      return target;
    },
  };
}
