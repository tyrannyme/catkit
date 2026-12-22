import { validateBytes } from "gltf-validator";
import {
  sceneEffectSchema,
  effectEditSchema,
  EFFECTS_FORMAT,
  effectSetSchema,
  effectText,
  type EffectSet,
} from "../shared/effects.ts";
import { carryPieces, checkFit, type Spots } from "../shared/scene-fit.ts";
import { showcaseScene } from "../shared/store-pack.ts";
import { glbSpots, type Spot } from "../shared/glb-spots.ts";
import {
  shotsSchema,
  worldSchema,
  packFilmSchema,
  validateAttachments,
} from "../shared/scene-shots.ts";
import {
  documentPagePath,
  documentTextPath,
  maxMarkdownBytes,
  maxPdfBytes,
  maxPdfPages,
  splitMarkdown,
} from "../shared/documents.ts";
import { sceneLightsSchema } from "../shared/scene-lights.ts";
import { instanceColorsSchema } from "../shared/instance-colors.ts";
import { workCheckpointSchema, type WorkCheckpoint } from "../shared/work-checkpoint.ts";
import { postprocessingSchema } from "../shared/scene-postprocessing.ts";
import { sceneParticlesSchema } from "../shared/scene-particles.ts";
import { sceneGroupsSchema, tidyGroups } from "../shared/scene-groups.ts";
import crypto from "node:crypto";
import { currentInvocation } from "../engine/context.ts";
import { CatkitError, errorInfo } from "../shared/errors.ts";
import { damagedFile, readJson } from "./json-file.ts";
import {
  changePack,
  checkLibrary,
  checkPackFile,
  checkPackFormat,
  openLibrary,
  packLock,
  repairPack,
} from "./library-format.ts";
import { assertFileLockHeld } from "./pack-lock.ts";
import { projectPaletteSchema, type ProjectPalette } from "../shared/project-palette.ts";
import { maxPackNotes, packNoteInputSchema, type PackNote } from "../shared/pack-notes.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  normalizeModelFolder,
  releaseSlug,
  type ModelProvenance,
} from "../shared/project-exports.ts";
import { hdriFolder, hdriKind, hdriPreviewPng, maxHdriBytes, prepareHdri } from "../shared/hdri.ts";
import { decodeHdri } from "../shared/hdri-decode.ts";
import {
  projectFile,
  restoreProjectBackup,
  writeProjectBackup,
  type ArchiveRun,
} from "./project-archives.ts";
import {
  environmentSchema,
  groundSurfaceHeightAt,
  terrainSchema,
  waterSchema,
} from "../shared/scene-environment.ts";
import { glbClips } from "../shared/glb-clips.ts";
import { sceneKit } from "../shared/scene-kit.ts";
import { parseGlb } from "../shared/glb.ts";
import { humanoidIssues } from "../shared/humanoid.ts";
import {
  inspectGlbComplexity,
  type GlbComplexity,
  type GlbDocument,
} from "../shared/glb-complexity.ts";
import { describeLicense } from "../shared/licenses.ts";
import { checkModelRules } from "../shared/model-rules.ts";
import { effectiveTriangleBudget, parseTriangleBudget } from "../shared/triangle-budget.ts";
import { fbxRecord, hasCurrentFbx } from "./fbx-copies.ts";
import { convertFbxBatch, convertModelFile } from "./model-convert.ts";
import { maxModelBytes, requireWholeGlb } from "./glb-check.ts";
import { discard, holds, placeFile, stageFile, sweepStaged, writeWhole } from "./whole-file.ts";
import type { TripoProvenance } from "../shared/tripo.ts";
import type { PolyHavenUse } from "../shared/polyhaven.ts";
import { storePackFiles, type Showcase, type StoreFiles } from "./store-pack.ts";
import { digestOf, type Digest } from "./zip.ts";
import {
  fbxCopyPath,
  fbxRecordPath,
  nextReleaseVersion,
  planStorePack,
  releaseChanges,
  validReleaseVersion,
  type BuildChoice,
  type ReleaseCheck,
  type ReleaseProgress,
  type StorePiece,
  type StoreRelease,
} from "../shared/store-pack.ts";
import { glbEdges, type Tile } from "../shared/glb-edges.ts";
import { releaseGlb } from "./glb-compact.ts";
import { addGlbCollision } from "./glb-collision.ts";
import { mergeGlbParts, restoreGlbRig } from "./glb-parts.ts";
import { orderTextureSets } from "./glb-texture-sets.ts";
import {
  COLLISION_LABELS,
  collisionSummary,
  describeCollision,
  type GlbCollisionResult,
} from "../shared/collision.ts";
import { measureInGodot } from "./godot-check.ts";
import {
  checkPiece,
  planPackCheck,
  type GodotMeasurement,
  type PackCheckReport,
} from "../shared/pack-check.ts";
import {
  autoTitleAllowed,
  defaultThreadTitle,
  ensureChatThreads,
  isUnusedThread,
  stepUsageFromEvent,
  type ChatScope,
  type ChatThread,
  backgroundCallSources,
  type BackgroundCall,
  type CallUsage,
  type ModelSpend,
  type StepUsage,
  type StreamMark,
  type ThreadSpend,
  type ThreadTurnUsage,
} from "../shared/chat-threads.ts";
import { apiCostUsd, stepCostUsd } from "../shared/model-pricing.ts";
import { keptReviews, type Acceptance, type ModelReviewRecord } from "../shared/model-review.ts";
import { stepTimingFrom } from "../shared/run-timing.ts";
import {
  closeTurn,
  keptTurnBytes,
  keptTurnBytesMax,
  keptTurnRecords,
  keptTurnRecordsMax,
  restoreNote,
  restoreTurn,
  touchTurn,
  turnSummary,
  writtenKeys,
  type TurnOutcome,
  type TurnRecord,
  type TurnSkip,
  type TurnSummary,
} from "../shared/turn-changes.ts";
import {
  checkModuleName,
  comparePackSummaries,
  isModuleName,
  modulePathPattern,
  moduleVersion,
  packSummary,
  sampleFixtures,
  selectedRevision,
  type ChatEntry,
  type ModelPatch,
  type ModelSource,
  type PackDocument,
  type PackFilm,
  type Pack,
  type PackHdri,
  type PackModel,
  type ModelRevision,
  type PackModule,
  type PackPatch,
  type PackSummary,
  type UnreadablePack,
  type PlaygroundScene,
  type ScriptBase,
} from "../shared/pack.ts";
import { temporaryFolder } from "./temporary.ts";

const root = () =>
  process.env.CATKIT_DATA_DIR ?? path.join(os.homedir(), ".local", "share", "CatKit");
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const packsPath = () => path.join(root(), "packs");
const packDir = (packId: string) => path.join(packsPath(), safeId(packId));
const manifestPath = (packId: string) => path.join(packDir(packId), "pack.json");

/** Per-thread memory is a pack artifact, included in project backups. */
export function chatMemoryDirectory(packId: string, threadId: string): string {
  findThread(getPack(packId), threadId);
  return path.join(packDir(packId), "chat-memory", safeId(threadId));
}

function safeId(value: string): string {
  if (!/^[a-f0-9-]{36}$/.test(value)) throw new Error("Invalid pack or item ID.");
  return value;
}

function fileInPack(packId: string, relative: string): string {
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes("..")) {
    throw new Error("Invalid asset path.");
  }
  return path.join(packDir(packId), relative);
}

/** Where a file of the pack is on disk; throws for a path outside the pack. */
export const packFile = fileInPack;

// Every manifest mutation must lock before reading, not just before renaming.
const withPackLock = <T>(packId: string, change: () => T): T =>
  changePack(root(), safeId(packId), change);
const packLockPath = (packId: string) => packLock(root(), safeId(packId));

/**
 * Changes files in a folder of a pack that other code keeps there, such as a conversation's
 * memory, by the rules of every other change to the pack. A folder elsewhere has none.
 */
export function changeFilesIn<T>(folder: string, change: () => T): T {
  const [packId = ""] = path.relative(packsPath(), folder).split(path.sep);
  return /^[a-f0-9-]{36}$/.test(packId) ? withPackLock(packId, change) : change();
}

/** The conversation turn whose tool is writing, in the agent's process; null elsewhere. */
export type TurnOrigin = { packId: string; threadId: string; turnId: string };
let turnOrigin: () => TurnOrigin | null = () => null;
/** The agent's process names the turn its tools run in, so their writes are the turn's. */
export function setTurnOrigin(origin: () => TurnOrigin | null): void {
  turnOrigin = origin;
}
/** The packs this process has cleared of what killed processes left half written. */
const swept = new Set<string>();
// The pack the latest writePack saved, so a turn's write can see what it changed.
let lastWritten: Pack | null = null;

const mutatePack = <T>(packId: string, mutate: () => T): T =>
  withPackLock(packId, () => {
    const origin = turnOrigin();
    if (origin?.packId !== packId || !turnExists(packId, origin.threadId, origin.turnId))
      return mutate();
    // Only a write that changes items reads the record, and only those items count.
    const prior = getPack(packId);
    lastWritten = null;
    const result = mutate();
    const written = lastWritten as Pack | null;
    if (written?.id !== packId) return result;
    const keys = writtenKeys(prior, written);
    // The pack is saved: a record that can't be written mustn't fail the write, or the
    // tool would try again and save it twice.
    if (keys.length)
      try {
        recordTouch(packId, origin, keys, prior, written);
      } catch (cause) {
        console.warn("[catkit] Could not record the turn's write:", cause);
      }
    return result;
  });

function writePack(pack: Pack, touch = true): Pack {
  assertFileLockHeld(packLockPath(pack.id));
  if (pack.films) packFilmSchema.array().parse(pack.films);
  if (pack.world) {
    const { sceneId, shotId } = worldSchema.parse(pack.world);
    if (!pack.scenes.find((s) => s.id === sceneId)?.shots?.some((s) => s.id === shotId))
      throw new Error("Choose a saved shot for the pack world.");
  }
  lastWritten = pack;
  ensureChatThreads(pack);
  if (touch) pack.updatedAt = now();
  // Compact: pretty-printing a large manifest costs three times as long on the thread
  // that carries window input.
  const written = JSON.stringify(pack);
  writeWhole(manifestPath(pack.id), written);
  if (!swept.has(packDir(pack.id))) {
    swept.add(packDir(pack.id));
    sweepStaged(packDir(pack.id));
  }
  // The lock is held, so this is the file as it now stands: the next read of it need not
  // read and parse what was just written.
  try {
    keepPackView(pack.id, pack, undefined, written);
  } catch {
    // The manifest is saved; failing to note it must not read as a failed save.
    packViews.delete(pack.id);
  }
  return pack;
}

export function getPack(packId: string): Pack {
  checkLibrary(root());
  const file = manifestPath(packId);
  const pack = readJson<unknown>(file, repairPack);
  if (pack === undefined) {
    if (holdsFiles(packId)) throw damagedFile(file, "it is missing", repairPack);
    throw new CatkitError("not_found", `There is no pack ${packId}.`);
  }
  checkPackFile(pack, file);
  ensureChatThreads(pack);
  return pack;
}

/** False too for a pack being created: its folder is there a moment before its `pack.json`. */
function holdsFiles(packId: string): boolean {
  try {
    return fs.readdirSync(packDir(packId)).some((name) => !name.startsWith("pack.json."));
  } catch {
    return false;
  }
}

/** The inode catches replacements and ctime catches in-place edits that restore mtime. */
function fileStamp(file: string): string {
  const { dev, ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
  return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
}

const manifestStamp = (packId: string) => fileStamp(manifestPath(packId));

// What the window asks for most, kept until the manifest changes. Reading and parsing a
// large pack takes tens of ms on the thread that also carries window input.
// The pack object is shared with whoever asks, so nobody may change it: edits start from getPack.
type PackView = { stamp: string; pack: Pack; text?: string | undefined };
const packViews = new Map<string, PackView>();
const packViewsKept = 4;

function keepPackView(packId: string, pack: Pack, stamp = manifestStamp(packId), text?: string) {
  packViews.delete(packId);
  packViews.set(packId, { stamp, pack, text });
  if (packViews.size > packViewsKept) packViews.delete(packViews.keys().next().value!);
}

function packView(packId: string): PackView {
  const stamp = manifestStamp(packId);
  const view = packViews.get(packId);
  if (view?.stamp === stamp) {
    packViews.delete(packId);
    packViews.set(packId, view);
    return view;
  }
  keepPackView(packId, getPack(packId), stamp);
  return packViews.get(packId)!;
}

/**
 * The pack as JSON text, for the window. A string crosses IPC and the context bridge in
 * one copy, where an object is rebuilt twice, field by field.
 */
export function getPackText(packId: string): string {
  const view = packView(packId);
  return (view.text ??= JSON.stringify(view.pack));
}

const packSummaries = new Map<string, { stamp: string; summary: PackSummary }>();

function summaryOf(packId: string): PackSummary {
  const kept = packSummaries.get(packId);
  const stamp = fs.existsSync(manifestPath(packId)) ? manifestStamp(packId) : undefined;
  if (kept && kept.stamp === stamp) return kept.summary;
  const summary = packSummary(getPack(packId));
  if (stamp) packSummaries.set(packId, { stamp, summary });
  return summary;
}

/** Every pack in the library, and every pack folder that can't be read as one. */
export function scanPacks(): { packs: PackSummary[]; unreadable: UnreadablePack[] } {
  openLibrary(root());
  fs.mkdirSync(packsPath(), { recursive: true });
  const packs: PackSummary[] = [];
  const unreadable: UnreadablePack[] = [];
  for (const entry of fs.readdirSync(packsPath(), { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
    try {
      packs.push(summaryOf(entry.name));
    } catch (cause) {
      const error = errorInfo(cause);
      if (error.code !== "not_found")
        unreadable.push({ id: entry.name, folder: packDir(entry.name), error });
    }
  }
  return { packs: packs.sort(comparePackSummaries), unreadable };
}

export const listPacks = (): PackSummary[] => scanPacks().packs;

export function createPack(name: string, sample = false): Pack {
  const timestamp = now();
  const packId = id();
  return mutatePack(packId, () =>
    writePack({
      schemaVersion: 1,
      id: packId,
      name: name.trim() || "Untitled pack",
      sample,
      createdAt: timestamp,
      updatedAt: timestamp,
      styleNotes: "",
      references: [],
      models: [],
      scenes: [
        {
          id: id(),
          name: "Playground",
          objects: [],
          background: "cream",
          ground: "plain",
          lighting: "studio",
          camera: [5.5, 4.5, 7],
        },
      ],
      captures: [],
    }),
  );
}

export function updatePack(packId: string, patch: PackPatch): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    if (patch.triangleBudget !== undefined) {
      const budget = parseTriangleBudget(patch.triangleBudget);
      if (budget === null) delete pack.triangleBudget;
      else pack.triangleBudget = budget;
    }
    if (patch.name !== undefined) pack.name = patch.name.trim() || pack.name;
    if (patch.noTextures === true) pack.noTextures = true;
    if (patch.noTextures === false) delete pack.noTextures;
    if (patch.styleNotes !== undefined) pack.styleNotes = patch.styleNotes;
    if (patch.license !== undefined) {
      if (patch.license.length > 100_000) throw new Error("The license text is too long.");
      if (patch.license.trim()) pack.license = patch.license;
      else delete pack.license;
    }
    if (patch.world === null) delete pack.world;
    else if (patch.world !== undefined) pack.world = worldSchema.parse(patch.world);
    if (patch.releaseFbx === true) delete pack.releaseFbx;
    if (patch.releaseFbx === false) pack.releaseFbx = false;
    if (patch.keepPartNames === true) pack.keepPartNames = true;
    if (patch.keepPartNames === false) delete pack.keepPartNames;
    if (patch.releaseNotes !== undefined) {
      if (patch.releaseNotes.length > 20_000) throw new Error("The release notes are too long.");
      if (patch.releaseNotes.trim()) pack.releaseNotes = patch.releaseNotes;
      else delete pack.releaseNotes;
    }
    if (patch.showcaseSceneId !== undefined) {
      if (!pack.scenes.some((scene) => scene.id === patch.showcaseSceneId))
        throw new Error("Scene not found.");
      pack.showcaseSceneId = patch.showcaseSceneId;
    }
    return writePack(pack);
  });
}

/** Favoriting is a view preference, so it does not count as editing the pack. */
export function setPackFavorite(packId: string, favorite: boolean): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    if (favorite) pack.favorite = true;
    else delete pack.favorite;
    return writePack(pack, false);
  });
}

/** Choosing a cover is a view preference too; null goes back to the latest capture. */
export function setPackCover(packId: string, capture: string | null): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    if (capture === null) delete pack.coverCapture;
    else if (!pack.captures.includes(capture)) throw new Error("Capture not found.");
    else pack.coverCapture = capture;
    return writePack(pack, false);
  });
}

/** Whether a revision can name this conversation: one of the pack's own. */
function knownThread(pack: Pack, threadId: string | null | undefined): boolean {
  return !!threadId && !!pack.threads?.some((item) => item.id === threadId);
}

/** The conversation that saved a revision, and the turn it ran in when that is known. */
function revisionAuthor(
  pack: Pack,
  threadId: string | null | undefined,
): Pick<ModelRevision, "threadId" | "turnId"> {
  if (!knownThread(pack, threadId)) return {};
  const origin = turnOrigin();
  return {
    threadId: threadId!,
    ...(origin?.packId === pack.id && origin.threadId === threadId && { turnId: origin.turnId }),
  };
}

function findThread(pack: Pack, threadId: string): ChatThread {
  const thread = ensureChatThreads(pack).find((item) => item.id === safeId(threadId));
  if (!thread) throw new Error("Chat thread not found.");
  return thread;
}

/**
 * Start a conversation. With `reuseEmpty`, which the renderer sets only while the open
 * conversation is idle, an open one that was never used is kept instead.
 */
export function createThread(
  packId: string,
  scope: ChatScope,
  title = "",
  reuseEmpty = false,
): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const item =
      scope.kind === "model"
        ? pack.models.find((model) => model.id === safeId(scope.itemId))
        : scope.kind === "scene"
          ? pack.scenes.find((scene) => scene.id === safeId(scope.itemId))
          : pack;
    if (!item) throw new Error("Chat scope item not found.");
    const timestamp = now();
    const chosen = title.trim().slice(0, 120);
    const startingTitle = scope.kind === "pack" ? defaultThreadTitle : item.name;
    // New again, with the open conversation still empty and idle, stays on it.
    const open = ensureChatThreads(pack).find((thread) => thread.id === pack.activeThreadId);
    if (reuseEmpty && !chosen && open && isUnusedThread(open, scope, startingTitle)) return pack;
    const thread: ChatThread = {
      id: id(),
      title: chosen || startingTitle,
      ...(chosen && { titleSource: "user" as const }),
      scope,
      createdAt: timestamp,
      updatedAt: timestamp,
      sessionId: null,
      chat: [],
    };
    ensureChatThreads(pack).push(thread);
    pack.activeThreadId = thread.id;
    return writePack(pack);
  });
}

export function updateThread(
  packId: string,
  threadId: string,
  patch: { title?: string; archived?: boolean },
): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const thread = findThread(pack, threadId);
    if (patch.title !== undefined) {
      const title = patch.title.trim().slice(0, 120);
      if (!title) throw new Error("Thread title cannot be empty.");
      thread.title = title;
      thread.titleSource = "user";
    }
    if (patch.archived === true && !thread.archivedAt) {
      const replacement = pack.threads!.find((item) => item.id !== thread.id && !item.archivedAt);
      if (!replacement) throw new Error("Keep at least one active thread.");
      thread.archivedAt = now();
      if (pack.activeThreadId === thread.id) pack.activeThreadId = replacement.id;
    } else if (patch.archived === false) delete thread.archivedAt;
    thread.updatedAt = now();
    return writePack(pack);
  });
}

/**
 * Save a generated title. Unless the user asked for it (`regenerate`), it only replaces
 * the default title, checked inside the lock so a rename made meanwhile wins. Returns
 * whether it was saved.
 */
export function saveGeneratedThreadTitle(
  packId: string,
  threadId: string,
  title: string,
  regenerate = false,
): boolean {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const thread = findThread(pack, threadId);
    const text = title.trim().slice(0, 120);
    if (!text || (!regenerate && !autoTitleAllowed(thread))) return false;
    thread.title = text;
    thread.titleSource = "auto";
    writePack(pack, false);
    return true;
  });
}

export function setActiveThread(packId: string, threadId: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const thread = findThread(pack, threadId);
    if (thread.archivedAt) throw new Error("Restore this thread before opening it.");
    pack.activeThreadId = thread.id;
    return writePack(pack);
  });
}

// The per-step records below return the one thread they changed, or nothing: the window
// has the rest of the pack, and a large one costs tens of ms to send across.

export function setThreadSession(packId: string, threadId: string, sessionId: string | null): void {
  mutatePack(packId, () => {
    const pack = getPack(packId);
    const thread = findThread(pack, threadId);
    thread.sessionId = sessionId;
    thread.updatedAt = now();
    writePack(pack);
  });
}

// A replayed message carries its stream event's ID and time, so it matches what was
// saved field for field; a message sent again has an ID of its own.
const sameChatEntry = (saved: ChatEntry | undefined, entry: ChatEntry) =>
  !!saved &&
  saved.id === entry.id &&
  saved.role === entry.role &&
  saved.text === entry.text &&
  saved.createdAt === entry.createdAt &&
  saved.turnId === entry.turnId;

export function appendThreadChat(packId: string, threadId: string, entry: ChatEntry): void {
  // Opening a conversation replays its messages, which are saved already: answering
  // them takes neither the lock nor a read.
  const saved = savedThread(packId, threadId)?.chat.find((item) => item.id === entry.id);
  if (sameChatEntry(saved, entry)) return;
  mutatePack(packId, () => {
    const pack = getPack(packId);
    const thread = findThread(pack, threadId);
    const existing = thread.chat.findIndex((item) => item.id === entry.id);
    if (sameChatEntry(thread.chat[existing], entry)) return;
    if (existing >= 0) thread.chat[existing] = entry;
    else thread.chat.push(entry);
    thread.updatedAt = now();
    writePack(pack);
  });
}

/**
 * The thread as last saved, for telling a replayed record from a new one without the
 * lock or a read: the view is kept until the manifest changes. Null when the manifest
 * or thread can't be read, which the locked path then reports.
 */
function savedThread(packId: string, threadId: string): ChatThread | null {
  try {
    return packView(packId).pack.threads?.find((thread) => thread.id === threadId) ?? null;
  } catch {
    return null;
  }
}

/**
 * The highest step a turn has recorded, which survives the steps themselves being capped.
 * A capped turn saved before lastStepIndex existed is taken as fully recorded: its replay
 * would otherwise count every step past the cap once more.
 */
function recordedStep(turn: ThreadTurnUsage): number {
  if (turn.partial && turn.lastStepIndex === undefined) return Infinity;
  return Math.max(turn.lastStepIndex ?? -1, ...turn.steps.map((step) => step.stepIndex));
}

const recordedStreamsKept = 8;

function checkStreamMark(mark: StreamMark | undefined): void {
  if (mark === undefined) return;
  if (
    !mark ||
    typeof mark.sessionId !== "string" ||
    !/^wrun_[A-Za-z0-9_]{1,80}$/.test(mark.sessionId) ||
    !Number.isSafeInteger(mark.index) ||
    mark.index < 0
  )
    throw new Error("Invalid stream position.");
}

/** The event at this place in its session's stream was already recorded, or a later one was. */
function streamRecorded(thread: ChatThread, mark: StreamMark | undefined): boolean {
  if (!mark) return false;
  const stream = thread.recordedStreams?.find((item) => item.sessionId === mark.sessionId);
  return !!stream && mark.index <= stream.through;
}

function markStreamRecorded(thread: ChatThread, mark: StreamMark | undefined): void {
  if (!mark) return;
  const streams = (thread.recordedStreams ??= []);
  const at = streams.findIndex((item) => item.sessionId === mark.sessionId);
  const through = Math.max(mark.index, at >= 0 ? streams[at]!.through : -1);
  if (at >= 0) streams.splice(at, 1);
  streams.push({ sessionId: mark.sessionId, through });
  if (streams.length > recordedStreamsKept) streams.shift();
}

function findTurn(thread: ChatThread, sessionId: string | null | undefined, turnId: string) {
  return thread.usageByTurn?.find((item) => item.sessionId === sessionId && item.turnId === turnId);
}

export function recordThreadUsage(
  packId: string,
  threadId: string,
  usage: StepUsage,
  sessionId?: string | null,
  mark?: StreamMark,
): ChatThread {
  checkStreamMark(mark);
  const checked = stepUsageFromEvent({
    turnId: usage?.turnId,
    stepIndex: usage?.stepIndex,
    usage,
  });
  if (!checked) throw new Error("Invalid assistant usage event.");
  const timing = stepTimingFrom(usage.timing);
  if (timing) checked.timing = timing;
  if (typeof usage.modelId === "string" && /^[\w.:/@-]{1,120}$/.test(usage.modelId))
    checked.modelId = usage.modelId;
  if (sessionId !== undefined && sessionId !== null && !/^wrun_[A-Za-z0-9_]{1,80}$/.test(sessionId))
    throw new Error("Invalid assistant session ID.");
  // Opening a conversation replays every step it ran. Those are already recorded, and
  // answering them takes neither the lock nor a read.
  const recorded = (thread: ChatThread | null | undefined) => {
    if (!thread) return false;
    if (streamRecorded(thread, mark)) return true;
    const turn = findTurn(
      thread,
      sessionId === undefined ? thread.sessionId : sessionId,
      checked.turnId,
    );
    return !!turn && checked.stepIndex <= recordedStep(turn);
  };
  const saved = savedThread(packId, threadId);
  if (saved && recorded(saved)) return saved;
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const thread = findThread(pack, threadId);
    if (recorded(thread)) return thread;
    const recordedSessionId = sessionId === undefined ? thread.sessionId : sessionId;
    const turns = (thread.usageByTurn ??= []);
    let turn = findTurn(thread, recordedSessionId, checked.turnId);
    if (!turn) {
      turn = { sessionId: recordedSessionId, turnId: checked.turnId, steps: [] };
      if (typeof usage.catkitTurnId === "string" && /^[a-f0-9-]{36}$/.test(usage.catkitTurnId))
        turn.catkitTurnId = usage.catkitTurnId;
      turns.push(turn);
      if (turns.length > 30) turns.shift();
    }
    // Steps stop being kept at 128, but the highest one is, so a replay is still skipped.
    turn.lastStepIndex = checked.stepIndex;
    if (turn.steps.length >= 128) turn.partial = true;
    else turn.steps.push(checked);
    addStepSpend(threadSpend(thread), checked);
    markStreamRecorded(thread, mark);
    thread.updatedAt = now();
    writePack(pack);
    return thread;
  });
}

function threadSpend(thread: ChatThread): ThreadSpend {
  return (thread.spend ??= { models: {}, images: { count: 0, usd: 0, callIds: [] } });
}

function addStepSpend(spend: ThreadSpend, step: StepUsage): void {
  addModelSpend(
    (spend.models[step.modelId ?? "unknown"] ??= {
      steps: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
    }),
    step,
  );
}

function addModelSpend(model: ModelSpend, step: StepUsage): void {
  model.steps += 1;
  model.inputTokens += step.inputTokens ?? 0;
  model.outputTokens += step.outputTokens ?? 0;
  model.cacheReadTokens += step.cacheReadTokens ?? 0;
  const cost = step.costUsd ?? stepCostUsd(step.modelId, step);
  if (cost !== undefined) model.usd = (model.usd ?? 0) + cost;
  const api = apiCostUsd(step.modelId, step) ?? cost;
  if (api !== undefined) model.apiUsd = (model.apiUsd ?? 0) + api;
}

/** Record a review or research call made outside Eve's loop, once per tool call. */
export function recordThreadCallUsage(
  packId: string,
  threadId: string,
  callId: string,
  usage: CallUsage,
  mark?: StreamMark,
): ChatThread {
  checkStreamMark(mark);
  if (typeof callId !== "string" || !/^[\w-]{1,120}$/.test(callId))
    throw new Error("Invalid tool call ID.");
  checkCallUsage(usage);
  const saved = savedThread(packId, threadId);
  if (saved && (streamRecorded(saved, mark) || saved.spend?.callIds?.includes(callId)))
    return saved;
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const thread = findThread(pack, threadId);
    if (streamRecorded(thread, mark)) return thread;
    const spend = threadSpend(thread);
    const calls = (spend.callIds ??= []);
    if (calls.includes(callId)) return thread;
    calls.push(callId);
    if (calls.length > 400) calls.shift();
    addStepSpend(spend, { turnId: "call", stepIndex: 0, ...usage });
    markStreamRecorded(thread, mark);
    thread.updatedAt = now();
    writePack(pack);
    return thread;
  });
}

function checkCallUsage(usage: CallUsage): void {
  const counts = [
    usage?.inputTokens,
    usage?.outputTokens,
    usage?.cacheReadTokens,
    usage?.cacheWriteTokens,
  ];
  if (
    typeof usage?.modelId !== "string" ||
    !/^[\w.:/@-]{1,120}$/.test(usage.modelId) ||
    counts.some((value) => !Number.isInteger(value) || value < 0)
  )
    throw new Error("Invalid call usage.");
}

/** The thread's log of background calls, one JSON line each, which run reports read. */
export function backgroundCallLog(packId: string, threadId: string): string {
  return path.join(packDir(packId), "chat-memory", safeId(threadId), "background-calls.jsonl");
}

/**
 * Record a chat memory summary or composer prediction. Each call is new, so unlike
 * tool calls it needs no replay check and stays out of `callIds`.
 */
export function recordThreadBackgroundCall(
  packId: string,
  threadId: string,
  call: BackgroundCall,
): Pack {
  return mutatePack(packId, () => {
    checkCallUsage(call);
    if (
      !backgroundCallSources.includes(call.source) ||
      !Number.isFinite(Date.parse(call.startedAt)) ||
      !Number.isFinite(call.ms) ||
      call.ms < 0
    )
      throw new Error("Invalid background call.");
    const pack = getPack(packId);
    const thread = findThread(pack, threadId);
    const log = backgroundCallLog(packId, threadId);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const { source, startedAt, ms, ...usage } = call;
    fs.appendFileSync(
      log,
      `${JSON.stringify({ source, startedAt, ms: Math.round(ms), ...usage })}\n`,
    );
    const spend = threadSpend(thread);
    const step = { turnId: "call", stepIndex: 0, ...usage };
    addStepSpend(spend, step);
    const background = (spend.background ??= {});
    addModelSpend(
      (background[source] ??= { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }),
      step,
    );
    thread.updatedAt = now();
    return writePack(pack);
  });
}

/**
 * Record a paid generation's reported cost once per tool call: a concept image, or a
 * Tripo 3D task (whose cost is also kept in credits).
 */
export function recordThreadImageCost(
  packId: string,
  threadId: string,
  callId: string,
  costUsd: number,
  kind: "image" | "model3d" = "image",
  credits?: number,
  mark?: StreamMark,
): ChatThread {
  checkStreamMark(mark);
  if (typeof callId !== "string" || !/^[\w-]{1,120}$/.test(callId))
    throw new Error("Invalid tool call ID.");
  if (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd < 0 || costUsd > 100)
    throw new Error("Invalid generation cost.");
  if (
    credits !== undefined &&
    (typeof credits !== "number" || !Number.isFinite(credits) || credits < 0 || credits > 10_000)
  )
    throw new Error("Invalid generation cost.");
  const saved = savedThread(packId, threadId);
  if (
    saved &&
    (streamRecorded(saved, mark) ||
      (kind === "model3d" ? saved.spend?.models3d : saved.spend?.images)?.callIds.includes(callId))
  )
    return saved;
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const thread = findThread(pack, threadId);
    if (streamRecorded(thread, mark)) return thread;
    const spend = threadSpend(thread);
    const bucket: { count: number; usd: number; credits?: number; callIds: string[] } =
      kind === "model3d"
        ? (spend.models3d ??= { count: 0, usd: 0, credits: 0, callIds: [] })
        : spend.images;
    if (bucket.callIds.includes(callId)) return thread;
    bucket.callIds.push(callId);
    if (bucket.callIds.length > 200) bucket.callIds.shift();
    bucket.count += 1;
    bucket.usd += costUsd;
    if (kind === "model3d")
      bucket.credits = (bucket.credits ?? 0) + (credits ?? Math.round(costUsd * 100));
    markStreamRecorded(thread, mark);
    thread.updatedAt = now();
    writePack(pack);
    return thread;
  });
}

// A conversation's turns: what each changed, so the chat can show it and take it back.
// Records live in the thread's chat memory folder, so they travel with backups. A
// running turn's record is `<turn>.open.json`, so finding it needs no parsing; once
// closed it is `<turn>.json`.

const turnsDirectory = (packId: string, threadId: string) =>
  path.join(packDir(packId), "chat-memory", safeId(threadId), "turns");
const turnFile = (packId: string, threadId: string, turnId: string, open: boolean) =>
  path.join(turnsDirectory(packId, threadId), `${safeId(turnId)}${open ? ".open" : ""}.json`);

function readRecord(file: string): TurnRecord | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as TurnRecord;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
}

/** A turn's record, closed or open. */
function readTurn(packId: string, threadId: string, turnId: string): TurnRecord | null {
  return (
    readRecord(turnFile(packId, threadId, turnId, false)) ??
    readRecord(turnFile(packId, threadId, turnId, true))
  );
}

function turnExists(packId: string, threadId: string, turnId: string): boolean {
  return (
    fs.existsSync(turnFile(packId, threadId, turnId, true)) ||
    fs.existsSync(turnFile(packId, threadId, turnId, false))
  );
}

/** Saves a record under its open or closed name and removes the other. */
function writeTurn(packId: string, threadId: string, record: TurnRecord): void {
  assertFileLockHeld(packLockPath(packId));
  const open = !record.after;
  const target = turnFile(packId, threadId, record.id, open);
  writeWhole(target, JSON.stringify(record));
  fs.rmSync(turnFile(packId, threadId, record.id, !open), { force: true });
}

/** The conversation's record files, without reading them. */
function turnFiles(packId: string, threadId: string): { id: string; open: boolean }[] {
  let files: string[];
  try {
    files = fs.readdirSync(turnsDirectory(packId, threadId));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }
  return files.flatMap((file) => {
    const match = /^([a-f0-9-]{36})(\.open)?\.json$/.exec(file);
    return match ? [{ id: match[1]!, open: Boolean(match[2]) }] : [];
  });
}

/** The conversation's open records, which are small: only the items their tools wrote. */
function openTurns(packId: string, threadId: string): TurnRecord[] {
  return turnFiles(packId, threadId)
    .filter((file) => file.open)
    .flatMap((file) => readRecord(turnFile(packId, threadId, file.id, true)) ?? []);
}

function recordTouch(
  packId: string,
  origin: TurnOrigin,
  keys: string[],
  prior: Pack,
  written?: Pack,
): void {
  const record = readTurn(packId, origin.threadId, origin.turnId);
  const next = record && touchTurn(record, keys, prior, written);
  if (next) writeTurn(packId, origin.threadId, next);
}

/**
 * Marks items the running turn is about to write outside this process, such as
 * grounding, which the window saves: each is kept as it is now. Does nothing outside
 * a turn.
 */
export function recordTurnTouch(packId: string, keys: string[]): void {
  const origin = turnOrigin();
  if (origin?.packId !== packId) return;
  withPackLock(packId, () => {
    if (turnExists(packId, origin.threadId, origin.turnId))
      recordTouch(packId, origin, keys, getPack(packId));
  });
}

/**
 * After a write made outside this process that `recordTurnTouch` marked: keeps each
 * item as the pack has it now, as the turn's latest write, so an edit made after it,
 * by the user or another conversation, is changed since rather than part of the turn.
 */
export function recordTurnSaved(packId: string, keys: string[]): void {
  const origin = turnOrigin();
  if (origin?.packId !== packId) return;
  withPackLock(packId, () => {
    if (!turnExists(packId, origin.threadId, origin.turnId)) return;
    const pack = getPack(packId);
    recordTouch(packId, origin, keys, pack, pack);
  });
}

/** How long a record a held steer reopened stays open for its own agent turn to close. */
const reopenedGrace = 10 * 60 * 1000;

/** When a closed record's turn started, from the start of its file; records are written id first. */
function recordStart(target: string): string {
  const head = Buffer.alloc(256);
  const fd = fs.openSync(target, "r");
  try {
    const found = /"startedAt":"([^"]+)"/.exec(
      head.toString("utf8", 0, fs.readSync(fd, head, 0, head.length, 0)),
    );
    if (found) return found[1]!;
  } finally {
    fs.closeSync(fd);
  }
  return readRecord(target)?.startedAt ?? "";
}

/**
 * Start a turn's record. A turn still open is one that never ended (CatKit closed
 * mid-turn): it closes as interrupted with the pack as it is now. One a held steer
 * reopened and wrote to lately is left open: its agent turn may still be running
 * ahead of this one in Eve, and closes it when it ends. Only the latest records are
 * kept.
 */
export function startTurn(
  packId: string,
  threadId: string,
  turnId: string,
  automatic = false,
): void {
  mutatePack(packId, () => {
    const pack = getPack(packId);
    findThread(pack, threadId);
    const at = now();
    for (const record of openTurns(packId, threadId)) {
      const touched = fs.statSync(turnFile(packId, threadId, record.id, true)).mtimeMs;
      if (record.reopened && Date.now() - touched < reopenedGrace) continue;
      writeTurn(packId, threadId, closeTurn(record, pack, "interrupted", at));
    }
    writeTurn(packId, threadId, {
      id: safeId(turnId),
      startedAt: at,
      ...(automatic && { automatic }),
      before: {},
      touched: [],
    });
    // The latest records, within a size budget: a turn that rearranges a scene of
    // thousands of objects keeps two copies of it. Newest started first, so undoing an
    // old turn doesn't make it new. An undone turn that removed models is kept past the
    // budget, up to a hard cap, so its redo can still bring them back.
    const closed = turnFiles(packId, threadId)
      .filter((file) => !file.open)
      .map((file) => {
        const target = turnFile(packId, threadId, file.id, false);
        return { target, size: fs.statSync(target).size, at: recordStart(target) };
      })
      .sort((a, b) => b.at.localeCompare(a.at));
    // The new open record counts as one.
    const budget = { count: 1, bytes: 0 };
    const total = { count: 1, bytes: 0 };
    let full = false;
    for (const file of closed) {
      const within = (limit: typeof budget, count: number, bytes: number) =>
        limit.count < count && limit.bytes + file.size <= bytes;
      const inBudget: boolean = !full && within(budget, keptTurnRecords, keptTurnBytes);
      full = !inBudget;
      if (
        !inBudget &&
        !(
          within(total, keptTurnRecordsMax, keptTurnBytesMax) &&
          readRecord(file.target)?.undo?.removed?.length
        )
      ) {
        fs.rmSync(file.target, { force: true });
        continue;
      }
      for (const limit of inBudget ? [budget, total] : [total]) {
        limit.count += 1;
        limit.bytes += file.size;
      }
    }
  });
}

/** Close a turn with the pack as it is now; null when it was already closed or never recorded. */
export function endTurn(
  packId: string,
  threadId: string,
  turnId: string,
  outcome: TurnOutcome,
): TurnRecord | null {
  return mutatePack(packId, () => {
    const record = readRecord(turnFile(packId, threadId, turnId, true));
    if (!record || record.after) return null;
    const closed = closeTurn(record, getPack(packId), outcome, now());
    writeTurn(packId, threadId, closed);
    return closed;
  });
}

/** The conversation's turn still open, if one is: running, or cut off when CatKit closed. */
export function openTurn(
  packId: string,
  threadId: string,
): Pick<TurnRecord, "id" | "automatic" | "startedAt"> | null {
  const record = openTurns(packId, threadId)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .at(-1);
  return record
    ? { id: record.id, startedAt: record.startedAt, ...(record.automatic && { automatic: true }) }
    : null;
}

// Each card's summary, kept until its record file changes. Versions and thumbnails come
// from revisions, which are append-only, so the pack changing doesn't change them.
const turnSummaries = new Map<string, { stamp: string; summary: TurnSummary }>();

/** The conversation's closed turns, oldest first, as their Changes cards show them. */
export function listTurns(packId: string, threadId: string): TurnSummary[] {
  let pack: Pack | undefined;
  const summaries: TurnSummary[] = [];
  for (const file of turnFiles(packId, threadId)) {
    if (file.open) continue;
    const target = turnFile(packId, threadId, file.id, false);
    let stamp: string;
    try {
      stamp = fileStamp(target);
    } catch {
      continue;
    }
    let cached = turnSummaries.get(target);
    if (cached?.stamp !== stamp) {
      const record = readRecord(target);
      if (!record) continue;
      pack ??= getPack(packId);
      cached = { stamp, summary: turnSummary(record, pack) };
      turnSummaries.set(target, cached);
    }
    summaries.push(cached.summary);
  }
  return summaries.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export type TurnRestore = {
  applied: string[];
  skipped: TurnSkip[];
  /** What the agent reads on its next turn. */
  note: string;
};

/**
 * Undo a turn, or redo one that was undone, in one pack write. Refused while the
 * conversation works: its running turn could build on what this takes back. A record
 * a held steer reopened, which stays open for a while if its agent turn died, holds
 * back only itself and turns that started after it. When nothing could be put back,
 * the turn stays as it was and the skips say why.
 */
export function restoreTurnChanges(
  packId: string,
  threadId: string,
  turnId: string,
  direction: "undo" | "redo",
): TurnRestore {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    findThread(pack, threadId);
    const record = readRecord(turnFile(packId, threadId, turnId, false));
    const open = openTurns(packId, threadId);
    if (open.some((item) => !item.reopened || !record || item.startedAt <= record.startedAt))
      throw new Error("This conversation is working. Wait for its turn to end, or stop it first.");
    if (!record) throw new Error("That turn's record is no longer kept.");
    // A revision saved by one of this conversation's turns that is undone doesn't count.
    const undone = (id: string) => Boolean(readTurn(packId, threadId, id)?.undo);
    const result = restoreTurn(pack, record, direction, now(), undone);
    if (!result.applied.length) return { applied: [], skipped: result.skipped, note: "" };
    writePack(pack);
    writeTurn(packId, threadId, result.record);
    return {
      applied: result.applied,
      skipped: result.skipped,
      note: restoreNote(record, direction, result.applied, result.skipped, pack),
    };
  });
}

/** Saves a conversation's checkpoint, or the pack's own when no thread is given. */
export function saveWorkCheckpoint(
  packId: string,
  checkpoint: Omit<WorkCheckpoint, "updatedAt">,
  threadId?: string | null,
): WorkCheckpoint {
  return mutatePack(packId, () => {
    const validated = workCheckpointSchema.parse(checkpoint);
    const pack = getPack(packId);
    const saved = { ...validated, updatedAt: now() };
    if (threadId) findThread(pack, threadId).workCheckpoint = saved;
    else pack.workCheckpoint = saved;
    writePack(pack);
    return saved;
  });
}

/**
 * The checkpoint a conversation resumes from: its own, or until it saves one, the
 * pack's, saved before checkpoints were kept per conversation or by Claude Code.
 * `shared` says it is the pack's, which may be another conversation's work.
 */
export function workCheckpointFor(
  pack: Pack,
  threadId: string | null,
): { checkpoint: WorkCheckpoint; shared: boolean } | undefined {
  const own = threadId
    ? pack.threads?.find((item) => item.id === threadId)?.workCheckpoint
    : undefined;
  if (own) return { checkpoint: own, shared: false };
  if (!pack.workCheckpoint) return undefined;
  return { checkpoint: pack.workCheckpoint, shared: threadId !== null };
}

export function savePalette(packId: string, palette: ProjectPalette): Pack {
  return mutatePack(packId, () => {
    const saved = projectPaletteSchema.parse(palette);
    const pack = getPack(packId);
    const palettes = pack.palettes ?? [];
    const index = palettes.findIndex((item) => item.id === saved.id);
    if (index >= 0) palettes[index] = saved;
    else {
      if (palettes.length >= 16) throw new Error("A project can contain up to 16 palettes.");
      palettes.push(saved);
    }
    pack.palettes = palettes;
    return writePack(pack);
  });
}

export function deletePalette(packId: string, paletteId: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    pack.palettes = (pack.palettes ?? []).filter((item) => item.id !== paletteId);
    return writePack(pack);
  });
}

/** Add a note, or replace the note with `noteId`. */
export function savePackNote(
  packId: string,
  note: { title: string; text: string },
  noteId?: string | null,
): PackNote {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const notes = pack.notes ?? [];
    const index = noteId ? notes.findIndex((item) => item.id === noteId) : -1;
    if (noteId && index < 0) throw new Error("Note ID not found in this pack.");
    if (index < 0 && notes.length >= maxPackNotes)
      throw new Error(`A pack can keep up to ${maxPackNotes} notes. Update or remove one first.`);
    const saved = { ...packNoteInputSchema.parse(note), id: noteId ?? id(), updatedAt: now() };
    if (index >= 0) notes[index] = saved;
    else notes.push(saved);
    pack.notes = notes;
    writePack(pack);
    return saved;
  });
}

export function deletePackNote(packId: string, noteId: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    pack.notes = (pack.notes ?? []).filter((item) => item.id !== noteId);
    return writePack(pack);
  });
}

export function addModel(packId: string, name: string, brief = ""): PackModel {
  return addModels(packId, [{ name, brief }])[0]!;
}

export type PlannedModel = { name: string; brief?: string } & Pick<
  ModelPatch,
  "folder" | "tags" | "triangleBudget"
>;

/** Adds planned models in one write; none are added if any entry is invalid. */
export function addModels(packId: string, entries: readonly PlannedModel[]): PackModel[] {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const models = entries.map(({ name, brief = "", ...patch }) => {
      const model: PackModel = {
        id: id(),
        name: name.trim() || "Untitled model",
        brief,
        tags: [],
        status: "planned",
        references: [],
        revisions: [],
        selectedRevisionId: null,
      };
      applyModelPatch(model, patch);
      return model;
    });
    pack.models.push(...models);
    writePack(pack);
    return models;
  });
}

function applyModelPatch(model: PackModel, patch: ModelPatch): void {
  if (patch.name !== undefined) model.name = patch.name.trim() || model.name;
  if (patch.brief !== undefined) model.brief = patch.brief;
  if (patch.tags !== undefined)
    model.tags = [...new Set(patch.tags.map((tag) => tag.trim()).filter(Boolean))];
  if (patch.status !== undefined) model.status = patch.status;
  if (patch.triangleBudget !== undefined) {
    const budget = parseTriangleBudget(patch.triangleBudget);
    if (budget === null) delete model.triangleBudget;
    else model.triangleBudget = budget;
  }
  if (patch.folder !== undefined) model.folder = normalizeModelFolder(patch.folder);
  if (patch.role !== undefined) {
    if (patch.role !== "deliverable" && patch.role !== "scene-support")
      throw new Error("Invalid model role.");
    model.role = patch.role;
  }
  if (patch.collision === null) delete model.collision;
  else if (patch.collision !== undefined) {
    if (!Object.hasOwn(COLLISION_LABELS, patch.collision))
      throw new Error("Invalid collision shape.");
    model.collision = patch.collision;
  }
  if (patch.provenance !== undefined) {
    const clean: ModelProvenance = {};
    for (const field of ["author", "license", "sourceUrl"] as const) {
      const value = patch.provenance[field]?.trim();
      if (value) clean[field] = value.slice(0, field === "sourceUrl" ? 500 : 200);
    }
    if (Object.keys(clean).length) model.provenance = clean;
    else delete model.provenance;
  }
  if (patch.selectedRevisionId !== undefined) {
    if (
      patch.selectedRevisionId !== null &&
      !model.revisions.some((item) => item.id === patch.selectedRevisionId)
    )
      throw new Error("Revision not found.");
    // Ready describes one revision: another stays ready only if a review approved it.
    const verdict = model.reviews?.findLast(
      (item) => item.mode === "ready" && item.revisionId === patch.selectedRevisionId,
    )?.verdict;
    if (
      patch.status === undefined &&
      model.status === "ready" &&
      patch.selectedRevisionId !== model.selectedRevisionId &&
      verdict !== "ready"
    )
      model.status = "in-progress";
    model.selectedRevisionId = patch.selectedRevisionId;
  }
}

export function updateModel(packId: string, modelId: string, patch: ModelPatch): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const model = pack.models.find((item) => item.id === safeId(modelId));
    if (!model) throw new Error("Model not found.");
    applyModelPatch(model, patch);
    return writePack(pack);
  });
}

/** The edits one bulk change may make: catalogue fields, never status or revisions. */
export type BulkModelEdit = Pick<
  ModelPatch,
  "folder" | "role" | "triangleBudget" | "collision" | "provenance"
> & { modelIds: readonly string[]; addTags?: readonly string[]; removeTags?: readonly string[] };

/**
 * Applies each edit to its models, in order, in one write. Nothing changes if a model
 * is missing or an edit is invalid.
 */
export function editModels(packId: string, edits: readonly BulkModelEdit[]): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const byId = new Map(pack.models.map((model) => [model.id, model]));
    for (const { modelIds, addTags, removeTags, ...patch } of edits)
      for (const modelId of modelIds) {
        const model = byId.get(modelId);
        if (!model) throw new Error(`Model not found: ${modelId}.`);
        const removed = new Set(removeTags?.map((tag) => tag.trim().toLowerCase()));
        const tags = [...model.tags, ...(addTags ?? [])].filter(
          (tag) => !removed.has(tag.trim().toLowerCase()),
        );
        applyModelPatch(model, { ...patch, ...(addTags || removeTags ? { tags } : {}) });
      }
    return writePack(pack);
  });
}

function appendReview(pack: Pack, model: PackModel, record: ModelReviewRecord) {
  const origin = turnOrigin();
  const review = {
    ...record,
    ...(origin?.packId === pack.id && { turnId: origin.turnId }),
  };
  model.reviews = [...(model.reviews ?? []), review].slice(-keptReviews);
}

/** What overtook a review: a newer revision, or other inputs to judge it by. */
export type Superseded = "revision" | "inputs";

/**
 * Validate the whole batch against one locked snapshot before any sibling changes status.
 * Returns the models whose inputs changed, including defects saved for an earlier revision.
 */
export function commitReviews(
  packId: string,
  changes: Array<{
    modelId: string;
    revisionId: string;
    isCurrent: (pack: Pack, model: PackModel) => boolean;
    status?: PackModel["status"];
    record?: ModelReviewRecord;
    keepEarlierDefects?: boolean;
  }>,
  abortSignal?: AbortSignal,
): Map<string, Superseded | "recorded"> {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const superseded = new Map<string, Superseded | "recorded">();
    const accepted = changes.flatMap((change) => {
      const model = pack.models.find((item) => item.id === change.modelId);
      const overtaken =
        model?.selectedRevisionId !== change.revisionId
          ? "revision"
          : !change.isCurrent(pack, model)
            ? "inputs"
            : undefined;
      if (
        overtaken === "revision" &&
        change.keepEarlierDefects &&
        change.record?.verdict === "revise" &&
        model?.revisions.some(({ id }) => id === change.revisionId)
      ) {
        superseded.set(change.modelId, "recorded");
        return [{ model, change }];
      }
      if (!model || overtaken) {
        superseded.set(change.modelId, overtaken ?? "revision");
        return [];
      }
      return [{ model, change }];
    });
    abortSignal?.throwIfAborted();
    for (const { model, change } of accepted) {
      if (change.record) appendReview(pack, model, change.record);
      if (change.status && !superseded.has(model.id)) model.status = change.status;
    }
    if (accepted.length) writePack(pack);
    return superseded;
  });
}

/** Review data the agent keeps per model: declared acceptance criteria and recent reviews. */
export function updateModelReviews(
  packId: string,
  modelId: string,
  patch: { acceptance?: Acceptance; review?: ModelReviewRecord },
): PackModel {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const model = pack.models.find((item) => item.id === safeId(modelId));
    if (!model) throw new Error("Model not found.");
    if (patch.acceptance) {
      if (Object.keys(patch.acceptance).length) model.acceptance = patch.acceptance;
      else delete model.acceptance;
    }
    if (patch.review) appendReview(pack, model, patch.review);
    writePack(pack);
    return model;
  });
}

/** Removing a model also removes its instances from every scene. Files stay available to old chat links. */
export function deleteModel(packId: string, modelId: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const index = pack.models.findIndex((item) => item.id === safeId(modelId));
    if (index < 0) throw new Error("Model not found.");
    pack.models.splice(index, 1);
    // A group whose only members were this model's copies goes with them.
    pack.scenes = pack.scenes.map((scene) =>
      tidyGroups(
        carryPieces(scene, {
          ...scene,
          objects: scene.objects.filter((object) => object.modelId !== modelId),
        }),
      ),
    );
    return writePack(pack);
  });
}

function writeAsset(packId: string, relative: string, bytes: Buffer): void {
  assertFileLockHeld(packLockPath(packId));
  writeWhole(fileInPack(packId, relative), bytes);
}

/** Removes files a failed save wrote, and the folders it made for these and its other files. */
function removeWritten(packId: string, written: string[], others: string[] = []): void {
  for (const relative of written) fs.rmSync(fileInPack(packId, relative), { force: true });
  for (const relative of [...written, ...others])
    try {
      let folder = path.posix.dirname(relative);
      // rmdir leaves a folder that holds anything.
      for (; folder.includes("/"); folder = path.posix.dirname(folder))
        fs.rmdirSync(fileInPack(packId, folder));
    } catch {
      // Not empty, or already gone.
    }
}

/**
 * Save an item with its files: write them beside their places first, then take the lock only
 * to move them there and edit the manifest. Writing tens of MB with the lock held freezes
 * the window, and Eve with it, for as long as the disk takes. The files are unreferenced
 * until the manifest names them, so a crash leaves stray files and no half-saved item;
 * they are removed again if the manifest edit throws.
 */
function saveWithFiles<T>(
  packId: string,
  files: Array<[relative: string, bytes: Buffer]>,
  edit: () => T,
  change: typeof mutatePack = mutatePack,
): T {
  // A missing pack, or a newer CatKit's, is refused up front: nothing is written beside it.
  if (!fs.existsSync(manifestPath(packId))) throw new Error("Pack not found.");
  checkPackFormat(manifestPath(packId));
  const staged: Array<[relative: string, file: string]> = [];
  const written: string[] = [];
  // Once the manifest names the files they are in use, and an error after that point (the
  // lock's release, the cached view) must not delete them.
  let committed = false;
  try {
    for (const [relative, bytes] of files)
      staged.push([relative, stageFile(fileInPack(packId, relative), bytes)]);
    return change(packId, () => {
      for (const [relative, file] of staged) {
        const target = fileInPack(packId, relative);
        // One that was there is somebody's already, and stays whatever happens next.
        if (!fs.existsSync(target)) written.push(relative);
        placeFile(file, target);
      }
      const result = edit();
      committed = true;
      return result;
    });
  } catch (error) {
    for (const [, file] of staged) discard(file);
    if (!committed)
      removeWritten(
        packId,
        written,
        files.map(([relative]) => relative),
      );
    throw error;
  }
}

/** Saves a file that `pack.json` doesn't name, such as a picture CatKit can make again. */
const saveFile = (packId: string, relative: string, bytes: Buffer): void =>
  saveWithFiles(packId, [[relative, bytes]], () => {}, withPackLock);

export function addReference(
  packId: string,
  name: string,
  base64: string,
  mime: string,
  note = "",
): Pack {
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw new Error("Use a PNG, JPEG, or WebP image.");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > 15 * 1024 * 1024) throw new Error("Reference images must be under 15 MB.");
  const extension = mime === "image/jpeg" ? "jpg" : mime.slice(6);
  const refId = id();
  const relative = `references/${refId}.${extension}`;
  return saveWithFiles(packId, [[relative, bytes]], () => {
    const pack = getPack(packId);
    pack.references.push({
      id: refId,
      name: name.slice(0, 120),
      note,
      path: relative,
      createdAt: now(),
    });
    return writePack(pack);
  });
}

function storeDocument(
  packId: string,
  name: string,
  kind: PackDocument["kind"],
  source: Buffer,
  pages: string[],
  images: Buffer[] = [],
): Pack {
  const documentId = id();
  const relative = `documents/${documentId}/source.${kind === "pdf" ? "pdf" : "md"}`;
  const files: Array<[string, Buffer]> = [
    ...images.map((image, index): [string, Buffer] => [
      documentPagePath(documentId, index + 1),
      image,
    ]),
    [relative, source],
    [documentTextPath(documentId), Buffer.from(JSON.stringify(pages))],
  ];
  return saveWithFiles(packId, files, () => {
    const pack = getPack(packId);
    (pack.documents ??= []).push({
      id: documentId,
      name: name.slice(0, 120),
      note: "",
      kind,
      path: relative,
      pageCount: pages.length,
      createdAt: now(),
    });
    return writePack(pack);
  });
}

export function addMarkdownDocument(packId: string, name: string, text: string): Pack {
  const source = Buffer.from(text);
  if (source.length > maxMarkdownBytes)
    throw new Error(`Markdown documents must be under ${megabytes(maxMarkdownBytes)}.`);
  if (!text.trim()) throw new Error(`${name} is empty.`);
  return storeDocument(packId, name, "markdown", source, splitMarkdown(text));
}

/** A PDF with each page's text and image, read in the window, which has a renderer. */
export function addPdfDocument(
  packId: string,
  name: string,
  source: Uint8Array,
  pages: { text: string; image: Uint8Array }[],
): Pack {
  if (source.length > maxPdfBytes)
    throw new Error(`PDF documents must be under ${megabytes(maxPdfBytes)}.`);
  if (!pages.length || pages.length > maxPdfPages)
    throw new Error(`A PDF document needs 1 to ${maxPdfPages} pages.`);
  return storeDocument(
    packId,
    name,
    "pdf",
    Buffer.from(source),
    pages.map(({ text }) => text),
    pages.map(({ image }) => Buffer.from(image)),
  );
}

export function updateDocument(
  packId: string,
  documentId: string,
  patch: { name?: string; note?: string },
): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const document = pack.documents?.find((item) => item.id === safeId(documentId));
    if (!document) throw new Error("Document not found.");
    if (patch.name !== undefined) document.name = patch.name.trim() || document.name;
    if (patch.note !== undefined) document.note = patch.note;
    return writePack(pack);
  });
}

/** Removes a document with its files. */
export function removeDocument(packId: string, documentId: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const documents = pack.documents ?? [];
    const index = documents.findIndex((item) => item.id === safeId(documentId));
    if (index < 0) throw new Error("Document not found.");
    documents.splice(index, 1);
    const written = writePack(pack);
    fs.rmSync(fileInPack(packId, `documents/${safeId(documentId)}`), {
      recursive: true,
      force: true,
    });
    return written;
  });
}

/** A document's text, one string per page. */
export function readDocumentPages(packId: string, documentId: string): string[] {
  const relative = documentTextPath(safeId(documentId));
  return JSON.parse(readAssetBytes(packId, relative).toString("utf8")) as string[];
}

const megabytes = (bytes: number) => `${Math.ceil(bytes / (1024 * 1024))} MB`;

/**
 * The Poly Haven record beside a downloaded HDRI: `polyhaven_download` writes
 * asset.json next to `hdris/<id>/<res>/<id>_<res>.hdr` in its cache. Only a record
 * for this very file counts.
 */
function polyHavenHdriRecord(source: string): PolyHavenUse | undefined {
  let record: Partial<PolyHavenUse> & { path?: unknown };
  try {
    record = JSON.parse(fs.readFileSync(path.join(path.dirname(source), "asset.json"), "utf8"));
  } catch {
    return undefined;
  }
  // It is a file on disk, so check every field the pack, the README and the manifest use.
  if (
    record?.type !== "hdris" ||
    typeof record.id !== "string" ||
    typeof record.name !== "string" ||
    typeof record.resolution !== "string" ||
    !Array.isArray(record.authors) ||
    !record.authors.every((author) => typeof author === "string") ||
    typeof record.url !== "string" ||
    !/^https:\/\/polyhaven\.com\/[\w\-./?=&%]*$/.test(record.url) ||
    typeof record.path !== "string" ||
    path.basename(record.path) !== path.basename(source)
  )
    return undefined;
  return cleanPolyHavenUse(record as PolyHavenUse);
}

/**
 * Copies an HDRI (.hdr or .exr) into the pack's environments folder, from a file
 * The user picked or one downloaded into a cache, and lists it with its sun and a
 * preview. Importing the same file again returns the entry already there, adding
 * provenance it lacked.
 */
export function importHdri(
  packId: string,
  source: string,
  options: { name?: string; provenance?: ModelProvenance } = {},
): { pack: Pack; hdri: PackHdri } {
  const polyhaven = polyHavenHdriRecord(source);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(source);
  } catch {
    throw new Error(`No HDRI file at ${source}.`);
  }
  if (!stat.isFile()) throw new Error(`${source} is not a file.`);
  if (stat.size > maxHdriBytes)
    throw new Error(
      `HDRIs must be ${megabytes(maxHdriBytes)} or smaller; this one is ${megabytes(stat.size)}. Use its 2K or 4K version.`,
    );
  const bytes = fs.readFileSync(source);
  const kind = hdriKind(bytes);
  if (!kind) throw new Error("Use a Radiance .hdr or OpenEXR .exr file.");
  const hash = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 8);
  const name = (options.name ?? polyhaven?.name ?? path.basename(source).replace(/\.[^.]+$/, ""))
    .trim()
    .slice(0, 120);
  // A Poly Haven download carries its own provenance; what the caller gives wins.
  const provenance: ModelProvenance | undefined =
    options.provenance && Object.keys(options.provenance).length > 0
      ? options.provenance
      : polyhaven
        ? {
            ...(polyhaven.authors.length ? { author: polyhaven.authors.join(", ") } : {}),
            license: polyhaven.license,
            sourceUrl: polyhaven.url,
          }
        : undefined;
  const existing = (pack: Pack) =>
    pack.hdris?.find((item) => item.path.endsWith(`-${hash}.${kind}`));
  const known = existing(getPack(packId));
  const base = `${hdriFolder}/${releaseSlug(name || "hdri")}-${hash}`;
  const place = known ?? { path: `${base}.${kind}`, previewPath: `${base}.png` };
  // Its name says what the file holds; one that holds something else is written again.
  const whole =
    known &&
    holds(fileInPack(packId, known.path), bytes) &&
    fs.existsSync(fileInPack(packId, known.previewPath));
  // Decoding a 4K map takes a moment; do it before taking the pack's lock.
  const prepare = () => {
    const decoded = decodeHdri(bytes);
    return { map: prepareHdri(decoded), width: decoded.width, height: decoded.height };
  };
  const prepared = whole ? undefined : prepare();
  // The map's files, up to 64 MB, are written before the lock is taken.
  const files: Array<[string, Buffer]> = prepared
    ? [
        [place.path, bytes],
        [place.previewPath, Buffer.from(hdriPreviewPng(prepared.map))],
      ]
    : [];
  return saveWithFiles(packId, files, () => {
    const pack = getPack(packId);
    const found = existing(pack);
    if (found) {
      // Another import of the same map saved first; the copies written for this one go.
      for (const [file] of files)
        if (file !== found.path && file !== found.previewPath)
          fs.rmSync(fileInPack(packId, file), { force: true });
      if ((provenance && !found.provenance) || (polyhaven && !found.polyhaven)) {
        if (provenance && !found.provenance) found.provenance = provenance;
        if (polyhaven && !found.polyhaven) found.polyhaven = polyhaven;
        return { pack: writePack(pack), hdri: found };
      }
      return { pack, hdri: found };
    }
    const { map, width, height } = prepared ?? prepare();
    const hdri: PackHdri = {
      path: place.path,
      previewPath: place.previewPath,
      name: name || "HDRI",
      bytes: bytes.length,
      width,
      height,
      scale: map.scale,
      ...(map.sun ? { sun: map.sun } : {}),
      ...(provenance ? { provenance } : {}),
      ...(polyhaven ? { polyhaven } : {}),
      createdAt: now(),
    };
    if (!prepared) {
      // The map known when this started was removed since.
      writeAsset(packId, hdri.path, bytes);
      writeAsset(packId, hdri.previewPath, Buffer.from(hdriPreviewPng(map)));
    }
    pack.hdris = [...(pack.hdris ?? []), hdri];
    return { pack: writePack(pack), hdri };
  });
}

/** Removes an HDRI no scene is lit by, with its files. */
export function removeHdri(packId: string, hdriPath: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const hdri = pack.hdris?.find((item) => item.path === hdriPath);
    if (!hdri) throw new Error(`The pack has no HDRI ${hdriPath}.`);
    const user = pack.scenes.find((scene) => scene.environment?.hdri?.path === hdriPath);
    if (user) throw new Error(`${user.name} is lit by this HDRI. Choose another there first.`);
    pack.hdris = pack.hdris!.filter((item) => item !== hdri);
    if (!pack.hdris.length) delete pack.hdris;
    const written = writePack(pack);
    for (const file of [hdri.path, hdri.previewPath])
      fs.rmSync(fileInPack(packId, file), { force: true });
    return written;
  });
}

export function addModelReference(
  packId: string,
  modelId: string,
  name: string,
  base64: string,
  mime: string,
  note = "",
): Pack {
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw new Error("Use a PNG, JPEG, or WebP image.");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > 15 * 1024 * 1024) throw new Error("Reference images must be under 15 MB.");
  const extension = mime === "image/jpeg" ? "jpg" : mime.slice(6);
  const refId = id();
  const relative = `models/${safeId(modelId)}/references/${refId}.${extension}`;
  return saveWithFiles(packId, [[relative, bytes]], () => {
    const pack = getPack(packId);
    const model = pack.models.find((item) => item.id === safeId(modelId));
    if (!model) throw new Error("Model not found.");
    model.references.push({
      id: refId,
      name: name.slice(0, 120),
      note,
      path: relative,
      createdAt: now(),
    });
    return writePack(pack);
  });
}

export function updateReference(
  packId: string,
  referenceId: string,
  patch: { name?: string; note?: string },
): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const reference = pack.references.find((item) => item.id === safeId(referenceId));
    if (!reference) throw new Error("Reference not found.");
    if (patch.name !== undefined) reference.name = patch.name.trim() || reference.name;
    if (patch.note !== undefined) reference.note = patch.note;
    return writePack(pack);
  });
}

export function updateModelReference(
  packId: string,
  modelId: string,
  referenceId: string,
  patch: { name?: string; note?: string },
): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const model = pack.models.find((item) => item.id === safeId(modelId));
    if (!model) throw new Error("Model not found.");
    const reference = model.references.find((item) => item.id === safeId(referenceId));
    if (!reference) throw new Error("Reference not found.");
    if (patch.name !== undefined) reference.name = patch.name.trim() || reference.name;
    if (patch.note !== undefined) reference.note = patch.note;
    return writePack(pack);
  });
}

/**
 * Takes a reference off the pack, or off a model when modelId is given. Its image stays
 * on disk, so chat messages and reviews that showed it still can.
 */
export function removeReference(packId: string, referenceId: string, modelId?: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const owner = modelId ? pack.models.find((item) => item.id === safeId(modelId)) : pack;
    if (!owner) throw new Error("Model not found.");
    const index = owner.references.findIndex((item) => item.id === safeId(referenceId));
    if (index < 0) throw new Error("Reference not found.");
    owner.references.splice(index, 1);
    return writePack(pack);
  });
}

export interface RevisionArtifacts {
  /** Revision used as the starting point for an edit. */
  parentRevisionId?: string;
  /** Reusable model construction or refinement code, without temporary wrapper paths. */
  script?: string;
  /** What the script ran on; "empty" marks a complete script that rebuilds the model. */
  scriptBase?: ScriptBase;
  /** A self-contained Blender database containing only this model's authored assets. */
  blend?: Buffer;
  /** The model's voxels as a MagicaVoxel file: built with catkit_voxels, or imported. */
  vox?: Buffer;
  /** The pack module versions the script imported, by name. */
  modules?: Record<string, string>;
  paletteId?: string;
  referenceIds?: string[];
  /** The Tripo task that made the GLB. */
  tripo?: TripoProvenance;
  /** The Poly Haven textures the model's materials came from, or the model it was imported from. */
  polyhaven?: PolyHavenUse[];
  /** The conversation whose turn saved it, so each conversation knows its own work. */
  threadId?: string | null;
  /**
   * The revision that was selected when the work began, null for a model without one.
   * If another was selected since, nothing is saved: it would hide that work.
   */
  expectedSelectedRevisionId?: string | null;
}

/** Keeps only the fields CatKit defines for a Poly Haven asset, bounded. */
function cleanPolyHavenUse(use: PolyHavenUse): PolyHavenUse {
  return {
    id: String(use.id).slice(0, 80),
    name: String(use.name).slice(0, 120),
    type: use.type === "hdris" || use.type === "models" ? use.type : "textures",
    url: String(use.url).slice(0, 200),
    authors: (use.authors ?? []).slice(0, 8).map((author) => String(author).slice(0, 80)),
    license: "CC0-1.0",
    resolution: String(use.resolution).slice(0, 8),
  };
}

/** Keeps only the provenance fields CatKit defines, bounded, so a revision stays small. */
function cleanTripoProvenance(value: TripoProvenance): TripoProvenance {
  const text = (item: unknown, max: number) =>
    typeof item === "string" && item ? item.slice(0, max) : undefined;
  const ids = (list: unknown) =>
    Array.isArray(list)
      ? list
          .filter((item): item is string => typeof item === "string")
          .slice(0, 8)
          .map((item) => item.slice(0, 64))
      : undefined;
  const number = (item: unknown) =>
    typeof item === "number" && Number.isFinite(item) && item >= 0 ? item : undefined;
  const taskId = text(value.taskId, 80);
  const type = text(value.type, 40);
  if (!taskId || !type) throw new Error("Tripo provenance needs a task ID and type.");
  const inputs = value.inputs ?? {};
  const prompt = text(inputs.prompt, 1100);
  const negativePrompt = text(inputs.negativePrompt, 300);
  const referenceIds = ids(inputs.referenceIds);
  const sourceRevisionId = text(inputs.sourceRevisionId, 64);
  const sourceTaskId = text(inputs.sourceTaskId, 80);
  const views = Object.fromEntries(
    Object.entries(inputs.views ?? {})
      .filter(([view, id]) => typeof id === "string" && /^[a-z]{1,10}$/.test(view))
      .slice(0, 4)
      .map(([view, id]) => [view, String(id).slice(0, 64)]),
  );
  const options = Object.fromEntries(
    Object.entries(value.options ?? {})
      .filter(
        ([key, item]) =>
          /^[\w.-]{1,40}$/.test(key) && ["string", "number", "boolean"].includes(typeof item),
      )
      .slice(0, 24)
      .map(([key, item]) => [key, typeof item === "string" ? item.slice(0, 120) : item]),
  );
  const modelVersion = text(value.modelVersion, 40);
  const credits = number(value.credits);
  const usd = number(value.usd);
  return {
    taskId,
    type,
    ...(modelVersion ? { modelVersion } : {}),
    inputs: {
      ...(prompt ? { prompt } : {}),
      ...(negativePrompt ? { negativePrompt } : {}),
      ...(referenceIds?.length ? { referenceIds } : {}),
      ...(Object.keys(views).length ? { views } : {}),
      ...(sourceRevisionId ? { sourceRevisionId } : {}),
      ...(sourceTaskId ? { sourceTaskId } : {}),
    },
    ...(Object.keys(options).length ? { options } : {}),
    ...(credits === undefined ? {} : { credits }),
    ...(usd === undefined ? {} : { usd }),
    createdAt: text(value.createdAt, 40) ?? now(),
  };
}

/** Throws for files a revision can't hold, before anything is written. */
function checkRevisionFiles(bytes: Buffer, artifacts: RevisionArtifacts): void {
  if (artifacts.script !== undefined && Buffer.byteLength(artifacts.script, "utf8") > 1024 * 1024)
    throw new Error("Model scripts must be under 1 MB.");
  if (artifacts.blend !== undefined && artifacts.blend.length > 256 * 1024 * 1024)
    throw new Error("Blender source files must be under 256 MB.");
  if (artifacts.vox !== undefined && artifacts.vox.length > 64 * 1024 * 1024)
    throw new Error("MagicaVoxel files must be under 64 MB.");
  if (artifacts.vox !== undefined && artifacts.vox.toString("ascii", 0, 4) !== "VOX ")
    throw new Error("Only MagicaVoxel .vox files are supported.");
  if (bytes.length > maxModelBytes) throw new Error("Model must be under 80 MB.");
  if (
    bytes.length < 20 ||
    bytes.toString("utf8", 0, 4) !== "glTF" ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length ||
    bytes.toString("utf8", 16, 20) !== "JSON"
  )
    throw new Error("Only valid binary GLB models are supported.");
  requireWholeGlb(bytes, "This GLB");
}

export function addRevision(
  packId: string,
  modelId: string,
  bytes: Buffer,
  source: ModelSource,
  note: string,
  artifacts: RevisionArtifacts = {},
): Pack {
  checkRevisionFiles(bytes, artifacts);
  const revisionId = id();
  const jobId = currentInvocation()?.jobId;
  const modelFolder = `models/${safeId(modelId)}`;
  const relative = `${modelFolder}/${revisionId}.glb`;
  const scriptPath = artifacts.script === undefined ? undefined : `${modelFolder}/${revisionId}.py`;
  const blendPath =
    artifacts.blend === undefined ? undefined : `${modelFolder}/${revisionId}.blend`;
  const voxPath = artifacts.vox === undefined ? undefined : `${modelFolder}/${revisionId}.vox`;
  const files: Array<[string, Buffer]> = [[relative, bytes]];
  if (scriptPath !== undefined && artifacts.script !== undefined)
    files.push([scriptPath, Buffer.from(artifacts.script, "utf8")]);
  if (blendPath !== undefined && artifacts.blend !== undefined)
    files.push([blendPath, artifacts.blend]);
  if (voxPath !== undefined && artifacts.vox !== undefined) files.push([voxPath, artifacts.vox]);
  return saveWithFiles(packId, files, () => {
    const pack = getPack(packId);
    const model = pack.models.find((item) => item.id === safeId(modelId));
    if (!model) throw new Error("Model not found.");
    const { expectedSelectedRevisionId: expected } = artifacts;
    if (expected !== undefined && model.selectedRevisionId !== expected)
      throw new CatkitError(
        "conflict",
        `${model.name} changed while this ran: revision ${model.selectedRevisionId ?? "none"} is selected, not ${expected ?? "none"}. Nothing was saved.`,
        "Read the model again with pack_context and repeat the change on its current revision.",
        { selectedRevisionId: model.selectedRevisionId, expected },
      );
    if (
      artifacts.parentRevisionId &&
      !model.revisions.some((item) => item.id === safeId(artifacts.parentRevisionId!))
    )
      throw new Error("Parent revision not found.");
    for (const [name, modulePath] of Object.entries(artifacts.modules ?? {}))
      if (
        !isModuleName(name) ||
        !modulePathPattern(name).test(modulePath) ||
        !fs.existsSync(fileInPack(packId, modulePath))
      )
        throw new Error(`Pack module version not found: ${name}.`);
    model.revisions.push({
      id: revisionId,
      ...(artifacts.parentRevisionId ? { parentRevisionId: artifacts.parentRevisionId } : {}),
      path: relative,
      ...(scriptPath === undefined ? {} : { scriptPath }),
      ...(scriptPath !== undefined && artifacts.scriptBase
        ? { scriptBase: artifacts.scriptBase }
        : {}),
      ...(blendPath === undefined ? {} : { blendPath }),
      ...(voxPath === undefined ? {} : { voxPath }),
      ...(artifacts.modules && Object.keys(artifacts.modules).length
        ? { modules: artifacts.modules }
        : {}),
      ...(artifacts.paletteId ? { paletteId: safeId(artifacts.paletteId) } : {}),
      ...(artifacts.referenceIds?.length
        ? { referenceIds: artifacts.referenceIds.slice(0, 4).map(safeId) }
        : {}),
      ...(artifacts.tripo ? { tripo: cleanTripoProvenance(artifacts.tripo) } : {}),
      ...(artifacts.polyhaven?.length
        ? { polyhaven: artifacts.polyhaven.slice(0, 16).map(cleanPolyHavenUse) }
        : {}),
      ...revisionAuthor(pack, artifacts.threadId),
      ...(jobId ? { jobId } : {}),
      source,
      note,
      createdAt: now(),
    });
    model.selectedRevisionId = revisionId;
    model.status = "in-progress";
    return writePack(pack);
  });
}

export function importModel(
  packId: string,
  modelId: string | null,
  name: string,
  base64: string,
): Pack {
  let bytes = Buffer.from(base64, "base64");
  // Before the model is added, so a file that fails leaves no empty model behind.
  checkRevisionFiles(bytes, {});
  const model = modelId
    ? getPack(packId).models.find((item) => item.id === modelId)
    : addModel(packId, name);
  if (!model) throw new Error("Model not found.");
  // A model CatKit exported gets its rig back, so its clips can be changed.
  bytes = Buffer.from(restoreGlbRig(bytes));
  return addRevision(packId, model.id, bytes, "import", "Imported GLB");
}

/**
 * Converts an FBX or MagicaVoxel file with headless Blender. Its path lets Blender
 * resolve an FBX's external textures; a .vox is also kept as the revision's source.
 */
export async function importConverted(
  packId: string,
  modelId: string | null,
  name: string,
  filePath: string,
): Promise<{ pack: Pack; missingTextures: string[] }> {
  const stats = fs.statSync(filePath);
  const vox = /\.vox$/i.test(filePath);
  if (!(vox || /\.fbx$/i.test(filePath)) || !stats.isFile())
    throw new Error("Choose an FBX or VOX file.");
  if (stats.size > (vox ? 64 : 256) * 1024 * 1024)
    throw new Error(vox ? "VOX must be under 64 MB." : "FBX must be under 256 MB.");
  if (modelId && !getPack(packId).models.some((item) => item.id === modelId))
    throw new Error("Model not found.");
  const directory = temporaryFolder("import");
  try {
    const output = path.join(directory, "model.glb");
    const { missingTextures, voxels } = await convertModelFile(filePath, output);
    const bytes = fs.readFileSync(output);
    const artifacts = vox ? { vox: fs.readFileSync(filePath) } : {};
    // Before the model is added, so a file that fails leaves no empty model behind.
    checkRevisionFiles(bytes, artifacts);
    const target = modelId ?? addModel(packId, name).id;
    const note = voxels
      ? `Imported VOX · ${voxels.size.join("×")} voxels · ${voxels.colors} ${voxels.colors === 1 ? "colour" : "colours"}`
      : missingTextures.length
        ? `Imported FBX · missing textures: ${missingTextures.join(", ")}`
        : "Imported FBX";
    return {
      pack: addRevision(packId, target, bytes, "import", note, artifacts),
      missingTextures,
    };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

export function addFixture(packId: string, fixtureFile: string, fixtureRoot: string): Pack {
  return mutatePack(packId, () => {
    const fixture = sampleFixtures.find((item) => item.file === fixtureFile);
    if (!fixture) throw new Error("Unknown sample model.");
    const model = addModel(
      packId,
      fixture.name,
      "Sample model for testing the creation workspace.",
    );
    addRevision(
      packId,
      model.id,
      fs.readFileSync(path.join(fixtureRoot, fixture.file)),
      "sample",
      "Kenney Fantasy Town Kit · CC0 fixture",
    );
    // addRevision's pack is the cached copy; edit a fresh read so a failed write below
    // can't leave unsaved changes in what the window reads.
    const pack = getPack(packId);
    const created = pack.models.find((item) => item.id === model.id);
    if (created) {
      created.tags = [fixture.tag];
      created.status = "ready";
      created.provenance = {
        author: "Kenney",
        license: "CC0",
        sourceUrl: "https://kenney.nl/assets/fantasy-town-kit",
      };
    }
    return writePack(pack);
  });
}

export function setScene(packId: string, scene: PlaygroundScene): Pack {
  return mutatePack(packId, () => writeScene(packId, scene));
}

/**
 * Change a scene from the saved one, inside the pack's lock. Use it rather than
 * reading a scene and saving it whole: another conversation may change the scene in
 * between, and setScene would overwrite that. Omitted sceneId uses the first scene.
 * `edit` returns the scene to save, a changed copy or a new scene, and must not await.
 */
export function updateScene<T>(
  packId: string,
  sceneId: string | undefined,
  edit: (scene: PlaygroundScene | undefined, pack: Pack) => { scene: PlaygroundScene; result: T },
): { pack: Pack; result: T } {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const current = sceneId ? pack.scenes.find((item) => item.id === sceneId) : pack.scenes[0];
    const { scene, result } = edit(current && structuredClone(current), pack);
    return { pack: writeScene(packId, scene, pack), result };
  });
}

/**
 * Save `next` only if the scene is still `expected`, checked inside the pack's lock.
 * For an edit computed across awaits, such as grounding from a viewport inspection.
 */
export function replaceScene(
  packId: string,
  expected: PlaygroundScene,
  next: PlaygroundScene,
  revisions?: Record<string, string>,
): Pack {
  if (expected.id !== next.id) throw new Error("A scene can only be replaced by itself.");
  return updateScene(packId, expected.id, (current, pack) => {
    if (revisions) {
      const selected = new Map(pack.models.map((model) => [model.id, model.selectedRevisionId]));
      for (const [id, revision] of Object.entries(revisions))
        if (selected.get(id) !== revision)
          throw new Error("A model version changed while grounding. Inspect it again.");
    }
    if (!current || JSON.stringify(current) !== JSON.stringify(expected))
      throw new Error("The playground changed while grounding. Inspect it again.");
    return { scene: next, result: undefined };
  }).pack;
}

// `pack` is the one read inside this lock, when the caller has it: parsing a large
// manifest twice per viewport edit costs as much as saving it.
function writeScene(packId: string, scene: PlaygroundScene, pack = getPack(packId)): Pack {
  if (scene.environment !== undefined) environmentSchema.parse(scene.environment);
  const hdri = scene.environment?.hdri;
  if (scene.terrain !== undefined) terrainSchema.parse(scene.terrain);
  if (scene.water !== undefined) waterSchema.parse(scene.water);
  if (scene.postprocessing !== undefined) postprocessingSchema.parse(scene.postprocessing);
  if (scene.lights !== undefined) sceneLightsSchema.parse(scene.lights);
  if (scene.effects?.length) {
    const spots = modelSpots(pack);
    const objects = new Map(scene.objects.map((o) => [o.id, o]));
    for (const row of sceneEffectSchema.array().parse(scene.effects)) {
      if (!pack.effectSets?.some((s) => s.name === row.set && s.effects.includes(row.effect)))
        throw new Error("Unknown effect " + row.effect);
      if (row.attach) {
        const parent = objects.get(row.attach.to);
        if (!parent || !spots(parent.modelId, parent.part).some((s) => s.name === row.attach!.spot))
          throw new Error("Missing effect mount " + row.attach.spot);
      }
    }
  }
  if (scene.particles !== undefined) sceneParticlesSchema.parse(scene.particles);
  if (scene.shots !== undefined) shotsSchema.parse(scene.shots);
  validateAttachments(scene.objects);
  if (scene.groups !== undefined) sceneGroupsSchema.parse(scene.groups);
  if (hdri && !pack.hdris?.some((item) => item.path === hdri.path))
    throw new Error(`The pack has no HDRI ${hdri.path}. Import it first.`);
  for (const object of scene.objects) {
    if (!pack.models.some((model) => model.id === object.modelId))
      throw new Error("Scene references a missing model.");
    if (object.colors !== undefined) instanceColorsSchema.parse(object.colors);
  }
  // Removing objects can leave a group empty; it goes with its last member.
  scene = tidyGroups(scene);
  const index = pack.scenes.findIndex((item) => item.id === scene.id);
  if (index < 0) pack.scenes.push(scene);
  else pack.scenes[index] = scene;
  // Removing a shot, or undoing the edit that saved it, takes the world it was with it.
  if (
    pack.world?.sceneId === scene.id &&
    !scene.shots?.some((shot) => shot.id === pack.world!.shotId)
  )
    delete pack.world;
  return writePack(pack);
}

export function deleteScene(packId: string, sceneId: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    if (pack.scenes.length <= 1) throw new Error("Keep at least one scene in the pack.");
    const index = pack.scenes.findIndex((scene) => scene.id === safeId(sceneId));
    if (index < 0) throw new Error("Scene not found.");
    pack.scenes.splice(index, 1);
    if (pack.world?.sceneId === sceneId) delete pack.world;
    if (pack.showcaseSceneId === sceneId) delete pack.showcaseSceneId;
    for (const [capture, sourceSceneId] of Object.entries(pack.captureScenes ?? {})) {
      if (sourceSceneId === sceneId) delete pack.captureScenes![capture];
    }
    return writePack(pack);
  });
}

/** Raw bytes for models: no base64 round trip through IPC. */
export function readAssetBytes(packId: string, relative: string): Buffer {
  return fs.readFileSync(fileInPack(packId, relative));
}

// Keep thumbnails outside the pack so backups and releases skip them. The file stamp
// invalidates rewritten models. Bump the version when thumbnail rendering changes.
const thumbnailVersion = 1;
const maxThumbnailBytes = 2 * 1024 * 1024;

function thumbnailFile(packId: string, relative: string): string | null {
  const source = fileInPack(packId, relative);
  let stamp: string;
  try {
    stamp = fileStamp(source);
  } catch {
    return null;
  }
  const key = crypto
    .createHash("sha256")
    .update(`${thumbnailVersion}\0${relative}\0${stamp}`)
    .digest("hex")
    .slice(0, 32);
  return path.join(root(), "thumbnails", safeId(packId), `${key}.webp`);
}

/** A model's saved thumbnail, or null when it has none yet. */
export function readThumbnail(packId: string, relative: string): Buffer | null {
  const file = thumbnailFile(packId, relative);
  if (!file) return null;
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

export function saveThumbnail(packId: string, relative: string, bytes: Uint8Array): void {
  if (bytes.byteLength > maxThumbnailBytes) throw new Error("Thumbnail is too large.");
  const file = thumbnailFile(packId, relative);
  if (!file) return;
  writeWhole(file, bytes);
}

export function readAsset(packId: string, relative: string): string {
  const bytes = fs.readFileSync(fileInPack(packId, relative));
  const mime = relative.endsWith(".glb")
    ? "model/gltf-binary"
    : relative.endsWith(".webp")
      ? "image/webp"
      : relative.endsWith(".jpg")
        ? "image/jpeg"
        : "image/png";
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

export function readModelBytes(packId: string, modelId: string, revisionId?: string): Buffer {
  const pack = getPack(packId);
  const model = pack.models.find((item) => item.id === safeId(modelId));
  const revision = revisionId
    ? model?.revisions.find((item) => item.id === safeId(revisionId))
    : model && selectedRevision(model);
  if (!revision) throw new Error("Model has no selected GLB revision.");
  return fs.readFileSync(fileInPack(packId, revision.path));
}

export function readRevisionBlendBytes(
  packId: string,
  modelId: string,
  revisionId?: string,
): Buffer {
  const pack = getPack(packId);
  const model = pack.models.find((item) => item.id === safeId(modelId));
  if (!model) throw new Error("Model not found.");
  const revision = revisionId
    ? model.revisions.find((item) => item.id === safeId(revisionId))
    : selectedRevision(model);
  if (!revision) throw new Error("Model revision not found.");
  if (!revision.blendPath) throw new Error("This revision has no Blender source file.");
  return fs.readFileSync(fileInPack(packId, revision.blendPath));
}

/** The revision's MagicaVoxel file, or undefined when it was not built from voxels. */
export function readRevisionVoxBytes(
  packId: string,
  modelId: string,
  revisionId: string,
): Buffer | undefined {
  const model = getPack(packId).models.find((item) => item.id === safeId(modelId));
  const revision = model?.revisions.find((item) => item.id === safeId(revisionId));
  if (!revision) throw new Error("Model revision not found.");
  return revision.voxPath ? fs.readFileSync(fileInPack(packId, revision.voxPath)) : undefined;
}

export function readRevisionScript(packId: string, modelId: string, revisionId: string): string {
  const model = getPack(packId).models.find((item) => item.id === safeId(modelId));
  const revision = model?.revisions.find((item) => item.id === safeId(revisionId));
  if (!revision?.scriptPath) throw new Error("This revision has no saved script.");
  return fs.readFileSync(fileInPack(packId, revision.scriptPath), "utf8");
}

/**
 * The authored scripts that built the selected revision, oldest first: its parent
 * chain, or earlier revisions for ones saved before parents were recorded, back to
 * the latest complete script. The selected revision's script is always whole, so
 * edits can quote it; older ones are kept whole within the character limit.
 */
export function readRevisionScripts(
  packId: string,
  modelId: string,
  limit = 12_000,
): Array<{ revisionId: string; note: string; base?: ScriptBase; script: string }> {
  const model = getPack(packId).models.find((item) => item.id === safeId(modelId));
  const selected = model && selectedRevision(model);
  let revision = selected;
  const chain: Array<{ revisionId: string; note: string; base?: ScriptBase; script: string }> = [];
  let remaining = limit;
  while (model && revision && remaining > 0) {
    if (revision.scriptPath) {
      const script = fs.readFileSync(fileInPack(packId, revision.scriptPath), "utf8");
      const kept =
        script.length <= remaining || revision === selected
          ? script
          : `…${script.slice(-remaining)}`;
      const base = revision.scriptBase;
      chain.unshift({
        revisionId: revision.id,
        note: revision.note,
        ...(base && { base }),
        script: kept,
      });
      remaining -= script.length;
      if (base === "empty") break;
    }
    // One without a parent, such as a Tripo or imported one, wasn't built from a script.
    const parent: string | undefined = revision.parentRevisionId;
    revision = parent ? model.revisions.find((item) => item.id === parent) : undefined;
  }
  return chain;
}

// A job carries only the modules its code names (modulesNamedBy), so this keeps the
// pack's module list browsable rather than jobs inside the Blender server's 8 MB limit.
export const maxPackModules = 256;
export const maxPackModuleLength = 40_000;

/** The path of a module version, named for its code. */
const moduleFile = (name: string, code: string | Buffer) =>
  `modules/${name}/${crypto.createHash("sha256").update(code).digest("hex").slice(0, 12)}.py`;

/** The pack's current modules by name, with their sources. No prototype, so any name looks up safely. */
export function readPackModules(packId: string): Record<string, { path: string; code: string }> {
  return Object.assign(
    Object.create(null),
    Object.fromEntries(
      (getPack(packId).modules ?? []).map(({ name, path: relative }) => [
        name,
        { path: relative, code: fs.readFileSync(fileInPack(packId, relative), "utf8") },
      ]),
    ),
  );
}

/** A module version's source, as a revision records it by path; undefined when the file is gone. */
export function readPackModuleVersion(packId: string, relative: string): string | undefined {
  const file = fileInPack(packId, relative);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
}

/**
 * Saves a module's new version as an immutable, content-named file and makes it
 * current. Earlier versions stay for the revisions built with them.
 */
export function savePackModule(
  packId: string,
  name: string,
  code: string,
  /** The version the change was made to, null for a new module; a different one refuses it. */
  expectedVersion?: string | null,
): PackModule {
  return mutatePack(packId, () => {
    // A name Python or Blender already uses is reported by the job that imports it.
    checkModuleName(name);
    if (!code.trim()) throw new Error("A module needs code.");
    if (code.length > maxPackModuleLength)
      throw new Error(
        `The module would be ${code.length} characters, over the ${maxPackModuleLength} limit. Split it into smaller modules.`,
      );
    const pack = getPack(packId);
    const modules = (pack.modules ??= []);
    const relative = moduleFile(name, code);
    const bytes = Buffer.from(code, "utf8");
    // A version file that holds other code than it is named for is written again.
    const whole = holds(fileInPack(packId, relative), bytes);
    const index = modules.findIndex((item) => item.name === name);
    const version = modules[index] ? moduleVersion(modules[index].path) : null;
    if (expectedVersion !== undefined && version !== expectedVersion)
      throw new CatkitError(
        "conflict",
        `Module ${name} is at version ${version ?? "none"}, not ${expectedVersion ?? "none"}: someone changed it. Nothing was saved.`,
        `Read it again with pack_context { module: ${JSON.stringify(name)} } and repeat the change on that version.`,
        { version, expectedVersion },
      );
    if (whole && modules[index]?.path === relative) throw new Error(`Module ${name} is unchanged.`);
    if (index < 0 && modules.length >= maxPackModules)
      throw new Error(
        `A pack can keep up to ${maxPackModules} modules. Extend or remove one first.`,
      );
    if (!whole) writeAsset(packId, relative, bytes);
    const copiedFrom = modules[index]?.copiedFrom;
    const saved = { name, path: relative, updatedAt: now(), ...(copiedFrom && { copiedFrom }) };
    if (index < 0) modules.push(saved);
    else modules[index] = saved;
    writePack(pack);
    return saved;
  });
}

/** Removes a module from the pack; its files stay for the revisions built with it. */
export function removePackModule(packId: string, name: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    if (!pack.modules?.some((item) => item.name === name))
      throw new Error(`Module ${name} not found.`);
    pack.modules = pack.modules.filter((item) => item.name !== name);
    return writePack(pack);
  });
}

export interface PackCopyRequest {
  modules?: string[];
  paletteIds?: string[];
  modelIds?: string[];
  /** The conversation copying, recorded on the copied revisions. */
  threadId?: string | null;
}

/** What a copy added, each with where it came from, and what the pack already had. */
export interface PackCopyResult {
  modules: Array<{ name: string; version: string; copiedFrom: string }>;
  palettes: Array<{ id: string; name: string; copiedFrom: string }>;
  models: Array<{ modelId: string; name: string; revisionId: string; copiedFrom: string }>;
  alreadyHere: string[];
}

/**
 * Copies modules, palettes and models from another pack, which stays unchanged.
 * A module keeps its code and version file, so this pack's scripts import it by
 * the same name. A model brings its selected revision (GLB, script and Blender
 * source), brief, tags and references, plus the palette and the modules that
 * revision used, unless this pack has its own of that name. Every copy records
 * where it came from, such as "Chess Set / White Pawn v8".
 */
export function copyFromPack(
  packId: string,
  sourceId: string,
  request: PackCopyRequest,
): PackCopyResult {
  // Files this copy added, removed again if it fails before the manifest names them.
  const copied: string[] = [];
  try {
    return copyIntoPack(packId, sourceId, request, copied);
  } catch (error) {
    removeWritten(packId, copied);
    throw error;
  }
}

function copyIntoPack(
  packId: string,
  sourceId: string,
  request: PackCopyRequest,
  copied: string[],
): PackCopyResult {
  return mutatePack(packId, () => {
    if (safeId(packId) === safeId(sourceId))
      throw new Error("Copy from another pack; this pack already has its own items.");
    const source = getPack(sourceId);
    const pack = getPack(packId);
    const result: PackCopyResult = { modules: [], palettes: [], models: [], alreadyHere: [] };
    const origin = (item: string) => `${source.name} / ${item}`;
    const copyFile = (relative: string, target = relative) => {
      const bytes = readAssetBytes(sourceId, relative);
      const file = fileInPack(packId, target);
      if (holds(file, bytes)) return;
      if (!fs.existsSync(file)) copied.push(target);
      writeAsset(packId, target, bytes);
    };
    /** Copies a module's version, whose name says what it must hold. */
    const copyVersion = (name: string, version: string) => {
      if (moduleFile(name, readAssetBytes(sourceId, version)) !== version)
        throw damagedFile(
          fileInPack(sourceId, version),
          "it holds other code than it was saved with",
          `Save module ${name} again in ${source.name}, then copy it.`,
        );
      copyFile(version);
    };

    const modules = (pack.modules ??= []);
    /** A model's modules give way to this pack's own; a requested one must not clash. */
    const copyModule = (name: string, version: string, requested: boolean) => {
      const own = modules.find((item) => item.name === name);
      if (own?.path === version) {
        if (requested) result.alreadyHere.push(`module ${name}`);
        return;
      }
      if (own) {
        if (!requested) return;
        throw new Error(
          `This pack already has a different module named ${name}. Merge the other version into it with pack_module edits, or remove this pack's module first.`,
        );
      }
      if (modules.length >= maxPackModules)
        throw new Error(`A pack can keep up to ${maxPackModules} modules. Remove one first.`);
      copyVersion(name, version);
      const copiedFrom = origin(`${name} ${moduleVersion(version)}`);
      modules.push({ name, path: version, updatedAt: now(), copiedFrom });
      result.modules.push({ name, version: moduleVersion(version), copiedFrom });
    };
    for (const name of request.modules ?? []) {
      const module = source.modules?.find((item) => item.name === name);
      if (!module)
        throw new Error(
          `${source.name} has no module ${name}. Its modules: ${source.modules?.map((item) => item.name).join(", ") || "none"}.`,
        );
      copyModule(name, module.path, true);
    }

    const palettes = (pack.palettes ??= []);
    const copyPalette = (paletteId: string, requested: boolean) => {
      const palette = source.palettes?.find((item) => item.id === paletteId);
      if (!palette) {
        if (requested) throw new Error(`${source.name} has no palette ${paletteId}.`);
        return;
      }
      if (palettes.some((item) => item.id === paletteId)) {
        if (requested) result.alreadyHere.push(`palette ${palette.name}`);
        return;
      }
      if (palettes.length >= 16) throw new Error("A project can contain up to 16 palettes.");
      const copiedFrom = origin(palette.name);
      palettes.push({ ...palette, copiedFrom });
      result.palettes.push({ id: palette.id, name: palette.name, copiedFrom });
    };
    for (const paletteId of request.paletteIds ?? []) copyPalette(paletteId, true);

    for (const modelId of request.modelIds ?? []) {
      const model = source.models.find((item) => item.id === modelId);
      const revision = model && selectedRevision(model);
      if (!model) throw new Error(`${source.name} has no model ${modelId}.`);
      if (!revision) throw new Error(`${model.name} in ${source.name} has no version to copy.`);
      const name = model.name.trim().toLowerCase();
      if (pack.models.some((item) => item.name.trim().toLowerCase() === name))
        throw new Error(`This pack already has a model named ${model.name}.`);
      for (const [name, used] of Object.entries(revision.modules ?? {})) {
        // The revision keeps the version it ran; this pack gets the module's latest.
        copyVersion(name, used);
        copyModule(name, source.modules?.find((item) => item.name === name)?.path ?? used, false);
      }
      if (revision.paletteId) copyPalette(revision.paletteId, false);
      const copyId = id();
      const revisionId = id();
      const folder = `models/${copyId}`;
      const references = model.references.map((reference) => {
        const target = `${folder}/references/${path.basename(reference.path)}`;
        copyFile(reference.path, target);
        return { ...reference, path: target };
      });
      const referenceIds = (revision.referenceIds ?? []).filter((item) =>
        references.some((reference) => reference.id === item),
      );
      const glb = `${folder}/${revisionId}.glb`;
      const script = revision.scriptPath && `${folder}/${revisionId}.py`;
      const blend = revision.blendPath && `${folder}/${revisionId}.blend`;
      const vox = revision.voxPath && `${folder}/${revisionId}.vox`;
      copyFile(revision.path, glb);
      if (script) copyFile(revision.scriptPath!, script);
      if (blend) copyFile(revision.blendPath!, blend);
      if (vox) copyFile(revision.voxPath!, vox);
      const copiedFrom = origin(`${model.name} v${model.revisions.indexOf(revision) + 1}`);
      pack.models.push({
        id: copyId,
        name: model.name,
        brief: model.brief,
        tags: [...model.tags],
        status: model.status,
        references,
        revisions: [
          {
            id: revisionId,
            path: glb,
            ...(script && { scriptPath: script }),
            ...(script && revision.scriptBase && { scriptBase: revision.scriptBase }),
            ...(blend && { blendPath: blend }),
            ...(vox && { voxPath: vox }),
            ...(revision.modules && { modules: { ...revision.modules } }),
            ...(revision.paletteId &&
              palettes.some((item) => item.id === revision.paletteId) && {
                paletteId: revision.paletteId,
              }),
            ...(referenceIds.length && { referenceIds }),
            ...(revision.tripo && { tripo: structuredClone(revision.tripo) }),
            ...(revision.polyhaven && { polyhaven: structuredClone(revision.polyhaven) }),
            source: revision.source,
            note: `Copied from ${copiedFrom}`,
            ...revisionAuthor(pack, request.threadId),
            createdAt: now(),
          },
        ],
        selectedRevisionId: revisionId,
        ...(model.folder && { folder: model.folder }),
        ...(model.role && { role: model.role }),
        ...(model.provenance && { provenance: { ...model.provenance } }),
        ...(model.acceptance && { acceptance: model.acceptance }),
      });
      result.models.push({ modelId: copyId, name: model.name, revisionId, copiedFrom });
    }
    writePack(pack);
    // The manifest names them now; nothing after this may remove them.
    copied.length = 0;
    return result;
  });
}

/** Where a revision's turnaround image is cached; revisions are immutable, so it never goes stale. */
function turnaroundPath(packId: string, modelId: string, revisionId: string): string {
  // Read-only, and asked each time a model opens.
  const model = packView(packId).pack.models.find((item) => item.id === safeId(modelId));
  const revision = model?.revisions.find((item) => item.id === safeId(revisionId));
  if (!revision) throw new Error("Model revision not found.");
  return revision.path.replace(/\.glb$/i, ".turnaround.png");
}

/** The saved turnaround's path in the pack, or null before one has been rendered. */
export function findTurnaround(packId: string, modelId: string, revisionId: string): string | null {
  const relative = turnaroundPath(packId, modelId, revisionId);
  return fs.existsSync(fileInPack(packId, relative)) ? relative : null;
}

export function saveTurnaround(
  packId: string,
  modelId: string,
  revisionId: string,
  base64: string,
): string {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > 30 * 1024 * 1024) throw new Error("Turnaround image is too large.");
  if (!bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    throw new Error("Turnaround image must be a PNG.");
  const relative = turnaroundPath(packId, modelId, revisionId);
  saveFile(packId, relative, bytes);
  return relative;
}

export function saveCapture(packId: string, base64: string, sceneId?: string): Pack {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > 30 * 1024 * 1024) throw new Error("Capture is too large.");
  const relative = `captures/${id()}.png`;
  return saveWithFiles(packId, [[relative, bytes]], () => {
    const pack = getPack(packId);
    if (sceneId && !pack.scenes.some((scene) => scene.id === sceneId))
      throw new Error("Capture scene not found in this pack.");
    pack.captures.push(relative);
    if (sceneId) (pack.captureScenes ??= {})[relative] = sceneId;
    return writePack(pack);
  });
}

/** Keeps a film of a shot. It stays out of the captures, whose readers expect pictures. */
export function saveFilm(
  packId: string,
  bytes: Uint8Array,
  format: "webm" | "gif",
  film: Omit<PackFilm, "path" | "createdAt">,
): { path: string; file: string } {
  if (bytes.length > 200 * 1024 * 1024) throw new Error("The film is too large.");
  const relative = `films/${id()}.${format}`;
  return saveWithFiles(packId, [[relative, Buffer.from(bytes)]], () => {
    const pack = getPack(packId);
    if (!pack.scenes.some((scene) => scene.id === film.sceneId))
      throw new Error("The filmed scene is no longer in this pack.");
    (pack.films ??= []).push({ path: relative, ...film, createdAt: new Date().toISOString() });
    writePack(pack);
    return { path: relative, file: filmFile(packId, relative) };
  });
}

/** A film's file on disk. */
export function filmFile(packId: string, relative: string): string {
  if (!getPack(packId).films?.some((film) => film.path === relative))
    throw new Error("Film not found.");
  return fileInPack(packId, relative);
}

export function saveAnnotation(packId: string, base64: string): string {
  return mutatePack(packId, () => {
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length > 30 * 1024 * 1024) throw new Error("Annotated view is too large.");
    if (!bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
      throw new Error("Annotated view must be a PNG.");
    const pack = getPack(packId);
    const relative = `annotations/${id()}.png`;
    writeAsset(packId, relative, bytes);
    (pack.annotations ??= []).push(relative);
    writePack(pack);
    return relative;
  });
}

/** An image the user pasted in chat. It stays out of the references until the agent saves it as one. */
export function saveChatImage(packId: string, base64: string, mime: string): string {
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw new Error("Paste a PNG, JPEG or WebP image.");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > 15 * 1024 * 1024) throw new Error("Pasted images must be under 15 MB.");
  const relative = `chat-images/${id()}.${mime === "image/jpeg" ? "jpg" : mime.slice(6)}`;
  return saveWithFiles(packId, [[relative, bytes]], () => {
    const pack = getPack(packId);
    (pack.chatImages ??= []).push(relative);
    writePack(pack);
    return relative;
  });
}

/**
 * An image a model reviewer saw, kept so the chat can show it. Each revision and
 * review mode has one set, replaced when that revision is reviewed again; it is not
 * listed with the pack's captures or references.
 */
export function saveReviewImage(
  packId: string,
  modelId: string,
  revisionId: string,
  mode: "ready" | "blockout",
  view: "review" | "contacts" | "expressions" | "portrait" | "playback",
  base64: string,
): string {
  const relative = `reviews/${safeId(modelId)}/${safeId(revisionId)}-${mode}-${viewName(view)}.png`;
  saveFile(packId, relative, Buffer.from(base64, "base64"));
  return relative;
}

const viewName = (view: string) => {
  if (!/^[a-z]{1,24}$/.test(view)) throw new Error("Invalid view name.");
  return view;
};

/**
 * A saved render of a revision in one inspection view, for a reviewer looking at
 * other models.
 */
export function findReviewRender(
  packId: string,
  modelId: string,
  revisionId: string,
  view: string,
): string | null {
  const base = `reviews/${safeId(modelId)}/${safeId(revisionId)}`;
  const saved = [
    ...(view === "review" ? [`${base}-ready-review.png`, `${base}-blockout-review.png`] : []),
    ...(view === "contacts" ? [`${base}-ready-contacts.png`] : []),
    `${base}-view-${viewName(view)}.png`,
  ];
  return saved.find((relative) => fs.existsSync(fileInPack(packId, relative))) ?? null;
}

export function saveReviewRender(
  packId: string,
  modelId: string,
  revisionId: string,
  view: string,
  base64: string,
): string {
  const relative = `reviews/${safeId(modelId)}/${safeId(revisionId)}-view-${viewName(view)}.png`;
  saveFile(packId, relative, Buffer.from(base64, "base64"));
  return relative;
}

export function renameCapture(packId: string, relative: string, name: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    if (!pack.captures.includes(relative)) throw new Error("Capture not found.");
    const trimmed = name.trim().slice(0, 120);
    if (!trimmed) throw new Error("Enter a capture name.");
    (pack.captureNames ??= {})[relative] = trimmed;
    return writePack(pack);
  });
}

/** A library capture's image on disk, for copying, revealing or saving it elsewhere. */
export function captureFile(packId: string, relative: string): string {
  if (!getPack(packId).captures.includes(relative)) throw new Error("Capture not found.");
  const file = fileInPack(packId, relative);
  if (!fs.existsSync(file)) throw new Error("The capture's image file is missing.");
  return file;
}

/** Shelf removal keeps the image file so existing chat links still open. */
export function removeCapture(packId: string, relative: string): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const index = pack.captures.indexOf(relative);
    if (index < 0) throw new Error("Capture not found.");
    pack.captures.splice(index, 1);
    if (pack.captureScenes) delete pack.captureScenes[relative];
    if (pack.captureNames) delete pack.captureNames[relative];
    if (pack.coverCapture === relative) delete pack.coverCapture;
    return writePack(pack);
  });
}

export const exportBackup = async (packId: string, destination: string, run?: ArchiveRun) =>
  writeProjectBackup(getPack(packId), packDir(packId), destination, run);

export async function restoreBackup(archivePath: string, run?: ArchiveRun): Promise<Pack> {
  openLibrary(root());
  return restoreProjectBackup(archivePath, packsPath(), run);
}

/**
 * Checks every finished model's selected version in Godot and saves the report in
 * the pack. Animated pieces are also converted to FBX, if not yet, and Godot plays
 * their clips from both files.
 */
export async function checkPack(packId: string): Promise<PackCheckReport> {
  const pack = getPack(packId);
  const { pieces, skipped } = planPackCheck(pack);
  const mounts = new Map<string, Spot[]>();
  const fbx = new Map<string, { file: string } | { error: string }>();
  for (const piece of pieces) {
    const glb = fileInPack(packId, piece.file);
    try {
      const bytes = fs.readFileSync(glb);
      piece.clips = glbClips(bytes);
      const { spots } = glbSpots(bytes);
      if (spots.length) mounts.set(piece.revisionId, spots);
      if (piece.skeleton === "humanoid")
        piece.skeletonIssues = humanoidIssues(parseGlb(bytes).document as GlbDocument);
    } catch {
      continue; // Godot reports why the file does not load.
    }
    if (!piece.clips.length && !mounts.has(piece.revisionId)) continue;
    const file = fbxCopyPath(glb);
    try {
      await keepFbxCopy(packId, piece.file);
      fbx.set(piece.revisionId, { file });
    } catch (cause) {
      fbx.set(piece.revisionId, { error: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  const copies = [...fbx].flatMap(([id, copy]) =>
    "file" in copy ? [{ id: `${id}.fbx`, file: copy.file, spots: mounts.get(id) }] : [],
  );
  // Godot measures each piece as a release ships it, with its collision.
  const shipped = temporaryFolder("check-glb");
  const unsafe: GodotMeasurement[] = [];
  let measuredPieces: Awaited<ReturnType<typeof measureInGodot>>;
  try {
    const inputs: Array<{ id: string; file: string; spots?: Spot[] | undefined }> = [];
    for (const [index, piece] of pieces.entries()) {
      // Fitting shapes takes milliseconds per piece, which a big pack adds up to seconds.
      await new Promise(setImmediate);
      let file = fileInPack(packId, piece.file);
      try {
        // Godot reads text that isn't quite JSON, so it could follow addresses nothing else sees.
        requireWholeGlb(fs.readFileSync(file), piece.name);
      } catch (cause) {
        unsafe.push({
          id: piece.revisionId,
          importErrors: [cause instanceof Error ? cause.message : String(cause)],
        });
        continue;
      }
      try {
        const model = pack.models.find((item) => item.id === piece.modelId);
        const { bytes, collision } = releaseGlb(
          fs.readFileSync(file),
          releaseSlug(piece.name),
          model?.collision,
          !!model?.acceptance?.edges,
          pack.keepPartNames,
        );
        if (collision) piece.collision = collision;
        const copy = path.join(shipped, `${index}.glb`);
        fs.writeFileSync(copy, bytes);
        file = copy;
      } catch {
        // Godot reports why the file does not load.
      }
      inputs.push({ id: piece.revisionId, file, spots: mounts.get(piece.revisionId) });
    }
    // Each humanoid plays the next one's clips, so with two or more every one is tried.
    const given = new Set(inputs.map(({ id }) => id));
    const humanoids = pieces.filter(
      (piece) => piece.skeleton === "humanoid" && given.has(piece.revisionId),
    );
    const shared =
      humanoids.length > 1
        ? humanoids.map((piece, index) => ({
            id: piece.revisionId,
            source: humanoids[(index + 1) % humanoids.length]!.revisionId,
          }))
        : [];
    measuredPieces = await measureInGodot([...inputs, ...copies], undefined, shared);
  } finally {
    fs.rmSync(shipped, { recursive: true, force: true });
  }
  const { version, measurements } = measuredPieces;
  const byId = new Map([...unsafe, ...measurements].map((measured) => [measured.id, measured]));
  const byRevision = new Map(pieces.map((piece) => [piece.revisionId, piece]));
  const report: PackCheckReport = {
    schemaVersion: 1,
    packId,
    packName: pack.name,
    checkedAt: now(),
    godotVersion: version,
    pieces: pieces.map((piece) => {
      const copy = fbx.get(piece.revisionId);
      const shared = measuredPieces.shared.find((item) => item.id === piece.revisionId);
      const source = shared && byRevision.get(shared.source);
      return checkPiece(
        piece,
        byId.get(piece.revisionId)!,
        copy && "error" in copy ? copy : copy && byId.get(`${piece.revisionId}.fbx`),
        shared && source
          ? {
              result: shared,
              from: source.name,
              clips: (source.clips ?? []).map((clip) => clip.name),
            }
          : undefined,
      );
    }),
    skipped,
  };
  saveFile(
    packId,
    `checks/godot-${report.checkedAt.replace(/[:.]/g, "-")}.json`,
    Buffer.from(JSON.stringify(report, null, 2)),
  );
  return report;
}

type Collides = Omit<GlbCollisionResult, "bytes">;
// Fitting takes up to 60 ms a model, and a release check asks for the whole pack's.
const collisionCache = new Map<string, Collides>();

/** What a model's selected version collides as in a release, or why it doesn't. */
export function modelCollision(packId: string, modelId: string): Collides | null {
  const pack = getPack(packId);
  const model = pack.models.find((item) => item.id === modelId);
  return model ? collides(pack, model) : null;
}

function collides({ id: packId, keepPartNames = false }: Pack, model: PackModel): Collides | null {
  const revision = selectedRevision(model);
  if (!revision) return null;
  const file = fileInPack(packId, revision.path);
  const tile = !!model.acceptance?.edges;
  const slug = releaseSlug(model.name);
  const key = `${file}\0${fileStamp(file)}\0${slug}\0${model.collision ?? ""}\0${tile}\0${keepPartNames}`;
  let found = collisionCache.get(key);
  if (!found) {
    const { collision, without } = addGlbCollision(
      mergeGlbParts(orderTextureSets(fs.readFileSync(file)), slug, keepPartNames),
      model.collision,
      tile,
    );
    found = { ...(collision ? { collision } : {}), ...(without ? { without } : {}) };
    collisionCache.set(key, found);
    if (collisionCache.size > maxCachedComplexity)
      collisionCache.delete(collisionCache.keys().next().value!);
  }
  return found;
}

/** How many models a release's summary names for each collision. */
const namedModels = 12;

/**
 * What a release will hold beyond its models, to look at before building one: what each
 * model collides as, the showcase scene and its files, the licence and the notes.
 */
export async function reviewRelease(packId: string, reportFile?: () => string) {
  const pack = getPack(packId);
  const { scene } = planStorePack(pack, { wip: true });
  const summaries = new Map<string, string>();
  const shapes = new Map<string, string[]>();
  for (const model of pack.models) {
    if ((model.role ?? "deliverable") !== "deliverable") continue;
    await new Promise(setImmediate);
    let shape: string;
    try {
      const found = collides(pack, model);
      if (!found) continue;
      summaries.set(model.id, collisionSummary(found.collision));
      shape = found.collision
        ? describeCollision(found.collision, true)
        : `None: ${found.without ?? "no shape fits"}`;
    } catch {
      continue; // The check says that the GLB can't be read.
    }
    const names = shapes.get(shape) ?? [];
    names.push(model.name);
    shapes.set(shape, names);
  }
  const groups = [...shapes].toSorted(([, a], [, b]) => b.length - a.length);
  const check = releaseCheck(packId, pack, summaries);
  const changes = check.changes?.collisionChanges ?? [];
  // A single jointed model can have hundreds of independently moving parts.
  const preview = <T>(items: T[], budget: number) => {
    const shown: T[] = [];
    for (const item of items) {
      budget -= JSON.stringify(item).length;
      if (budget < 0) break;
      shown.push(item);
    }
    return shown;
  };
  const shownChanges = preview(changes.slice(0, namedModels), 5000);
  const shownShapes = preview(
    groups.slice(0, 20).map(([shape, models]) => ({
      shape,
      models: models.slice(0, namedModels),
      ...(models.length > namedModels && { moreModels: models.length - namedModels }),
    })),
    8000,
  );
  const moreChanges = changes.length - shownChanges.length;
  const moreShapes = groups.length - shownShapes.length;
  let report: string | undefined;
  if (reportFile && (moreChanges || moreShapes || shownShapes.some((group) => group.moreModels))) {
    report = reportFile();
    const all = { shapes: groups.map(([shape, models]) => ({ shape, models })), changes };
    writeWhole(report, JSON.stringify(all, null, 2));
  }
  const summary = {
    license: pack.license ? describeLicense(pack.license) : null,
    ...(pack.releaseFbx === false && { releaseFbx: false }),
    releaseNotes: pack.releaseNotes?.trim().slice(0, 300) ?? null,
    showcaseScene: scene
      ? {
          sceneId: scene.sceneId,
          name: scene.name,
          files: [scene.glbPath, scene.picturePath, scene.settingsPath],
        }
      : null,
    collision: {
      ...(changes.length && { changes: shownChanges }),
      ...(moreChanges && { moreChanges }),
      shapes: shownShapes,
      ...(moreShapes && { moreShapes }),
      ...(report && { report }),
      change:
        'edit_model { modelId, collision: "box" }, or "convex", "trimesh" or "none"; "auto" goes back to the shape that fits',
    },
  };
  return { check, summary };
}

/** The newest report's path in the pack. */
function latestPackCheckFile(packId: string): string | undefined {
  const directory = path.join(packDir(packId), "checks");
  if (!fs.existsSync(directory)) return undefined;
  const latest = fs
    .readdirSync(directory)
    .filter((name) => /^godot-.*\.json$/.test(name))
    .sort()
    .at(-1);
  return latest && `checks/${latest}`;
}

export function latestPackCheck(packId: string): PackCheckReport | null {
  const latest = latestPackCheckFile(packId);
  return latest ? JSON.parse(fs.readFileSync(fileInPack(packId, latest), "utf8")) : null;
}

// The Releases dialog checks every piece on open and after each pack change, and parsing
// a few hundred GLBs blocked CatKit's main process for up to half a second each time. The
// agent's release tool keeps its own copy. The file stamp covers rewritten revisions.
type RuleInputs = Pick<
  GlbComplexity,
  | "triangles"
  | "bounds"
  | "uniqueMaterials"
  | "untexturedMaterials"
  | "paintedMaterials"
  | "cutoutMaterials"
  | "tilingMaterials"
  | "colorTextures"
>;
export function modelSpots(pack: Pack) {
  const models = new Map(pack.models.map((m) => [m.id, m]));
  const cache = new Map<string, Spot[]>();
  const kits = new Map<string, ReturnType<typeof sceneKit>>();
  function kit(id: string) {
    const model = models.get(id);
    const revision = model && selectedRevision(model);
    if (!revision) throw new Error("No selected GLB for " + id);
    if (!kits.has(id))
      kits.set(
        id,
        sceneKit(parseGlb(readAssetBytes(pack.id, revision.path)).document as GlbDocument),
      );
    return kits.get(id)!;
  }
  const spots: Spots = (id, part) => {
    if (part) {
      const key = id + "/" + part;
      if (!cache.has(key)) cache.set(key, kit(id).part(part).spots);
      return cache.get(key)!;
    }
    const model = models.get(id);
    if (!cache.has(id)) {
      const revision = model && selectedRevision(model);
      try {
        cache.set(id, revision ? fileSpots(pack.id, revision.path) : []);
      } catch {
        cache.set(id, []);
      }
    }
    return cache.get(id)!;
  };
  return Object.assign(spots, { kit });
}
export function sceneFit(pack: Pack, scene: PlaygroundScene, spots: Spots = modelSpots(pack)) {
  const used = new Set(scene.objects.map((o) => o.modelId));
  const tiles = new Map<string, Tile>();
  const errors: string[] = [];
  for (const model of pack.models) {
    if (!model.acceptance?.edges || !used.has(model.id)) continue;
    try {
      const tile = fileTile(pack, model);
      if (tile) tiles.set(model.id, tile);
    } catch {
      errors.push("Cannot read tile edges on " + model.name + ".");
    }
  }
  const revisions = new Map(pack.models.map((model) => [model.id, selectedRevision(model)]));
  const fit = checkFit(
    scene.objects,
    spots,
    new Map(pack.models.map((m) => [m.id, m.name])),
    tiles,
    (x, z) => groundSurfaceHeightAt(scene.terrain, x, z),
    {
      scene,
      read(id) {
        const revision = revisions.get(id);
        return revision && readAssetBytes(pack.id, revision.path);
      },
    },
  );
  return { count: fit.count + errors.length, issues: [...fit.issues, ...errors].slice(0, 12) };
}
const tileCache = new Map<string, Tile>();
function fileTile(pack: Pack, model: PackModel) {
  const revision = selectedRevision(model);
  if (!revision || !model.acceptance?.edges) return;
  const file = fileInPack(pack.id, revision.path);
  const { grid, edges } = model.acceptance;
  const key = JSON.stringify([file, fileStamp(file), grid, edges]);
  let tile = tileCache.get(key);
  if (!tile) {
    tile = glbEdges(fs.readFileSync(file), model.acceptance);
    delete tile.grid;
    tileCache.set(key, tile);
    if (tileCache.size > maxCachedComplexity) tileCache.delete(tileCache.keys().next().value!);
  }
  return tile;
}
export function* matchingTiles(pack: Pack, id: string) {
  const names = new Set(
    Object.values(pack.models.find((m) => m.id === id)?.acceptance?.edges ?? {}),
  );
  for (const model of pack.models) {
    if (
      model.id === id ||
      !Object.values(model.acceptance?.edges ?? {}).some((label) => names.has(label))
    )
      continue;
    const tile = fileTile(pack, model);
    if (tile) yield { name: model.name, tile };
  }
}
const spotCache = new Map<string, Spot[]>();
export function fileSpots(packId: string, relative: string) {
  const file = fileInPack(packId, relative);
  const key = file + "\0" + fileStamp(file);
  let spots = spotCache.get(key);
  if (!spots) {
    spots = glbSpots(fs.readFileSync(file)).spots;
    spotCache.set(key, spots);
    if (spotCache.size > maxCachedComplexity) spotCache.delete(spotCache.keys().next().value!);
  }
  return spots;
}

const complexityCache = new Map<string, RuleInputs>();
const maxCachedComplexity = 2000;

function fileComplexity(packId: string, relative: string): RuleInputs {
  const file = fileInPack(packId, relative);
  const key = `${file}\0${fileStamp(file)}`;
  let complexity = complexityCache.get(key);
  if (!complexity) {
    const {
      triangles,
      bounds,
      uniqueMaterials,
      untexturedMaterials,
      paintedMaterials,
      cutoutMaterials,
      tilingMaterials,
      colorTextures,
    } = inspectGlbComplexity(fs.readFileSync(file));
    complexity = {
      triangles,
      uniqueMaterials,
      untexturedMaterials,
      paintedMaterials,
      cutoutMaterials,
      tilingMaterials,
      colorTextures,
      ...(bounds ? { bounds } : {}),
    };
    complexityCache.set(key, complexity);
    if (complexityCache.size > maxCachedComplexity)
      complexityCache.delete(complexityCache.keys().next().value!);
  }
  return complexity;
}

/**
 * Runs the store ZIP's checks, adds each piece's pack-rule results as warnings and
 * compares the pieces with the last release and the latest Godot check.
 */
export function releaseCheck(
  packId: string,
  pack = getPack(packId),
  summaries?: ReadonlyMap<string, string>,
): ReleaseCheck {
  const history = pack.releaseHistory ?? [];
  const { pieces: planned, issues } = planStorePack(pack);
  const scene = showcaseScene(pack);
  if (scene) {
    const fit = sceneFit(pack, scene);
    for (const text of fit.issues)
      issues.push({ area: "scene", warning: true, text, message: scene.name + " — " + text });
    if (fit.count > fit.issues.length) {
      const text = fit.count - fit.issues.length + " more spot warnings.";
      issues.push({ area: "scene", warning: true, text, message: text });
    }
  }
  const changes = releaseChanges(
    planned.map(({ modelId, name, revisionId }) => ({
      modelId,
      name,
      revisionId,
      collisionSummary: summaries?.get(modelId),
    })),
    history,
  );
  const deliverables = pack.models.filter(
    (model) => (model.role ?? "deliverable") === "deliverable",
  );
  for (const model of deliverables) {
    const revision = selectedRevision(model);
    if (!revision) continue;
    try {
      const check = checkModelRules(
        model,
        fileComplexity(packId, revision.path),
        effectiveTriangleBudget(pack, model),
        pack.noTextures,
      );
      for (const rule of check.rules)
        if (rule.status !== "pass") {
          const text = `${rule.label}: ${rule.detail}`;
          issues.push({
            modelId: model.id,
            area: "piece",
            text,
            message: `${model.name}: ${text}`,
            warning: true,
            rule: rule.rule,
            group: `${rule.label}: ${rule.shared ?? rule.detail}`,
          });
        }
    } catch (cause) {
      const text = `The GLB could not be read: ${cause instanceof Error ? cause.message : String(cause)}`;
      issues.push({ modelId: model.id, area: "piece", text, message: `${model.name}: ${text}` });
    }
  }
  const report = latestPackCheck(packId);
  const current = new Map(planned.map((piece) => [piece.modelId, piece.revisionId]));
  return {
    version: nextReleaseVersion(history),
    pieces: deliverables.map((model) => {
      const revision = selectedRevision(model);
      const change = changes?.added.includes(model.id)
        ? "new"
        : changes?.updated.includes(model.id)
          ? "updated"
          : undefined;
      return {
        modelId: model.id,
        name: model.name,
        status: model.status,
        ...(revision
          ? {
              revisionId: revision.id,
              versionNumber: model.revisions.indexOf(revision) + 1,
              revisionNote: revision.note,
            }
          : {}),
        ...(change ? { change } : {}),
      };
    }),
    issues,
    changes,
    removed: changes?.removed ?? [],
    godot: report && {
      checkedAt: report.checkedAt,
      report: latestPackCheckFile(packId)!,
      checked: report.pieces.length,
      failing: report.pieces
        .filter((piece) => piece.status === "fail" && current.has(piece.modelId))
        .map(({ modelId, name, issues, importErrors }) => {
          // Failures come before warnings; Godot's own errors say what an import error was.
          const why = [...issues.slice(0, 3), ...importErrors.slice(0, 2)];
          const more = issues.length + importErrors.length - why.length;
          return {
            modelId,
            name,
            why: why.map((reason) => (reason.length > 300 ? `${reason.slice(0, 299)}…` : reason)),
            ...(more && { more }),
          };
        }),
      changed: planned
        .filter(
          (piece) =>
            report.pieces.find((checked) => checked.modelId === piece.modelId)?.revisionId !==
            piece.revisionId,
        )
        .map((piece) => piece.name),
    },
    savedFiles: history.map(({ path: saved }) => saved !== undefined && fs.existsSync(saved)),
  };
}

/**
 * Checks every deliverable and reads the store ZIP's files. Throws every problem at once,
 * before anything is written. The FBX copies and the previews have to be there. The renderer
 * assembles the showcase scene's GLB, since the terrain is built there, and draws it.
 * A `wip` build skips the problems of single pieces and lists them in the ZIP.
 * `pack` is the pack as it was when the build began: versions never change, so others can
 * go on working on it.
 */
export async function prepareStorePack(
  packId: string,
  showcase: Showcase | undefined,
  version = "1.0",
  { pack = getPack(packId), wip, only }: BuildChoice & { pack?: Pack } = {},
): Promise<{ files: StoreFiles; pieces: StorePiece[] }> {
  const { pieces, scene, issues, leftOut } = planBuild(pack, version, { wip, only });
  if (showcase) await checkShowcase(showcase);
  return {
    pieces,
    files: storePackFiles(
      pack,
      packDir(packId),
      pieces,
      scene && showcase && { scene, showcase },
      version,
      {
        wip: wip
          ? issues.filter((issue) => !issue.warning).map((issue) => issue.message)
          : undefined,
        leftOut,
      },
    ),
  };
}

async function checkShowcase({ glb, picture }: Showcase): Promise<void> {
  const { issues } = await validateBytes(glb, { format: "glb", maxIssues: 0 });
  // What makes the file unusable. A flaw in a model's own data, such as a tangent of no length,
  // is in that model's checks and stops nothing.
  const first = issues.messages.find(
    ({ severity, code }) =>
      severity === 0 && /^(GLB_|INVALID_|UNRESOLVED_|TYPE_MISMATCH)/.test(code),
  );
  if (first)
    throw new Error(`Invalid showcase scene GLB at ${first.pointer ?? "/"}: ${first.message}`);
  if (picture[0] !== 0x89 || picture[1] !== 0x50)
    throw new Error("The showcase scene could not be drawn.");
}

/** What a build of this version holds; throws every problem at once. */
export function planBuild(pack: Pack, version: string, choice: BuildChoice) {
  if (!validReleaseVersion(version))
    throw new Error("Use a version of dotted numbers, such as 1.0 or 1.2.1.");
  const { errors, ...plan } = planStorePack(pack, choice);
  if (errors.length || !(plan.scene || choice.only)) throw new Error(errors.join("\n"));
  return plan;
}

/** Whether a model's version has the FBX copy that converting it now would give. */
export const hasFbxCopy = (packId: string, glb: string): Promise<boolean> =>
  hasCurrentFbx(fileInPack(packId, glb));

/** Makes the FBX copy a release holds of a model's version, unless the one beside it is current. */
export async function keepFbxCopy(packId: string, glb: string): Promise<void> {
  if (await hasFbxCopy(packId, glb)) return;
  await writeFbxBatch(packId, [glb]);
}

/** Amortize startup, but hand Blender back between groups even for a very large pack. */
export const fbxBatchSize = 4;

export async function writeFbxBatch(
  packId: string,
  glbs: string[],
  signal?: AbortSignal,
): Promise<void> {
  const sources = glbs.map((glb) => projectFile(packDir(packId), glb));
  await convertFbxBatch(
    sources,
    (index, bytes, fbx, blender) => {
      const glb = glbs[index]!;
      saveWithFiles(
        packId,
        [
          [fbxCopyPath(glb), fbx],
          [fbxRecordPath(glb), fbxRecord(bytes, fbx, blender)],
        ],
        () => {},
        withPackLock,
      );
    },
    signal,
  );
}

export async function missingFbxCopies(packId: string, pieces: StorePiece[], rebuild = false) {
  const missing: Array<{ name: string; glb: string }> = [];
  for (const { name, files } of pieces) {
    if (!files.some((file) => file.kind === "fbx")) continue;
    const glb = files.find((file) => file.kind === "glb")!.sourcePath;
    if (rebuild || !(await hasFbxCopy(packId, glb))) missing.push({ name, glb });
  }
  return missing;
}

/** Makes the FBX copies these pieces need; throws every failure at once. */
export async function makeFbxCopies(
  packId: string,
  pieces: StorePiece[],
  onProgress: (progress: ReleaseProgress) => Promise<void>,
): Promise<void> {
  const errors: string[] = [];
  const missing = await missingFbxCopies(packId, pieces);
  for (let index = 0; index < missing.length; index += fbxBatchSize) {
    const group = missing.slice(index, index + fbxBatchSize);
    const names = group.map(({ name }) => name).join(", ");
    await onProgress({ label: `Converting ${names} to FBX`, done: index, total: missing.length });
    try {
      await writeFbxBatch(
        packId,
        group.map(({ glb }) => glb),
      );
    } catch (cause) {
      // Isolate a bad model or a Blender crash so the dialog can list all failures.
      for (const { name, glb } of group) {
        try {
          if (group.length === 1) throw cause;
          await keepFbxCopy(packId, glb);
        } catch (error) {
          errors.push(
            `${name} has no FBX: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
}

/**
 * Records a written store ZIP in History. Building a version again replaces its
 * entry, so History keeps one entry per version.
 */
export function recordRelease(
  packId: string,
  version: string,
  destination: string,
  files: StoreFiles,
  pieces: StorePiece[],
  zip: Digest = digestOf(destination),
): Pack {
  return mutatePack(packId, () => {
    const pack = getPack(packId);
    const release: StoreRelease = {
      version,
      createdAt: now(),
      fileName: path.basename(destination),
      path: destination,
      ...zip,
      pieces: pieces.map((piece) => {
        const model = pack.models.find((item) => item.id === piece.modelId);
        const glb = piece.files.find((file) => file.kind === "glb")!;
        return {
          modelId: piece.modelId,
          name: piece.name,
          revisionId: piece.revisionId,
          versionNumber:
            (model?.revisions.findIndex((item) => item.id === piece.revisionId) ?? 0) + 1,
          revisionNote: piece.revisionNote,
          collisionSummary: collisionSummary(piece.collision),
          sha256: files[glb.path]!.sha256,
        };
      }),
    };
    pack.releaseHistory = [
      ...(pack.releaseHistory ?? []).filter((item) => item.version !== version),
      release,
    ];
    return writePack(pack);
  });
}

/** A History entry's ZIP, if it is still where it was saved. */
export function releaseFile(packId: string, sha256: string): string | null {
  const release = getPack(packId).releaseHistory?.find((item) => item.sha256 === sha256);
  return release?.path && fs.existsSync(release.path) ? release.path : null;
}

export function ensureSamplePack(fixtureRoot: string): void {
  const sampleStyle =
    "Soft low-poly forms, warm wood, muted stone, readable silhouettes, and playful proportions. Keep details broad enough to read at game scale.";
  const { packs, unreadable } = scanPacks();
  // An intentionally empty library stays empty on the next launch.
  if (packs.length || unreadable.length || fs.existsSync(path.join(root(), "deleted-packs")))
    return;
  const pack = createPack("Fantasy town study", true);
  updatePack(pack.id, { styleNotes: sampleStyle });
  for (const fixture of sampleFixtures) addFixture(pack.id, fixture.file, fixtureRoot);
  mutatePack(pack.id, () => {
    const current = getPack(pack.id);
    const positions: Array<[number, number, number]> = [
      [-2.2, 0, 0.7],
      [0, 0, 0],
      [2, 0, 0],
      [3.2, 0, -1.1],
    ];
    current.scenes[0]!.objects = current.models.map((model, index) => ({
      id: id(),
      modelId: model.id,
      position: positions[index]!,
      rotation: [0, 0, 0],
      scale: 1,
    }));
    writePack(current);
  });
}

export function readEffects(packId: string, set: string, version?: string): EffectSet {
  const { set: name } = effectEditSchema.parse({ set, restore: version });
  const v = version ?? getPack(packId).effectSets?.find((s) => s.name === name)?.version;
  if (!v || !/^[a-f0-9]{16}$/.test(v)) throw new Error("Unknown effect set " + name);
  return effectSetSchema.parse(
    JSON.parse(
      fs.readFileSync(fileInPack(packId, `effects/versions/${name}/${v}.fx.json`), "utf8"),
    ),
  );
}

export function saveEffects(packId: string, input: unknown) {
  const edit = effectEditSchema.parse(input);
  return mutatePack(packId, () => {
    const pack = getPack(packId),
      sets = (pack.effectSets ??= []);
    const current = sets.find((s) => s.name === edit.set);
    const previous = current?.version;
    const table: EffectSet =
      current || edit.restore
        ? readEffects(packId, edit.set, edit.restore)
        : { format: EFFECTS_FORMAT, version: 1, kinds: {}, effects: {} };
    for (const key of ["effects", "kinds"] as const) {
      for (const name of edit.remove?.[key] ?? []) {
        if (!Object.hasOwn(table[key], name)) throw new Error("Unknown row " + name);
        delete table[key][name];
      }
      Object.assign(table[key], edit[key]);
    }
    for (const scene of pack.scenes)
      for (const row of scene.effects ?? [])
        if (row.set === edit.set && !Object.hasOwn(table.effects, row.effect))
          throw new Error(row.effect + " is used in " + scene.name);
    const bytes = Buffer.from(effectText(effectSetSchema.parse(table)));
    const version = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const saved = { name: edit.set, version, effects: Object.keys(table.effects) };
    if (current?.version !== version) {
      writeAsset(packId, `effects/versions/${edit.set}/${version}.fx.json`, bytes);
      writeAsset(packId, `effects/${edit.set}.fx.json`, bytes);
      if (current) {
        delete current.reviews;
        Object.assign(current, saved);
      } else sets.push(saved);
      writePack(pack);
    }
    return {
      set: edit.set,
      version,
      previous,
      effects: saved.effects.length,
      kinds: Object.keys(table.kinds).length,
    };
  });
}

export function recordEffectReview(
  packId: string,
  set: string,
  version: string,
  verdicts: { model: string; verdict: "ready" | "revise"; defects: string[] }[],
) {
  return mutatePack(packId, () => {
    const pack = getPack(packId),
      entry = pack.effectSets?.find((s) => s.name === set);
    if (!entry || entry.version !== version)
      throw new Error("The effect set changed. Review it again.");
    for (const v of verdicts) {
      if (!entry.effects.includes(v.model)) throw new Error("Unknown effect " + v.model);
      if ((v.verdict === "ready") === !!v.defects.length)
        throw new Error("Give defects for revise only.");
      (entry.reviews ??= {})[v.model] = { verdict: v.verdict, defects: v.defects };
    }
    writePack(pack);
    return { set, version, reviewed: verdicts.length };
  });
}
