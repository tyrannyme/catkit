import type {
  ChatEntry,
  ModelPatch,
  Pack,
  PackHdri,
  PackModel,
  PackPatch,
  PackSummary,
  UnreadablePack,
  PlaygroundScene,
} from "@shared/pack.ts";
import type {
  CallUsage,
  ChatScope,
  ChatThread,
  StepUsage,
  StreamMark,
} from "@shared/chat-threads.ts";
import type { ColorSlot } from "@shared/instance-colors.ts";
import type { ProjectPalette } from "@shared/project-palette.ts";
import type { PackNote } from "@shared/pack-notes.ts";
import type { TurnOutcome, TurnRecord, TurnSkip, TurnSummary } from "@shared/turn-changes.ts";
import type { BuiltStorePack, ReleaseCheck, ReleaseProgress } from "@shared/store-pack.ts";
import type { GlbCollisionResult } from "@shared/collision.ts";
import type { PackCheckReport } from "@shared/pack-check.ts";
import type { PlaygroundRequest, PlaygroundReply } from "@shared/playground-agent.ts";
import type { UserProfile } from "@shared/user-profile.ts";
import type { KeyProvider, SavedEndpoint } from "@shared/providers.ts";
import type { ImageModelInfo } from "@shared/image-models.ts";
import type { TripoBalance } from "@shared/tripo.ts";
import type { UpdateState } from "@shared/updates.ts";
import type { WindowAction } from "@shared/window-action.ts";

declare global {
  interface Window {
    catkit: {
      onPlaygroundCancel(callback: (requestId: string) => void): () => void;
      onPlaygroundRequest(callback: (request: PlaygroundRequest) => void): () => void;
      /** `tool` names the agent tool that changed the pack, when one did. */
      onPackChanged(callback: (packId: string, tool?: string, turn?: string) => void): () => void;
      /** `catkit open` asks for a pack, which packToOpen gives once. */
      onOpenPack(callback: () => void): () => void;
      packToOpen(): Promise<string | undefined>;
      onReleaseProgress(callback: (progress: ReleaseProgress) => void): () => void;
      /** How far a backup or a restore is, in files. */
      onArchiveProgress(callback: (progress: Required<ReleaseProgress>) => void): () => void;
      replyPlayground(requestId: string, reply: PlaygroundReply): void;
      windowState(): Promise<{ maximized: boolean }>;
      windowAction(action: WindowAction): void;
      onWindowStateChanged(callback: (state: { maximized: boolean }) => void): () => void;
      updateState(): Promise<UpdateState>;
      downloadUpdate(): Promise<void>;
      /** Restarts CatKit. */
      installUpdate(): Promise<void>;
      onUpdateChanged(callback: (state: UpdateState) => void): () => void;
      eveOrigin: string;
      /** Ports forwarding to Eve; each conversation uses one, chosen by conversationOrigin. */
      eveRelayOrigins: string[];
      eveToken(): Promise<string>;
      providerStatus(): Promise<
        Record<KeyProvider | "blender" | "codex", boolean> & { endpoints: SavedEndpoint[] }
      >;
      /** OpenRouter's current image models, read with the saved key. */
      imageModels(): Promise<ImageModelInfo[]>;
      tripoBalance(): Promise<TripoBalance | null>;
      openBlender(): Promise<void>;
      getProfile(): Promise<UserProfile>;
      saveProfile(profile: UserProfile): Promise<UserProfile>;
      /** An empty key disconnects the provider. */
      setProviderKey(provider: KeyProvider, key: string): Promise<boolean>;
      /** No address removes the endpoint; no key keeps the one its address has. Returns its name. */
      saveEndpoint(name: string, address: string | null, key?: string): Promise<string>;
      /** The models an endpoint says it has. */
      endpointModels(name: string): Promise<string[]>;
      listPacks(): Promise<PackSummary[]>;
      /** The packs, and the folders that can't be read as one. */
      scanPacks(): Promise<{ packs: PackSummary[]; unreadable: UnreadablePack[] }>;
      /** The pack as JSON; read it with `readPack`. */
      getPackText(packId: string): Promise<string>;
      createPack(name: string): Promise<Pack>;
      updatePack(packId: string, patch: PackPatch): Promise<Pack>;
      setPackFavorite(packId: string, favorite: boolean): Promise<Pack>;
      setPackCover(packId: string, capture: string | null): Promise<Pack>;
      /** `reuseEmpty`: keep the open conversation if it was never used; set only while it is idle. */
      createThread(
        packId: string,
        scope: ChatScope,
        title?: string,
        reuseEmpty?: boolean,
      ): Promise<Pack>;
      updateThread(
        packId: string,
        threadId: string,
        patch: { title?: string; archived?: boolean },
      ): Promise<Pack>;
      setActiveThread(packId: string, threadId: string): Promise<Pack>;
      setThreadSession(packId: string, threadId: string, sessionId: string | null): Promise<void>;
      appendThreadChat(packId: string, threadId: string, entry: ChatEntry): Promise<void>;
      /** The records below return only the thread they changed: a whole pack is slow to send. */
      /** Starts a conversation's turn record, for its Changes card and Undo. */
      startTurn(
        packId: string,
        threadId: string,
        turnId: string,
        automatic: boolean,
      ): Promise<void>;
      /** Closes a turn's record; false when it was already closed or never recorded. */
      endTurn(
        packId: string,
        threadId: string,
        turnId: string,
        outcome: TurnOutcome,
      ): Promise<boolean>;
      openTurn(
        packId: string,
        threadId: string,
      ): Promise<Pick<TurnRecord, "id" | "automatic" | "startedAt"> | null>;
      /** The conversation's closed turns, oldest first, as their Changes cards show them. */
      listTurns(packId: string, threadId: string): Promise<TurnSummary[]>;
      /**
       * Undoes a turn, or redoes an undone one, and tells the agent on its next turn.
       * Nothing applied leaves the turn as it was.
       */
      restoreTurn(
        packId: string,
        threadId: string,
        turnId: string,
        direction: "undo" | "redo",
      ): Promise<{ applied: string[]; skipped: TurnSkip[]; note: string }>;
      recordThreadUsage(
        packId: string,
        threadId: string,
        usage: StepUsage,
        sessionId: string | null,
        mark?: StreamMark,
      ): Promise<ChatThread>;
      /** Reviews and web research report their tokens once per tool call. */
      recordThreadCallUsage(
        packId: string,
        threadId: string,
        callId: string,
        usage: CallUsage,
        mark?: StreamMark,
      ): Promise<ChatThread>;
      /** Paid generations report their cost once per tool call. */
      recordThreadImageCost(
        packId: string,
        threadId: string,
        callId: string,
        costUsd: number,
        kind?: "image" | "model3d",
        credits?: number,
        mark?: StreamMark,
      ): Promise<ChatThread>;
      savePalette(packId: string, palette: ProjectPalette): Promise<Pack>;
      deletePalette(packId: string, paletteId: string): Promise<Pack>;
      saveNote(
        packId: string,
        note: { title: string; text: string },
        noteId?: string,
      ): Promise<PackNote>;
      deleteNote(packId: string, noteId: string): Promise<Pack>;
      addModel(packId: string, name: string, brief?: string): Promise<PackModel>;
      updateModel(packId: string, modelId: string, patch: ModelPatch): Promise<Pack>;
      deleteModel(packId: string, modelId: string): Promise<Pack>;
      importModel(
        packId: string,
        modelId: string | null,
        name: string,
        base64: string,
      ): Promise<Pack>;
      importConverted(
        packId: string,
        modelId: string | null,
        name: string,
        file: File,
      ): Promise<{ pack: Pack; missingTextures: string[] }>;
      addFixture(packId: string, fixtureFile: string): Promise<Pack>;
      addMarkdownDocument(packId: string, name: string, text: string): Promise<Pack>;
      addPdfDocument(
        packId: string,
        name: string,
        source: Uint8Array,
        pages: { text: string; image: Uint8Array }[],
      ): Promise<Pack>;
      updateDocument(
        packId: string,
        documentId: string,
        patch: { name?: string; note?: string },
      ): Promise<Pack>;
      removeDocument(packId: string, documentId: string): Promise<Pack>;
      readDocumentPages(packId: string, documentId: string): Promise<string[]>;
      addReference(packId: string, name: string, base64: string, mime: string): Promise<Pack>;
      importHdri(packId: string, file: File): Promise<{ pack: Pack; hdri: PackHdri }>;
      removeHdri(packId: string, hdriPath: string): Promise<Pack>;
      updateReference(
        packId: string,
        referenceId: string,
        patch: { name?: string; note?: string },
      ): Promise<Pack>;
      /** Off the model when modelId is given, else off the pack; the image stays on disk. */
      removeReference(packId: string, referenceId: string, modelId?: string): Promise<Pack>;
      addModelReference(
        packId: string,
        modelId: string,
        name: string,
        base64: string,
        mime: string,
      ): Promise<Pack>;
      updateModelReference(
        packId: string,
        modelId: string,
        referenceId: string,
        patch: { name?: string; note?: string },
      ): Promise<Pack>;
      readAsset(packId: string, relative: string): Promise<string>;
      readAssetBytes(packId: string, relative: string): Promise<Uint8Array>;
      /** The colours a placed copy of the model can set, and how many unnamed materials it can't. */
      colorSlots(packId: string, modelId: string): Promise<{ slots: ColorSlot[]; unnamed: number }>;
      readThumbnail(packId: string, relative: string): Promise<Uint8Array<ArrayBuffer> | null>;
      saveThumbnail(packId: string, relative: string, bytes: Uint8Array): Promise<void>;
      setScene(packId: string, scene: PlaygroundScene): Promise<Pack>;
      /** Saves `next` only if the scene is still `expected`, inside the pack's lock. */
      /** Resolves to the saved pack as JSON; call it through `pack-read.ts`. */
      replaceScene(
        packId: string,
        expected: PlaygroundScene,
        next: PlaygroundScene,
        revisions?: Record<string, string>,
      ): Promise<string>;
      deleteScene(packId: string, sceneId: string): Promise<Pack>;
      saveCapture(packId: string, base64: string, sceneId?: string): Promise<Pack>;
      /** Returns the saved image's path in the pack. */
      saveAnnotation(packId: string, base64: string): Promise<string>;
      /** Saves an image pasted in chat and returns its path in the pack. */
      saveChatImage(packId: string, base64: string, mime: string): Promise<string>;
      renameCapture(packId: string, relative: string, name: string): Promise<Pack>;
      removeCapture(packId: string, relative: string): Promise<Pack>;
      copyCaptureImage(packId: string, relative: string): Promise<void>;
      /** Copies the captures' absolute paths, one per line, and returns them. */
      copyCapturePaths(packId: string, relatives: string[]): Promise<string[]>;
      /** Reveals the capture's image in the file manager. */
      showCapture(packId: string, relative: string): Promise<void>;
      /** Saves a copy of the image; returns where, or null when cancelled. */
      saveCaptureAs(packId: string, relative: string, label: string): Promise<string | null>;
      /** Saves a clip video where the person chooses; the path, or null when cancelled. */
      saveVideo(bytes: Uint8Array, label: string): Promise<string | null>;
      releaseCheck(packId: string): Promise<ReleaseCheck>;
      releaseActive(packId: string, active: boolean): Promise<void>;
      deletePack(packId: string, confirm: string): Promise<{ file: string; warning?: string }>;
      showDeletedBackup(): Promise<void>;
      /** Shows a History entry's ZIP in the file manager; false when it has moved. */
      showReleaseFile(packId: string, sha256: string): Promise<boolean>;
      checkPack(packId: string): Promise<PackCheckReport>;
      latestPackCheck(packId: string): Promise<PackCheckReport | null>;
      modelCollision(
        packId: string,
        modelId: string,
      ): Promise<Omit<GlbCollisionResult, "bytes"> | null>;
      findTurnaround(packId: string, modelId: string, revisionId: string): Promise<string | null>;
      saveTurnaround(
        packId: string,
        modelId: string,
        revisionId: string,
        base64: string,
      ): Promise<string>;
      /**
       * `showcase` is the showcase scene's GLB and picture, from `exportShowcaseScene`, as base64.
       * Returns the pack with the release added to History, or null when saving is cancelled.
       * A `wip` build is not added to History.
       */
      buildStorePack(
        packId: string,
        showcase: { glb: string; picture: string },
        version: string,
        wip: boolean,
      ): Promise<BuiltStorePack | null>;
      exportBackup(packId: string): Promise<string | null>;
      restoreBackup(): Promise<Pack | null>;
      /** Asks where to save the store images; null when cancelled. Rejects a folder with other files. */
      chooseStoreImagesFolder(packId: string): Promise<string | null>;
      saveStoreImages(folder: string, files: Array<[string, Uint8Array]>): Promise<void>;
      showStoreImages(folder: string): Promise<boolean>;
    };
  }
}
export {};
