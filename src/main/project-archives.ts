import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { documentPagePath, documentTextPath } from "../shared/documents.ts";
import { changePack, checkPackFile } from "./library-format.ts";
import { sweepTemporary, temporaryFolder } from "./temporary.ts";
import { isModuleName, modulePathPattern, type Pack } from "../shared/pack.ts";
import { normalizeModelFolder } from "../shared/project-exports.ts";
import { projectPaletteSchema } from "../shared/project-palette.ts";
import { environmentSchema, terrainSchema, waterSchema } from "../shared/scene-environment.ts";
import { postprocessingSchema } from "../shared/scene-postprocessing.ts";
import { sceneEffectSchema, effectEditSchema, effectName } from "../shared/effects.ts";
import { sceneParticlesSchema } from "../shared/scene-particles.ts";
import { sceneLightsSchema } from "../shared/scene-lights.ts";
import { sceneGroupsSchema } from "../shared/scene-groups.ts";
import { instanceColorsSchema } from "../shared/instance-colors.ts";
import { holdsKeys, unusableName } from "../shared/portable-path.ts";
import { CatkitError } from "../shared/errors.ts";
import { hdriPathPattern } from "../shared/hdri.ts";
import { packNoteInputSchema } from "../shared/pack-notes.ts";
import { checkModelFile } from "./glb-check.ts";
import { isStaged } from "./whole-file.ts";
import { digestOf, openZip, writeZip, type Digest, type ZipEntry } from "./zip.ts";

const BACKUP_MANIFEST = "catkit-backup.json";
/**
 * What a backup may make CatKit hold in memory: the list of files, and the two JSON files it
 * reads whole. The models and pictures have no limit but the disk.
 */
const MAX_FILES = 1_000_000;
const MAX_JSON_BYTES = 256 * 1024 * 1024;
/** Left free on the disk a backup is restored to. */
const SPARE_BYTES = 512 * 1024 * 1024;
/** How often work on many files says how far it is. */
const REPORT_MS = 250;

export interface ArchiveRun {
  /** Stops the work, which then leaves nothing behind. */
  signal?: AbortSignal | undefined;
  /** Replaces the file if there is one by the end. Without it, that file stays. */
  overwrite?: boolean | undefined;
  onProgress?: ((done: number, total: number) => void) | undefined;
}

/** Says how far `total` files are, a few times a second. */
export function progressOf({ onProgress }: ArchiveRun, total: number): () => void {
  let done = 0;
  let last = 0;
  return () => {
    done += 1;
    if (!onProgress || (done < total && Date.now() - last < REPORT_MS)) return;
    last = Date.now();
    onProgress(done, total);
  };
}

type BackupManifest = {
  format: "catkit-project-backup";
  version: 1;
  createdAt: string;
  files: Array<{ path: string; bytes: number; sha256: string }>;
};

export function safeArchivePath(value: string): string {
  if (
    !value ||
    value.length > 1024 ||
    value.split("/").some((part) => unusableName(part) !== undefined)
  )
    throw new Error(`Unsafe archive path: ${value}`);
  return value;
}

/** Prevent archived metadata from reading a symlink outside the project directory. */
export function projectFile(directory: string, relative: string): string {
  safeArchivePath(relative);
  const root = fs.realpathSync(directory);
  const target = fs.realpathSync(path.join(root, relative));
  const location = path.relative(root, target);
  if (
    !location ||
    location === ".." ||
    location.startsWith(`..${path.sep}`) ||
    path.isAbsolute(location) ||
    !fs.statSync(target).isFile()
  )
    throw new Error(`File is outside the project: ${relative}`);
  return target;
}

function sanitizedPack(pack: Pack): Pack {
  const copy = structuredClone(pack);
  const threads = (copy as Pack & { threads?: Array<{ sessionId?: string | null }> }).threads;
  for (const thread of threads ?? []) thread.sessionId = null;
  // Where a release was saved names folders of the computer it was made on.
  for (const release of copy.releaseHistory ?? []) delete release.path;
  return copy;
}

/** Text without this computer's folders, such as an error that names a file in your home folder. */
function withoutFolders(text: string): string {
  const flags = process.platform === "win32" ? "gi" : "g";
  for (const [folder, stand] of [
    [process.env.CATKIT_DATA_DIR, "…"],
    [os.homedir(), "~"],
  ] as const) {
    const parts = folder?.split(/[\\/]+/).filter(Boolean) ?? [];
    if (!parts.length) continue;
    const start = /^[\\/]/.test(folder!) ? "[\\\\/]+" : "";
    const spelled = start + parts.map((part) => RegExp.escape(part)).join("[\\\\/]+");
    text = text.replace(new RegExp(`(?<![\\w.~-])${spelled}(?![\\w-])`, flags), stand);
  }
  return text;
}

const portableJson = (value: unknown) =>
  JSON.stringify(value, (_key, item) => (typeof item === "string" ? withoutFolders(item) : item));

/** Records whose text can name this computer's folders: check reports and conversations. */
const recordName = /^(?:checks|chat-memory)\/.+\.jsonl?$/;

function portableRecord(file: string): Buffer {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const portable = (text: string) => {
    try {
      return text && portableJson(JSON.parse(text));
    } catch {
      return undefined;
    }
  };
  // A report is one value over several lines, a conversation's journal one value a line.
  const whole = file.endsWith(".json") ? portable(lines.join("\n")) : undefined;
  return Buffer.from(whole ?? lines.map((line) => portable(line) ?? line).join("\n"));
}

function scanFiles(directory: string, prefix = "", files = new Set<string>()): Set<string> {
  for (const entry of fs.readdirSync(path.join(directory, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (holdsKeys(entry.name) || isStaged(entry.name)) continue;
    safeArchivePath(relative);
    if (entry.isSymbolicLink()) throw new Error(`Project contains a symlink: ${relative}`);
    if (entry.isDirectory()) scanFiles(directory, relative, files);
    else if (entry.isFile()) files.add(relative);
  }
  return files;
}

/** Includes all project files, including orphaned artifacts referenced by old chat messages. */
export async function writeProjectBackup(
  pack: Pack,
  directory: string,
  destination: string,
  run: ArchiveRun = {},
): Promise<void> {
  const source = path.resolve(directory);
  const output = path.resolve(destination);
  const location = path.relative(source, output);
  if (
    !location ||
    (!path.isAbsolute(location) && location !== ".." && !location.startsWith(`..${path.sep}`))
  )
    throw new Error("Save the backup outside the project data folder.");
  const found = scanFiles(directory);
  found.delete(BACKUP_MANIFEST);
  found.add("pack.json");
  if (found.size + 1 > MAX_FILES)
    throw new Error(`This pack has ${found.size} files. A backup holds up to ${MAX_FILES}.`);
  const portablePack = sanitizedPack(pack);
  checkPack(portablePack, found, "This pack can't be backed up.");
  const files: BackupManifest["files"] = [];
  const report = progressOf(run, found.size);
  await writeZip(
    destination,
    async (zip) => {
      const add = async (name: string, contents: Uint8Array | string) => {
        files.push({ path: name, ...(await zip.add(name, contents)) });
        report();
      };
      for (const name of found) {
        if (name === "pack.json") continue;
        const file = path.join(directory, name);
        try {
          await add(name, recordName.test(name) ? portableRecord(file) : file);
        } catch (cause) {
          // Another conversation may be working: its turn's open record goes when the turn ends.
          if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
          found.delete(name);
          checkPack(portablePack, found, "This pack can't be backed up.");
        }
      }
      const manifest = Buffer.from(portableJson(portablePack));
      if (manifest.length > MAX_JSON_BYTES)
        throw new Error("This pack's own file, pack.json, is too large to back up.");
      await add("pack.json", manifest);
      const list: BackupManifest = {
        format: "catkit-project-backup",
        version: 1,
        createdAt: new Date().toISOString(),
        files,
      };
      await zip.add(BACKUP_MANIFEST, Buffer.from(JSON.stringify(list)));
    },
    { signal: run.signal, overwrite: run.overwrite },
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validVector(value: unknown, length: number): boolean {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((part) => typeof part === "number" && Number.isFinite(part))
  );
}

const isId = (value: unknown) => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
/** IDs end up in file names, so even one that is only looked up now must be safe there. */
const isName = (value: unknown) =>
  typeof value === "string" && /^[\w-]{1,100}$/.test(value) && unusableName(value) === undefined;
const optional = (value: unknown, check: (value: unknown) => boolean) =>
  value === undefined || value === null || check(value);

/** Refuses a pack CatKit can't hold, naming the files it lacks. */
function checkPack(value: unknown, available: Set<string>, problem: string): asserts value is Pack {
  const missing: string[] = [];
  if (validPack(value, available, missing)) return;
  if (missing.length)
    throw new Error(
      `${problem} Files it refers to are missing or have unsafe names: ${missing
        .slice(0, 5)
        .map((file) => file.slice(0, 200))
        .join(", ")}.`,
    );
  throw new Error(`${problem} Its pack.json holds something CatKit can't read.`);
}

function validPack(value: unknown, available: Set<string>, missing: string[]): value is Pack {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const pack = value as Partial<Pack>;
  if (
    !(
      pack.schemaVersion === 1 &&
      isId(pack.id) &&
      typeof pack.name === "string" &&
      Array.isArray(pack.models) &&
      Array.isArray(pack.scenes) &&
      Array.isArray(pack.captures) &&
      Array.isArray(pack.references)
    )
  )
    return false;
  /** Saving a picture of a model, or removing a map, changes files named after these paths. */
  const file = (pathValue: unknown, kind = /./) => {
    if (typeof pathValue !== "string") return false;
    try {
      if (available.has(safeArchivePath(pathValue)) && kind.test(pathValue)) return true;
    } catch {
      // Named below like any other file that isn't there.
    }
    missing.push(pathValue);
    return false;
  };
  const reference = (item: unknown) =>
    record(item) &&
    isId(item.id) &&
    typeof item.name === "string" &&
    typeof item.note === "string" &&
    file(item.path);
  const chatEntry = (item: unknown) =>
    record(item) &&
    typeof item.id === "string" &&
    (item.role === "user" || item.role === "assistant") &&
    typeof item.text === "string" &&
    typeof item.createdAt === "string";
  const files = (paths: unknown[]) => paths.every((item) => file(item));
  if (!pack.references.every(reference) || !files(pack.captures)) return false;
  const document = (item: unknown) =>
    record(item) &&
    isId(item.id) &&
    typeof item.name === "string" &&
    typeof item.note === "string" &&
    (item.kind === "markdown" || item.kind === "pdf") &&
    Number.isInteger(item.pageCount) &&
    (item.pageCount as number) >= 1 &&
    file(item.path) &&
    file(documentTextPath(item.id as string)) &&
    (item.kind !== "pdf" ||
      Array.from({ length: item.pageCount as number }).every((_, index) =>
        file(documentPagePath(item.id as string, index + 1)),
      ));
  if (
    pack.documents !== undefined &&
    !(Array.isArray(pack.documents) && pack.documents.every(document))
  )
    return false;
  if (
    pack.annotations !== undefined &&
    !(Array.isArray(pack.annotations) && files(pack.annotations))
  )
    return false;
  if (
    pack.films !== undefined &&
    !(
      Array.isArray(pack.films) &&
      pack.films.every((film: unknown) => record(film) && file(film.path))
    )
  )
    return false;
  if (pack.chatImages !== undefined && !(Array.isArray(pack.chatImages) && files(pack.chatImages)))
    return false;
  if (
    !pack.models.every(
      (item) =>
        record(item) &&
        isId(item.id) &&
        typeof item.name === "string" &&
        typeof item.brief === "string" &&
        Array.isArray(item.tags) &&
        item.tags.every((tag: unknown) => typeof tag === "string") &&
        ["planned", "in-progress", "ready"].includes(String(item.status)) &&
        (item.role === undefined || item.role === "deliverable" || item.role === "scene-support") &&
        (item.folder === undefined ||
          (typeof item.folder === "string" &&
            (() => {
              try {
                return normalizeModelFolder(item.folder) === item.folder;
              } catch {
                return false;
              }
            })())) &&
        Array.isArray(item.revisions) &&
        Array.isArray(item.references) &&
        item.references.every(reference) &&
        item.revisions.every(
          (revision: unknown) =>
            record(revision) &&
            isId(revision.id) &&
            optional(revision.parentRevisionId, isId) &&
            optional(revision.paletteId, isName) &&
            optional(revision.threadId, isName) &&
            optional(revision.turnId, isName) &&
            optional(revision.jobId, isName) &&
            (revision.referenceIds === undefined ||
              (Array.isArray(revision.referenceIds) && revision.referenceIds.every(isName))) &&
            typeof revision.note === "string" &&
            typeof revision.source === "string" &&
            file(revision.path, /^models\/.+\.glb$/) &&
            (revision.scriptPath === undefined || file(revision.scriptPath, /\.py$/)) &&
            (revision.blendPath === undefined || file(revision.blendPath, /\.blend$/)) &&
            (revision.voxPath === undefined || file(revision.voxPath, /\.vox$/)) &&
            (revision.modules === undefined ||
              (record(revision.modules) &&
                Object.entries(revision.modules).every(
                  ([name, item]) => isModuleName(name) && file(item, modulePathPattern(name)),
                ))),
        ) &&
        (item.selectedRevisionId === null ||
          (typeof item.selectedRevisionId === "string" &&
            item.revisions.some(
              (revision: unknown) => record(revision) && revision.id === item.selectedRevisionId,
            ))),
    )
  )
    return false;
  const modelIds = new Set<unknown>(pack.models.map((model) => model.id));
  if (
    !pack.scenes.length ||
    !pack.scenes.every(
      (scene) =>
        record(scene) &&
        isId(scene.id) &&
        typeof scene.name === "string" &&
        ["cream", "sky", "slate"].includes(String(scene.background)) &&
        ["plain", "grid", "none"].includes(String(scene.ground)) &&
        ["studio", "warm", "dusk"].includes(String(scene.lighting)) &&
        validVector(scene.camera, 3) &&
        Array.isArray(scene.objects) &&
        scene.objects.every(
          (object: unknown) =>
            record(object) &&
            isName(object.id) &&
            modelIds.has(object.modelId) &&
            validVector(object.position, 3) &&
            validVector(object.rotation, 3) &&
            typeof object.scale === "number" &&
            Number.isFinite(object.scale) &&
            (object.colors === undefined ||
              instanceColorsSchema.safeParse(object.colors).success) &&
            optional(object.groupId, isName),
        ) &&
        (scene.groups === undefined ||
          (sceneGroupsSchema.safeParse(scene.groups).success &&
            scene.groups.every((group) => isName(group.id)))) &&
        (scene.environment === undefined ||
          (environmentSchema.safeParse(scene.environment).success &&
            (!scene.environment.hdri ||
              (Array.isArray(pack.hdris) &&
                pack.hdris.some((item) => item.path === scene.environment!.hdri!.path))))) &&
        (scene.terrain === undefined || terrainSchema.safeParse(scene.terrain).success) &&
        (scene.water === undefined || waterSchema.safeParse(scene.water).success) &&
        (scene.postprocessing === undefined ||
          postprocessingSchema.safeParse(scene.postprocessing).success) &&
        (scene.effects === undefined ||
          sceneEffectSchema.array().safeParse(scene.effects).success) &&
        (scene.particles === undefined ||
          sceneParticlesSchema.safeParse(scene.particles).success) &&
        (scene.lights === undefined || sceneLightsSchema.safeParse(scene.lights).success),
    )
  )
    return false;
  if (
    pack.hdris !== undefined &&
    !(
      Array.isArray(pack.hdris) &&
      pack.hdris.every(
        (item) =>
          record(item) &&
          typeof item.name === "string" &&
          hdriPathPattern.test(String(item.path)) &&
          file(item.path) &&
          file(item.previewPath, /^environments\/.+\.png$/),
      )
    )
  )
    return false;
  if (
    pack.palettes !== undefined &&
    (!Array.isArray(pack.palettes) ||
      !pack.palettes.every(
        (palette) => projectPaletteSchema.safeParse(palette).success && isName(palette.id),
      ))
  )
    return false;
  if (
    pack.threads !== undefined &&
    (!Array.isArray(pack.threads) ||
      !pack.threads.every(
        (thread) =>
          record(thread) &&
          isId(thread.id) &&
          typeof thread.title === "string" &&
          record(thread.scope) &&
          ["pack", "model", "scene"].includes(String(thread.scope.kind)) &&
          (thread.scope.kind === "pack" || isId(thread.scope.itemId)) &&
          Array.isArray(thread.chat) &&
          thread.chat.every(chatEntry) &&
          (thread.sessionId === null || typeof thread.sessionId === "string"),
      ))
  )
    return false;
  if (
    pack.modules !== undefined &&
    (!Array.isArray(pack.modules) ||
      !pack.modules.every(
        (module) =>
          record(module) &&
          typeof module.name === "string" &&
          isModuleName(module.name) &&
          file(module.path, modulePathPattern(module.name)),
      ))
  )
    return false;
  if (
    pack.effectSets !== undefined &&
    (!Array.isArray(pack.effectSets) ||
      !pack.effectSets.every(
        (s) =>
          record(s) &&
          effectEditSchema.shape.set.safeParse(s.name).success &&
          typeof s.version === "string" &&
          /^[a-f0-9]{16}$/.test(s.version) &&
          effectName.array().safeParse(s.effects).success &&
          file(`effects/versions/${s.name}/${s.version}.fx.json`),
      ))
  )
    return false;
  if (pack.license !== undefined && typeof pack.license !== "string") return false;
  if (pack.releaseFbx !== undefined && typeof pack.releaseFbx !== "boolean") return false;
  if (pack.keepPartNames !== undefined && typeof pack.keepPartNames !== "boolean") return false;
  if (pack.releaseNotes !== undefined && typeof pack.releaseNotes !== "string") return false;
  if (!optional(pack.showcaseSceneId, isId) || !optional(pack.activeThreadId, isId)) return false;
  for (const named of [pack.captureNames, pack.captureScenes])
    if (
      named !== undefined &&
      !(record(named) && Object.values(named).every((item) => typeof item === "string"))
    )
      return false;
  if (!Object.values(pack.captureScenes ?? {}).every(isId)) return false;
  if (
    pack.notes !== undefined &&
    !(
      Array.isArray(pack.notes) &&
      pack.notes.every(
        (note) =>
          packNoteInputSchema.safeParse(note).success &&
          isId(note.id) &&
          typeof note.updatedAt === "string",
      )
    )
  )
    return false;
  if (
    pack.releaseHistory !== undefined &&
    (!Array.isArray(pack.releaseHistory) ||
      !pack.releaseHistory.every(
        (release) =>
          record(release) &&
          typeof release.version === "string" &&
          typeof release.createdAt === "string" &&
          typeof release.fileName === "string" &&
          (release.path === undefined || typeof release.path === "string") &&
          typeof release.bytes === "number" &&
          typeof release.sha256 === "string" &&
          Array.isArray(release.pieces) &&
          release.pieces.every(
            (piece: unknown) =>
              record(piece) &&
              isId(piece.modelId) &&
              typeof piece.name === "string" &&
              isId(piece.revisionId),
          ),
      ))
  )
    return false;
  return true;
}

function readManifest(value: unknown): BackupManifest {
  const manifest = value as BackupManifest | null;
  if (manifest?.format !== "catkit-project-backup") throw new Error("Not a CatKit project backup.");
  if (typeof manifest.version === "number" && manifest.version > 1)
    throw new CatkitError(
      "missing",
      `This backup was made by a newer CatKit (format ${manifest.version}; this one reads 1).`,
      "Update CatKit, then restore it again.",
    );
  if (manifest.version !== 1 || !Array.isArray(manifest.files))
    throw new Error("Unsupported CatKit backup format.");
  return manifest;
}

/** The backup's files by path, once every name in it is safe, listed once and not a folder too. */
function checkedEntries(entries: ZipEntry[]): Map<string, ZipEntry> {
  const byName = new Map<string, ZipEntry>();
  // Windows and macOS keep names that differ only in case, or in how an accent is written, as one.
  const portable = new Set<string>();
  const fold = (name: string) => name.normalize("NFC").toLowerCase();
  for (const entry of entries) {
    safeArchivePath(entry.name);
    if (portable.has(fold(entry.name))) throw new Error(`Duplicate archive path: ${entry.name}`);
    portable.add(fold(entry.name));
    byName.set(entry.name, entry);
  }
  for (const { name } of entries)
    for (let at = name.lastIndexOf("/"); at > 0; at = name.lastIndexOf("/", at - 1))
      if (portable.has(fold(name.slice(0, at))))
        throw new Error(`Duplicate archive path: ${name.slice(0, at)}`);
  return byName;
}

function checkSpace(directory: string, bytes: number, files: number): void {
  const { bavail, bsize } = fs.statfsSync(directory);
  const free = bavail * bsize;
  // Small files take whole blocks.
  const needed = bytes + files * bsize;
  const size = (amount: number) =>
    `${(amount / 1e9).toLocaleString("en", { maximumFractionDigits: 1 })} GB`;
  if (needed + SPARE_BYTES > free)
    throw new CatkitError(
      "bad_input",
      `This backup unpacks to ${size(needed)}, and the disk with your library has ${size(free)} free.`,
      "Free some space on that disk, then restore it again.",
    );
}

/**
 * Unpacks a backup beside the library's packs, checks every file against the backup's own
 * list on the way, and only then gives the pack its place under a new ID. The names, sizes
 * and the pack's own file are checked before anything is written, and no more is ever
 * written than the backup said it holds and the disk has room for.
 */
export async function restoreProjectBackup(
  archivePath: string,
  packsDirectory: string,
  run: ArchiveRun = {},
): Promise<Pack> {
  const zip = openZip(archivePath, { files: MAX_FILES, directoryBytes: MAX_JSON_BYTES });
  let temporary: string | undefined;
  try {
    const entries = checkedEntries(zip.entries);
    const readJson = (name: string): { value: unknown; bytes: Buffer } | undefined => {
      const entry = entries.get(name);
      if (!entry) return undefined;
      const bytes = zip.read(entry, MAX_JSON_BYTES);
      return { value: JSON.parse(bytes.toString("utf8")), bytes };
    };
    const list = readJson(BACKUP_MANIFEST);
    if (!list) throw new Error("Not a CatKit project backup.");
    const manifest = readManifest(list.value);
    const expected = new Map<string, Digest>();
    let total = 0;
    for (const item of manifest.files) {
      if (
        !item ||
        typeof item.path !== "string" ||
        !Number.isSafeInteger(item.bytes) ||
        typeof item.sha256 !== "string"
      )
        throw new Error("Invalid backup manifest entry.");
      safeArchivePath(item.path);
      if (expected.has(item.path) || item.path === BACKUP_MANIFEST)
        throw new Error(`Duplicate backup manifest path: ${item.path}`);
      if (entries.get(item.path)?.bytes !== item.bytes)
        throw new Error(`Backup checksum mismatch: ${item.path}`);
      expected.set(item.path, item);
      total += item.bytes;
    }
    if (expected.size !== entries.size - 1) throw new Error("Backup contains unlisted files.");
    const matches = (name: string, { bytes, sha256 }: Digest) => {
      const wanted = expected.get(name)!;
      if (bytes !== wanted.bytes || sha256 !== wanted.sha256)
        throw new Error(`Backup checksum mismatch: ${name}`);
    };

    const packed = readJson("pack.json");
    if (!packed) throw new Error("Backup has no project manifest.");
    matches("pack.json", digestOf(packed.bytes));
    checkPackFile(packed.value, path.join(archivePath, "pack.json"));
    checkPack(packed.value, new Set(expected.keys()), "This backup can't be restored.");
    const pack = sanitizedPack(packed.value);
    const oldId = pack.id;
    do pack.id = crypto.randomUUID();
    while (fs.existsSync(path.join(packsDirectory, pack.id)));
    for (const thread of pack.threads ?? []) if (thread.id === oldId) thread.id = pack.id;
    if (pack.activeThreadId === oldId) pack.activeThreadId = pack.id;
    pack.updatedAt = new Date().toISOString();

    fs.mkdirSync(packsDirectory, { recursive: true });
    sweepTemporary(packsDirectory);
    checkSpace(packsDirectory, total, entries.size);
    const modelFiles = new Set(
      pack.models.flatMap((model) => model.revisions.map((revision) => revision.path)),
    );
    const staged = (temporary = temporaryFolder("restore", packsDirectory));
    const report = progressOf(run, expected.size);
    const folders = new Set<string>();
    for (const name of expected.keys()) {
      report();
      if (name === "pack.json") continue;
      // The original thread shares the pack ID and is renamed above. Its memory
      // must follow it; other threads retain their independent IDs.
      const memoryPrefix = `chat-memory/${oldId}/`;
      const relative = name.startsWith(memoryPrefix)
        ? `chat-memory/${pack.id}/${name.slice(memoryPrefix.length)}`
        : name;
      const output = path.join(staged, relative);
      const folder = path.dirname(output);
      if (!folders.has(folder)) fs.mkdirSync(folder, { recursive: true });
      folders.add(folder);
      matches(name, await zip.extract(entries.get(name)!, output, run.signal));
      if (modelFiles.has(name) || /\.gl(?:b|tf)$/i.test(name)) {
        // A damaged model stays, as the rest of the pack is worth having: nothing opens it.
        checkModelFile(output, name);
      }
    }
    run.signal?.throwIfAborted();
    fs.writeFileSync(path.join(staged, "pack.json"), JSON.stringify(pack));
    changePack(path.dirname(packsDirectory), pack.id, () =>
      fs.renameSync(staged, path.join(packsDirectory, pack.id)),
    );
    return pack;
  } catch (cause) {
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
    throw cause;
  } finally {
    zip.close();
  }
}
