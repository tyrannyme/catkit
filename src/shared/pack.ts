import type { SceneShot, PackFilm, PackWorld, SceneAttachment } from "./scene-shots.ts";
export type { SceneShot, PackFilm, PackWorld, SceneAttachment } from "./scene-shots.ts";
import type { ModelCollision } from "./collision.ts";
import type { ErrorInfo } from "./errors.ts";
import type { SceneLight } from "./scene-lights.ts";
import type { SceneEnvironment, SceneTerrain, SceneWater } from "./scene-environment.ts";
import type { SceneParticleEmitter } from "./scene-particles.ts";
import type { ScenePostprocessing } from "./scene-postprocessing.ts";
import type { WorkCheckpoint } from "./work-checkpoint.ts";
import type { ProjectPalette } from "./project-palette.ts";
import type { PackNote } from "./pack-notes.ts";
import type { ModelProvenance, ModelRole } from "./project-exports.ts";
import type { StoreRelease } from "./store-pack.ts";
import type { ChatThread } from "./chat-threads.ts";
import type { Acceptance, ModelReviewRecord } from "./model-review.ts";
import type { InstanceColors } from "./instance-colors.ts";
import type { TripoProvenance } from "./tripo.ts";
import type { PolyHavenUse } from "./polyhaven.ts";
import type { HdriSun } from "./hdri.ts";
import { unusableName } from "./portable-path.ts";

export type ModelSource = "sample" | "import" | "tripo" | "meshy" | "blender";

export interface ReferenceImage {
  id: string;
  name: string;
  note: string;
  path: string;
  createdAt: string;
}

/** A Markdown or PDF file kept in the pack for the agent to read with `read_document`. */
export interface PackDocument {
  id: string;
  /** The file's name when it was added. */
  name: string;
  note: string;
  kind: "markdown" | "pdf";
  /** The original file, documents/<id>/source.md or source.pdf. */
  path: string;
  /** A PDF's own pages; Markdown is cut into pages so a long file can be read in parts. */
  pageCount: number;
  createdAt: string;
}

/** An HDRI environment map kept in the pack, which scenes can light with. */
export interface PackHdri {
  /** environments/<name>-<hash>.hdr or .exr; scenes refer to it by this path. */
  path: string;
  /** A small tone-mapped PNG beside it, for the inspector. */
  previewPath: string;
  name: string;
  bytes: number;
  width: number;
  height: number;
  /** What CatKit multiplies the file's radiance by, so every HDRI starts near the default brightness. */
  scale: number;
  /** The sun found in the map, which the scene's sun can match. Overcast maps have none. */
  sun?: HdriSun;
  /** Where it came from, such as a Poly Haven page and its CC0 licence. */
  provenance?: ModelProvenance;
  /** The Poly Haven asset it was downloaded as, when it came from CatKit's Poly Haven cache. */
  polyhaven?: PolyHavenUse;
  createdAt: string;
}

export type ScriptBase = "empty" | "parent";

export interface ModelRevision {
  id: string;
  parentRevisionId?: string;
  path: string;
  scriptPath?: string;
  /** What the script ran on: an empty scene, so it rebuilds the model, or the parent's saved scene. */
  scriptBase?: ScriptBase;
  blendPath?: string;
  /** The model's voxels as a MagicaVoxel file, when it was built from or imported as voxels. */
  voxPath?: string;
  /** The pack modules its script imported, by name: the version file each one ran. */
  modules?: Record<string, string>;
  /** The palette and references its script ran with, reused by later edits. */
  paletteId?: string;
  referenceIds?: string[];
  /** The Tripo task that made this revision: its ID, version, inputs and cost. */
  tripo?: TripoProvenance;
  /** The Poly Haven (CC0) textures its materials were built from, or the model imported. */
  polyhaven?: PolyHavenUse[];
  source: ModelSource;
  note: string;
  createdAt: string;
  /**
   * The conversation whose turn saved it. Absent for imports, Claude Code and
   * revisions saved before conversations ran side by side.
   */
  threadId?: string;
  /** The turn of that conversation that saved it, for revisions saved since turns were recorded. */
  turnId?: string;
  /** The engine's job that saved it, so a job cut short still knows its work was saved. */
  jobId?: string;
}

/**
 * Shared Blender Python that model scripts import by name, like a file in a codebase.
 * Versions are immutable files, so a revision keeps the exact sources it ran with.
 */
export interface PackModule {
  name: string;
  /** The current version: modules/<name>/<version>.py. */
  path: string;
  updatedAt: string;
  /** Where the module's history starts when it was copied from another pack. */
  copiedFrom?: string;
}

/** A plain Python module name, so `import <name>` works. */
export const packModuleName = /^[a-z][a-z0-9_]{0,47}$/;

/** Whether a module can have this name: Python can import it, and a pack can hold its folder. */
export const isModuleName = (name: string) => packModuleName.test(name) && !unusableName(name);

export function checkModuleName(name: string): void {
  if (!packModuleName.test(name))
    throw new Error(
      `${name} is not a usable module name. Use lowercase letters, digits and underscores, starting with a letter.`,
    );
  const problem = unusableName(name);
  if (problem)
    throw new Error(
      `A module can't be called ${name}: ${problem}. Choose another name, such as ${name}_parts.`,
    );
}

/** A module's version files: modules/<name>/<hash of the code>.py. */
export const modulePathPattern = (name: string) =>
  new RegExp(`^modules/${name}/[a-f0-9]{12}\\.py$`);

/** A module version file's content hash, as shown to the agent. */
export const moduleVersion = (path: string) => path.slice(path.lastIndexOf("/") + 1, -3);

export interface PackModel {
  id: string;
  name: string;
  brief: string;
  tags: string[];
  status: "planned" | "in-progress" | "ready";
  references: ReferenceImage[];
  revisions: ModelRevision[];
  selectedRevisionId: string | null;
  folder?: string;
  role?: ModelRole;
  /** What its release GLB collides as; the shape that fits it when unset. */
  collision?: ModelCollision;
  provenance?: ModelProvenance;
  /** This model's triangle limit; the pack's budget applies when unset. */
  triangleBudget?: number;
  /** Criteria the builder declared; they run with the automatic checks on every build. */
  acceptance?: Acceptance;
  /** The last few independent reviews, oldest first, so the next one can follow up. */
  reviews?: ModelReviewRecord[];
}

/**
 * What an edit can change on a model. A null budget goes back to the pack's, and a
 * null collision back to the shape that fits.
 */
export type ModelPatch = Partial<
  Pick<
    PackModel,
    "name" | "brief" | "tags" | "status" | "selectedRevisionId" | "folder" | "role" | "provenance"
  >
> & { triangleBudget?: number | null; collision?: ModelCollision | null };

export interface SceneObject {
  part?: string;
  attached?: SceneAttachment;
  id: string;
  modelId: string;
  /** Missing on older scenes; objects are visible by default. */
  hidden?: boolean;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: number;
  /** This copy's colours by slot; the model and its other copies keep theirs. */
  colors?: InstanceColors;
  /** The scene group this object belongs to; groups are one level deep. */
  groupId?: string;
}

/** A named set of a scene's objects. Its members carry its id; see scene-groups.ts. */
export interface SceneGroup {
  id: string;
  name: string;
}

export interface PlaygroundScene {
  shots?: SceneShot[];
  id: string;
  name: string;
  objects: SceneObject[];
  /** Missing on scenes without groups. */
  groups?: SceneGroup[];
  background: "cream" | "sky" | "slate";
  /** none leaves out the floor, for a scene in the air or in space. */
  ground: "plain" | "grid" | "none";
  lighting: "studio" | "warm" | "dusk";
  environment?: SceneEnvironment;
  terrain?: SceneTerrain;
  water?: SceneWater;
  particles?: SceneParticleEmitter[];
  effects?: import("./effects.ts").SceneEffect[];
  lights?: SceneLight[];
  postprocessing?: ScenePostprocessing;
  camera: [number, number, number];
  cameraTarget?: [number, number, number];
  cameraProjection?: "perspective" | "orthographic";
  cameraFov?: number;
  cameraViewHeight?: number;
}

export interface ChatEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  /** The turn a user message started or steered, so the chat can show what that turn changed. */
  turnId?: string;
}

export interface Pack {
  noTextures?: boolean;
  world?: PackWorld;
  films?: PackFilm[];
  schemaVersion: 1;
  id: string;
  name: string;
  sample: boolean;
  /** Pinned to the top of the project manager. */
  favorite?: boolean;
  /** The capture shown for the pack in the pack switcher; the latest capture when unset. */
  coverCapture?: string;
  createdAt: string;
  updatedAt: string;
  styleNotes: string;
  palettes?: ProjectPalette[];
  /** The triangle limit for every model without its own; a default applies when unset. */
  triangleBudget?: number;
  /** Shared script modules, imported by model scripts. */
  modules?: PackModule[];
  effectSets?: {
    name: string;
    version: string;
    effects: string[];
    reviews?: Record<string, { verdict: "ready" | "revise"; defects: string[] }>;
  }[];
  references: ReferenceImage[];
  /** Markdown and PDF references. Older packs have none. */
  documents?: PackDocument[];
  /** HDRI environment maps scenes can light with. */
  hdris?: PackHdri[];
  models: PackModel[];
  scenes: PlaygroundScene[];
  captures: string[];
  /** Display names for captures still shown in the shelf. */
  captureNames?: Record<string, string>;
  /** Capture paths mapped to their source scene; older captures have no association. */
  captureScenes?: Record<string, string>;
  /** Annotated views sent to the agent. They are kept out of the capture shelf. */
  annotations?: string[];
  /** Images pasted in chat, kept out of the references until the agent saves one as a reference. */
  chatImages?: string[];
  /** Independent conversations. The first has the pack's own ID. */
  threads?: ChatThread[];
  activeThreadId?: string;
  /**
   * Durable working notes saved before checkpoints were kept per conversation, and by
   * Claude Code, which has no conversation. Threads keep their own.
   */
  workCheckpoint?: WorkCheckpoint;
  /** Research and guidance the agent and people keep for the whole pack. */
  notes?: PackNote[];
  /** The pack's terms: a licence's name, such as CC-BY-4.0, or the whole text of another. */
  license?: string;
  /** The person's own text at the top of a release's README. */
  releaseNotes?: string;
  keepPartNames?: boolean;
  releaseFbx?: boolean;
  /** The scene the store ZIP includes and the itch images are rendered from. */
  showcaseSceneId?: string;
  /** Every store ZIP built from the pack, oldest first. */
  releaseHistory?: StoreRelease[];
}

/** What an edit can change on a pack. A null budget goes back to the default. */
export interface PackPatch {
  noTextures?: boolean;
  world?: PackWorld | null;
  name?: string;
  styleNotes?: string;
  license?: string;
  releaseNotes?: string;
  keepPartNames?: boolean;
  releaseFbx?: boolean;
  showcaseSceneId?: string;
  triangleBudget?: number | null;
}

export interface PackSummary {
  id: string;
  name: string;
  sample: boolean;
  favorite: boolean;
  updatedAt: string;
  modelCount: number;
  deliverableCount: number;
  readyCount: number;
  plannedCount: number;
  /** The capture that stands for the pack, or null when it has none. */
  cover: string | null;
}

/** A pack folder whose pack can't be read, with why and what to do. */
export interface UnreadablePack {
  id: string;
  folder: string;
  error: ErrorInfo;
}

export function packSummary(pack: Pack): PackSummary {
  const deliverables = pack.models.filter((model) => model.role !== "scene-support");
  return {
    id: pack.id,
    name: pack.name,
    sample: pack.sample,
    favorite: pack.favorite === true,
    updatedAt: pack.updatedAt,
    modelCount: pack.models.length,
    deliverableCount: deliverables.length,
    readyCount: deliverables.filter((model) => model.status === "ready").length,
    plannedCount: deliverables.filter((model) => model.status === "planned").length,
    cover: packCover(pack),
  };
}

/** The chosen cover while it is still a capture, else the latest capture. */
export function packCover(pack: Pick<Pack, "captures" | "coverCapture">): string | null {
  if (pack.coverCapture && pack.captures.includes(pack.coverCapture)) return pack.coverCapture;
  return pack.captures.at(-1) ?? null;
}

/** The project list's order: favourites first, then the most recently changed. */
export function comparePackSummaries(a: PackSummary, b: PackSummary): number {
  return Number(b.favorite) - Number(a.favorite) || b.updatedAt.localeCompare(a.updatedAt);
}

export const sampleFixtures = [
  { file: "tree.glb", name: "Round tree", tag: "foliage" },
  { file: "cart.glb", name: "Market cart", tag: "prop" },
  { file: "lantern.glb", name: "Street lantern", tag: "prop" },
  { file: "rock-large.glb", name: "Large rock", tag: "terrain" },
] as const;

export function selectedRevision(model: PackModel): ModelRevision | undefined {
  return model.revisions.find((revision) => revision.id === model.selectedRevisionId);
}
