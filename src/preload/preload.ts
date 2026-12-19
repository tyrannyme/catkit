import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { ProjectPalette } from "@shared/project-palette.ts";
import type { ChatEntry, ModelPatch, PackPatch, PlaygroundScene } from "@shared/pack.ts";
import type { CallUsage, ChatScope, StepUsage, StreamMark } from "@shared/chat-threads.ts";
import type { PlaygroundRequest, PlaygroundReply } from "@shared/playground-agent.ts";
import type { UserProfile } from "@shared/user-profile.ts";
import type { KeyProvider } from "@shared/providers.ts";
import type { ReleaseProgress } from "@shared/store-pack.ts";
import type { TurnOutcome } from "@shared/turn-changes.ts";
import type { UpdateState } from "@shared/updates.ts";
import type { WindowAction } from "@shared/window-action.ts";

const api = {
  onPlaygroundCancel: (callback: (requestId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: string) => callback(requestId);
    ipcRenderer.on("catkit:playground-cancel", listener);
    return () => ipcRenderer.removeListener("catkit:playground-cancel", listener);
  },
  onPlaygroundRequest: (callback: (request: PlaygroundRequest) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, request: PlaygroundRequest) =>
      callback(request);
    ipcRenderer.on("catkit:playground-request", listener);
    return () => ipcRenderer.removeListener("catkit:playground-request", listener);
  },
  onPackChanged: (callback: (packId: string, tool?: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, packId: string, tool?: string) =>
      callback(packId, tool);
    ipcRenderer.on("catkit:pack-changed", listener);
    return () => ipcRenderer.removeListener("catkit:pack-changed", listener);
  },
  onOpenPack: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("catkit:open-pack", listener);
    return () => ipcRenderer.removeListener("catkit:open-pack", listener);
  },
  packToOpen: (): Promise<string | undefined> => ipcRenderer.invoke("catkit:pack-to-open"),
  onReleaseProgress: (callback: (progress: ReleaseProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: ReleaseProgress) =>
      callback(progress);
    ipcRenderer.on("catkit:release-progress", listener);
    return () => ipcRenderer.removeListener("catkit:release-progress", listener);
  },
  onArchiveProgress: (callback: (progress: Required<ReleaseProgress>) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: Required<ReleaseProgress>) =>
      callback(progress);
    ipcRenderer.on("catkit:archive-progress", listener);
    return () => ipcRenderer.removeListener("catkit:archive-progress", listener);
  },
  replyPlayground: (requestId: string, reply: PlaygroundReply): void =>
    ipcRenderer.send("catkit:playground-reply", requestId, reply),
  windowState: (): Promise<{ maximized: boolean }> => ipcRenderer.invoke("catkit:window-state"),
  windowAction: (action: WindowAction): void => ipcRenderer.send("catkit:window-action", action),
  onWindowStateChanged: (callback: (state: { maximized: boolean }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: { maximized: boolean }) =>
      callback(state);
    ipcRenderer.on("catkit:window-state-changed", listener);
    return () => ipcRenderer.removeListener("catkit:window-state-changed", listener);
  },
  updateState: (): Promise<UpdateState> => ipcRenderer.invoke("catkit:update-state"),
  downloadUpdate: (): Promise<void> => ipcRenderer.invoke("catkit:download-update"),
  installUpdate: (): Promise<void> => ipcRenderer.invoke("catkit:install-update"),
  onUpdateChanged: (callback: (state: UpdateState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: UpdateState) => callback(state);
    ipcRenderer.on("catkit:update-changed", listener);
    return () => ipcRenderer.removeListener("catkit:update-changed", listener);
  },
  // Chosen before the window opens; each worktree runs its agent on its own port.
  eveOrigin: ipcRenderer.sendSync("catkit:eve-origin") as string,
  // Conversations talk to Eve through these, so their open streams never fill one host's six connections.
  eveRelayOrigins: ipcRenderer.sendSync("catkit:eve-relay-origins") as string[],
  eveToken: () => ipcRenderer.invoke("catkit:eve-token"),
  providerStatus: () => ipcRenderer.invoke("catkit:provider-status"),
  imageModels: () => ipcRenderer.invoke("catkit:image-models"),
  tripoBalance: () => ipcRenderer.invoke("catkit:tripo-balance"),
  openBlender: () => ipcRenderer.invoke("catkit:open-blender"),
  getProfile: () => ipcRenderer.invoke("catkit:get-profile"),
  saveProfile: (profile: UserProfile) => ipcRenderer.invoke("catkit:save-profile", profile),
  setProviderKey: (provider: KeyProvider, key: string) =>
    ipcRenderer.invoke("catkit:set-provider-key", provider, key),
  saveEndpoint: (name: string, address: string | null, key?: string) =>
    ipcRenderer.invoke("catkit:save-endpoint", name, address, key),
  endpointModels: (name: string) => ipcRenderer.invoke("catkit:endpoint-models", name),
  listPacks: () => ipcRenderer.invoke("catkit:list-packs"),
  scanPacks: () => ipcRenderer.invoke("catkit:scan-packs"),
  getPackText: (packId: string) => ipcRenderer.invoke("catkit:get-pack-text", packId),
  createPack: (name: string) => ipcRenderer.invoke("catkit:create-pack", name),
  updatePack: (packId: string, patch: PackPatch) =>
    ipcRenderer.invoke("catkit:update-pack", packId, patch),
  setPackFavorite: (packId: string, favorite: boolean) =>
    ipcRenderer.invoke("catkit:set-pack-favorite", packId, favorite),
  setPackCover: (packId: string, capture: string | null) =>
    ipcRenderer.invoke("catkit:set-pack-cover", packId, capture),
  createThread: (packId: string, scope: ChatScope, title = "", reuseEmpty = false) =>
    ipcRenderer.invoke("catkit:create-thread", packId, scope, title, reuseEmpty),
  updateThread: (packId: string, threadId: string, patch: { title?: string; archived?: boolean }) =>
    ipcRenderer.invoke("catkit:update-thread", packId, threadId, patch),
  setActiveThread: (packId: string, threadId: string) =>
    ipcRenderer.invoke("catkit:set-active-thread", packId, threadId),
  setThreadSession: (packId: string, threadId: string, sessionId: string | null) =>
    ipcRenderer.invoke("catkit:set-thread-session", packId, threadId, sessionId),
  appendThreadChat: (packId: string, threadId: string, entry: ChatEntry) =>
    ipcRenderer.invoke("catkit:append-thread-chat", packId, threadId, entry),
  startTurn: (packId: string, threadId: string, turnId: string, automatic: boolean) =>
    ipcRenderer.invoke("catkit:start-turn", packId, threadId, turnId, automatic),
  endTurn: (packId: string, threadId: string, turnId: string, outcome: TurnOutcome) =>
    ipcRenderer.invoke("catkit:end-turn", packId, threadId, turnId, outcome),
  openTurn: (packId: string, threadId: string) =>
    ipcRenderer.invoke("catkit:open-turn", packId, threadId),
  listTurns: (packId: string, threadId: string) =>
    ipcRenderer.invoke("catkit:list-turns", packId, threadId),
  restoreTurn: (packId: string, threadId: string, turnId: string, direction: "undo" | "redo") =>
    ipcRenderer.invoke("catkit:restore-turn", packId, threadId, turnId, direction),
  recordThreadUsage: (
    packId: string,
    threadId: string,
    usage: StepUsage,
    sessionId: string | null,
    mark?: StreamMark,
  ) => ipcRenderer.invoke("catkit:record-thread-usage", packId, threadId, usage, sessionId, mark),
  recordThreadCallUsage: (
    packId: string,
    threadId: string,
    callId: string,
    usage: CallUsage,
    mark?: StreamMark,
  ) => ipcRenderer.invoke("catkit:record-thread-call-usage", packId, threadId, callId, usage, mark),
  recordThreadImageCost: (
    packId: string,
    threadId: string,
    callId: string,
    costUsd: number,
    kind?: "image" | "model3d",
    credits?: number,
    mark?: StreamMark,
  ) =>
    ipcRenderer.invoke(
      "catkit:record-thread-image-cost",
      packId,
      threadId,
      callId,
      costUsd,
      kind,
      credits,
      mark,
    ),
  savePalette: (packId: string, palette: ProjectPalette) =>
    ipcRenderer.invoke("catkit:save-palette", packId, palette),
  deletePalette: (packId: string, paletteId: string) =>
    ipcRenderer.invoke("catkit:delete-palette", packId, paletteId),
  saveNote: (packId: string, note: { title: string; text: string }, noteId?: string) =>
    ipcRenderer.invoke("catkit:save-note", packId, note, noteId),
  deleteNote: (packId: string, noteId: string) =>
    ipcRenderer.invoke("catkit:delete-note", packId, noteId),
  addModel: (packId: string, name: string, brief?: string) =>
    ipcRenderer.invoke("catkit:add-model", packId, name, brief),
  updateModel: (packId: string, modelId: string, patch: ModelPatch) =>
    ipcRenderer.invoke("catkit:update-model", packId, modelId, patch),
  deleteModel: (packId: string, modelId: string) =>
    ipcRenderer.invoke("catkit:delete-model", packId, modelId),
  importModel: (packId: string, modelId: string | null, name: string, base64: string) =>
    ipcRenderer.invoke("catkit:import-model", packId, modelId, name, base64),
  /** Blender reads the FBX or VOX from disk so an FBX's relative texture paths still resolve. */
  importConverted: (packId: string, modelId: string | null, name: string, file: File) =>
    ipcRenderer.invoke(
      "catkit:import-converted",
      packId,
      modelId,
      name,
      webUtils.getPathForFile(file),
    ),
  addFixture: (packId: string, fixtureFile: string) =>
    ipcRenderer.invoke("catkit:add-fixture", packId, fixtureFile),
  /** The main process reads the HDRI from disk; maps can be tens of megabytes. */
  importHdri: (packId: string, file: File) =>
    ipcRenderer.invoke("catkit:import-hdri", packId, webUtils.getPathForFile(file)),
  /** Refused while a scene is lit by the HDRI. */
  removeHdri: (packId: string, hdriPath: string) =>
    ipcRenderer.invoke("catkit:remove-hdri", packId, hdriPath),
  addMarkdownDocument: (packId: string, name: string, text: string) =>
    ipcRenderer.invoke("catkit:add-markdown-document", packId, name, text),
  addPdfDocument: (
    packId: string,
    name: string,
    source: Uint8Array,
    pages: { text: string; image: Uint8Array }[],
  ) => ipcRenderer.invoke("catkit:add-pdf-document", packId, name, source, pages),
  updateDocument: (packId: string, documentId: string, patch: { name?: string; note?: string }) =>
    ipcRenderer.invoke("catkit:update-document", packId, documentId, patch),
  removeDocument: (packId: string, documentId: string) =>
    ipcRenderer.invoke("catkit:remove-document", packId, documentId),
  readDocumentPages: (packId: string, documentId: string) =>
    ipcRenderer.invoke("catkit:read-document-pages", packId, documentId),
  addReference: (packId: string, name: string, base64: string, mime: string) =>
    ipcRenderer.invoke("catkit:add-reference", packId, name, base64, mime),
  updateReference: (packId: string, referenceId: string, patch: { name?: string; note?: string }) =>
    ipcRenderer.invoke("catkit:update-reference", packId, referenceId, patch),
  removeReference: (packId: string, referenceId: string, modelId?: string) =>
    ipcRenderer.invoke("catkit:remove-reference", packId, referenceId, modelId),
  addModelReference: (
    packId: string,
    modelId: string,
    name: string,
    base64: string,
    mime: string,
  ) => ipcRenderer.invoke("catkit:add-model-reference", packId, modelId, name, base64, mime),
  updateModelReference: (
    packId: string,
    modelId: string,
    referenceId: string,
    patch: { name?: string; note?: string },
  ) => ipcRenderer.invoke("catkit:update-model-reference", packId, modelId, referenceId, patch),
  readAsset: (packId: string, relative: string) =>
    ipcRenderer.invoke("catkit:read-asset", packId, relative),
  readAssetBytes: (packId: string, relative: string) =>
    ipcRenderer.invoke("catkit:read-asset-bytes", packId, relative),
  colorSlots: (packId: string, modelId: string) =>
    ipcRenderer.invoke("catkit:color-slots", packId, modelId),
  readThumbnail: (packId: string, relative: string) =>
    ipcRenderer.invoke("catkit:read-thumbnail", packId, relative),
  saveThumbnail: (packId: string, relative: string, bytes: Uint8Array) =>
    ipcRenderer.invoke("catkit:save-thumbnail", packId, relative, bytes),
  setScene: (packId: string, scene: PlaygroundScene) =>
    ipcRenderer.invoke("catkit:set-scene", packId, scene),
  replaceScene: (
    packId: string,
    expected: PlaygroundScene,
    next: PlaygroundScene,
    revisions?: Record<string, string>,
  ) => ipcRenderer.invoke("catkit:replace-scene", packId, expected, next, revisions),
  deleteScene: (packId: string, sceneId: string) =>
    ipcRenderer.invoke("catkit:delete-scene", packId, sceneId),
  saveCapture: (packId: string, base64: string, sceneId?: string) =>
    ipcRenderer.invoke("catkit:save-capture", packId, base64, sceneId),
  saveAnnotation: (packId: string, base64: string) =>
    ipcRenderer.invoke("catkit:save-annotation", packId, base64),
  saveChatImage: (packId: string, base64: string, mime: string) =>
    ipcRenderer.invoke("catkit:save-chat-image", packId, base64, mime),
  renameCapture: (packId: string, relative: string, name: string) =>
    ipcRenderer.invoke("catkit:rename-capture", packId, relative, name),
  removeCapture: (packId: string, relative: string) =>
    ipcRenderer.invoke("catkit:remove-capture", packId, relative),
  copyCaptureImage: (packId: string, relative: string) =>
    ipcRenderer.invoke("catkit:copy-capture-image", packId, relative),
  copyCapturePaths: (packId: string, relatives: string[]) =>
    ipcRenderer.invoke("catkit:copy-capture-paths", packId, relatives),
  showCapture: (packId: string, relative: string) =>
    ipcRenderer.invoke("catkit:show-capture", packId, relative),
  saveCaptureAs: (packId: string, relative: string, label: string) =>
    ipcRenderer.invoke("catkit:save-capture-as", packId, relative, label),
  saveVideo: (bytes: Uint8Array, label: string) =>
    ipcRenderer.invoke("catkit:save-video", bytes, label),
  releaseCheck: (packId: string) => ipcRenderer.invoke("catkit:release-check", packId),
  releaseActive: (packId: string, active: boolean) =>
    ipcRenderer.invoke("catkit:release-active", packId, active),
  deletePack: (packId: string, confirm: string) =>
    ipcRenderer.invoke("catkit:delete-pack", packId, confirm),
  showDeletedBackup: () => ipcRenderer.invoke("catkit:show-deleted-backup"),
  showReleaseFile: (packId: string, sha256: string) =>
    ipcRenderer.invoke("catkit:show-release-file", packId, sha256),
  checkPack: (packId: string) => ipcRenderer.invoke("catkit:check-pack", packId),
  latestPackCheck: (packId: string) => ipcRenderer.invoke("catkit:latest-pack-check", packId),
  modelCollision: (packId: string, modelId: string) =>
    ipcRenderer.invoke("catkit:model-collision", packId, modelId),
  findTurnaround: (packId: string, modelId: string, revisionId: string) =>
    ipcRenderer.invoke("catkit:find-turnaround", packId, modelId, revisionId),
  saveTurnaround: (packId: string, modelId: string, revisionId: string, base64: string) =>
    ipcRenderer.invoke("catkit:save-turnaround", packId, modelId, revisionId, base64),
  buildStorePack: (
    packId: string,
    showcase: { glb: string; picture: string },
    version: string,
    wip: boolean,
  ) => ipcRenderer.invoke("catkit:build-store-pack", packId, showcase, version, wip),
  exportBackup: (packId: string) => ipcRenderer.invoke("catkit:export-backup", packId),
  restoreBackup: () => ipcRenderer.invoke("catkit:restore-backup"),
  chooseStoreImagesFolder: (packId: string) =>
    ipcRenderer.invoke("catkit:choose-store-images-folder", packId),
  saveStoreImages: (folder: string, files: Array<[string, Uint8Array]>) =>
    ipcRenderer.invoke("catkit:save-store-images", folder, files),
  showStoreImages: (folder: string) => ipcRenderer.invoke("catkit:show-store-images", folder),
};

/** Electron prefixes an error from the main process with the channel it came through. */
const plainError = (cause: unknown) => {
  const message = cause instanceof Error ? cause.message : String(cause);
  throw new Error(message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ""));
};
contextBridge.exposeInMainWorld(
  "catkit",
  Object.fromEntries(
    Object.entries(api).map(([name, value]) => {
      if (typeof value !== "function") return [name, value];
      const call = value as (...args: unknown[]) => unknown;
      const plain = (...args: unknown[]) => {
        const answer = call(...args);
        return answer instanceof Promise ? answer.catch(plainError) : answer;
      };
      return [name, plain];
    }),
  ),
);
// The synchronous origin requests are done. Main can read ahead without holding up preload.
ipcRenderer.send("catkit:prepare-pack");
