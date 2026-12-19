import fs from "node:fs";
import path from "node:path";
import {
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  shell,
  type IpcMainInvokeEvent,
} from "electron";
import { releaseSlug } from "../shared/project-exports.ts";
import { captureActions } from "./capture-actions.ts";
import {
  checkPack,
  findTurnaround,
  getPack,
  latestPackCheck,
  makeFbxCopies,
  modelCollision,
  planBuild,
  releaseCheck,
  reviewRelease,
  releaseFile,
  saveTurnaround,
} from "./store.ts";
import { inWorker } from "../engine/worker.ts";
import { connectEngine, engineByCommand } from "../engine/client.ts";
import { reservePack } from "./pack-deletion.ts";
import {
  storePackFileName,
  type BuiltStorePack,
  type ReleaseProgress,
} from "../shared/store-pack.ts";
import { chooseSavePath } from "./save-path.ts";
import { checkStoreImagesFolder, storeImagesFolderIn, writeStoreImages } from "./store-images.ts";
import { storeImagesFolderName } from "../shared/store-images.ts";

/**
 * The native save dialog, or CATKIT_SAVE_DIR in development. The dialog asks before it returns a
 * file that exists, so only one that is there right afterwards is the person's to replace.
 */
const saveAs = (options: Parameters<typeof chooseSavePath>[0]) =>
  chooseSavePath(options, {
    packaged: app.isPackaged,
    show: (dialogOptions) => dialog.showSaveDialog(dialogOptions),
  });

/** The folders Store images was told to save into, until CatKit quits. */
const storeImagesFolders = new Set<string>();

/** WIP builds aren't in History, so Show in folder finds them here, by hash, until CatKit quits. */
const wipFiles = new Map<string, string>();

const archiveProgress =
  ({ sender }: IpcMainInvokeEvent, label: string) =>
  (done: number, total: number) => {
    if (!sender.isDestroyed()) sender.send("catkit:archive-progress", { label, done, total });
  };

export function registerProjectIpc(library: string) {
  const releases = new Map<string, () => void>();
  ipcMain.handle("catkit:release-active", ({ sender }, packId: string, active: boolean) => {
    const key = `${sender.id}:${packId}`;
    if (!active) return releases.get(key)?.();
    const unlock = reservePack(library, packId);
    const end = () => {
      releases.delete(key);
      sender.off("destroyed", end);
      sender.off("did-start-loading", end);
      unlock();
    };
    releases.set(key, end);
    sender.once("destroyed", end);
    sender.once("did-start-loading", end);
  });
  let lastBackup: string | undefined;
  ipcMain.handle("catkit:show-deleted-backup", () => {
    if (lastBackup) shell.showItemInFolder(lastBackup);
  });
  ipcMain.handle("catkit:delete-pack", async (_event, packId: string, confirm: string) => {
    const client = connectEngine(
      engineByCommand({ library, userData: app.getPath("userData") }, process.env.CATKIT_APP_ROOT),
    );
    const request = { owner: "studio", cwd: process.cwd() };
    let reply = await client.call(
      { name: "delete_pack", kind: "build" },
      { ...request, input: { packId, confirm } },
    );
    while (reply.ok && "running" in reply)
      reply = await client.call(
        { name: "get_job", kind: "read" },
        {
          ...request,
          input: { jobId: reply.running.jobId },
        },
      );
    if (!reply.ok)
      throw new Error([reply.error.message, reply.error.next].filter(Boolean).join(" "));
    const result = reply.result.data as { file: string; warning?: string };
    lastBackup = result.file;
    return result;
  });
  ipcMain.handle("catkit:check-pack", (_event, packId: string) => checkPack(packId));
  ipcMain.handle("catkit:latest-pack-check", (_event, packId: string) => latestPackCheck(packId));
  ipcMain.handle("catkit:model-collision", (_event, packId: string, modelId: string) =>
    modelCollision(packId, modelId),
  );
  ipcMain.handle(
    "catkit:find-turnaround",
    (_event, packId: string, modelId: string, revisionId: string) =>
      findTurnaround(packId, modelId, revisionId),
  );
  ipcMain.handle(
    "catkit:save-turnaround",
    (_event, packId: string, modelId: string, revisionId: string, base64: string) =>
      saveTurnaround(packId, modelId, revisionId, base64),
  );
  ipcMain.handle("catkit:release-check", async (_event, packId: string) =>
    getPack(packId).releaseHistory?.length
      ? (await reviewRelease(packId)).check
      : releaseCheck(packId),
  );
  ipcMain.handle(
    "catkit:build-store-pack",
    async (
      event,
      packId: string,
      showcase: { glb: string; picture: string },
      version: string,
      wip = false,
    ): Promise<BuiltStorePack | null> => {
      const pack = getPack(packId);
      const { pieces } = planBuild(pack, version, { wip });
      const fileName = storePackFileName(pack.name, version, { wip });
      const report = async (progress: ReleaseProgress) =>
        event.sender.send("catkit:release-progress", progress);
      // The plan's checks and every FBX conversion run before asking where to save.
      await makeFbxCopies(packId, pieces, report);
      await report({ label: `Choosing where to save ${fileName}` });
      const filePath = await saveAs({
        title: wip ? "Build WIP store ZIP" : "Build store ZIP",
        defaultPath: fileName,
        filters: [{ name: "ZIP archive", extensions: ["zip"] }],
      });
      if (!filePath) return null;
      const overwrite = fs.existsSync(filePath);
      await report({ label: "Reading the models and extracting the palette atlas" });
      const label = `Packing files into ${path.basename(filePath)}`;
      const { bytes, sha256 } = await inWorker(
        "release",
        [
          {
            pack,
            showcase: {
              glb: Buffer.from(showcase.glb, "base64"),
              picture: Buffer.from(showcase.picture, "base64"),
            },
            version,
            wip,
            zip: filePath,
            overwrite,
          },
        ],
        { onProgress: (done, total) => void report({ label, done, total }) },
      );
      if (wip) wipFiles.set(sha256, filePath);
      const zip = { fileName: path.basename(filePath), path: filePath, bytes, sha256 };
      return { pack: getPack(packId), wip, zip };
    },
  );
  ipcMain.handle("catkit:show-release-file", (_event, packId: string, sha256: string) => {
    const wipFile = wipFiles.get(sha256);
    const file =
      releaseFile(packId, sha256) ?? (wipFile && fs.existsSync(wipFile) ? wipFile : null);
    if (file) shell.showItemInFolder(file);
    return file !== null;
  });
  const captures = captureActions({
    writeImage(file) {
      const image = nativeImage.createFromPath(file);
      if (image.isEmpty()) return false;
      clipboard.writeImage(image);
      return true;
    },
    writeText: (text) => clipboard.writeText(text),
    showItemInFolder: (file) => shell.showItemInFolder(file),
    saveAs,
  });
  ipcMain.handle("catkit:copy-capture-image", (_event, packId: string, relative: string) =>
    captures.copyImage(packId, relative),
  );
  ipcMain.handle("catkit:copy-capture-paths", (_event, packId: string, relatives: string[]) =>
    captures.copyPaths(packId, relatives),
  );
  ipcMain.handle("catkit:show-capture", (_event, packId: string, relative: string) =>
    captures.show(packId, relative),
  );
  ipcMain.handle("catkit:save-video", (_event, bytes: Uint8Array, label: string) =>
    captures.saveVideo(bytes, label),
  );
  ipcMain.handle(
    "catkit:save-capture-as",
    (_event, packId: string, relative: string, label: string) =>
      captures.saveAs(packId, relative, label),
  );
  ipcMain.handle("catkit:export-backup", async (event, packId: string) => {
    const pack = getPack(packId);
    const filePath = await saveAs({
      title: "Back up all versions, conversations and references",
      defaultPath: `${releaseSlug(pack.name)}.catkit.zip`,
      filters: [{ name: "CatKit project backup", extensions: ["zip"] }],
    });
    if (!filePath) return null;
    const label = `Backing up ${pack.name}`;
    await inWorker("backup", [packId, filePath, fs.existsSync(filePath)], {
      onProgress: archiveProgress(event, label),
    });
    return filePath;
  });
  ipcMain.handle("catkit:choose-store-images-folder", async (_event, packId: string) => {
    const name = storeImagesFolderName(getPack(packId).name);
    const folder = await chooseSavePath(
      { title: "Choose where to put the store images", defaultPath: name, filters: [] },
      {
        packaged: app.isPackaged,
        // A folder dialog: a save dialog opens a folder that already exists instead of
        // returning it, so the same folder could never be chosen again.
        async show({ title }) {
          const result = await dialog.showOpenDialog({
            title,
            buttonLabel: "Save here",
            properties: ["openDirectory", "createDirectory"],
          });
          const chosen = result.filePaths[0];
          return result.canceled || !chosen
            ? { canceled: true }
            : { canceled: false, filePath: storeImagesFolderIn(chosen, name) };
        },
      },
    );
    if (!folder) return null;
    checkStoreImagesFolder(folder);
    storeImagesFolders.add(folder);
    return folder;
  });
  ipcMain.handle(
    "catkit:save-store-images",
    (_event, folder: string, files: Array<[string, Uint8Array]>) => {
      // Only into a folder this window was given by the handler above.
      if (!storeImagesFolders.has(folder)) throw new Error("Choose a folder for the store images.");
      writeStoreImages(folder, files);
    },
  );
  ipcMain.handle("catkit:show-store-images", (_event, folder: string) => {
    const cover = path.join(folder, "cover.png");
    if (!fs.existsSync(cover)) return false;
    shell.showItemInFolder(cover);
    return true;
  });
  ipcMain.handle("catkit:restore-backup", async (event) => {
    const result = await dialog.showOpenDialog({
      title: "Restore a pack without running its scripts",
      properties: ["openFile"],
      filters: [{ name: "CatKit project backup", extensions: ["zip"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const { packId } = await inWorker("restore", [result.filePaths[0]], {
      onProgress: archiveProgress(event, "Restoring the backup"),
    });
    return getPack(packId);
  });
}
