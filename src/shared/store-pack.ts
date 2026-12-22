import { Euler, Quaternion } from "three";
import type { SceneAttachment } from "./pack.ts";
import { describeCollision, type GlbCollision } from "./collision.ts";
import { describeClip, type GlbClip } from "./glb-clips.ts";
import {
  selectedRevision,
  type ModelSource,
  type Pack,
  type PackHdri,
  type PackModel,
  type PlaygroundScene,
} from "./pack.ts";
import { isLicenseName, knownLicense, knownLicenses } from "./licenses.ts";
import type { RuleResult } from "./model-rules.ts";
import { normalizeModelFolder, releaseSlug, type ModelProvenance } from "./project-exports.ts";
import { resolveEnvironment, sceneFloorHeight } from "./scene-environment.ts";

/**
 * Where a pack keeps the FBX copy of a version's GLB. The ending sets copies that were
 * compared with their GLB apart from a plain `.fbx`, which is never used.
 */
export const fbxCopyPath = (glbPath: string) => glbPath.replace(/\.glb$/i, ".checked.fbx");
/** What that copy was made from and with, which says whether a release can use it again. */
export const fbxRecordPath = (glbPath: string) => glbPath.replace(/\.glb$/i, ".checked.json");

export type StoreFileKind = "glb" | "fbx" | "blend" | "vox" | "preview";

/** A file in the store ZIP and the pack file it is copied from. */
export interface StoreFile {
  kind: StoreFileKind;
  path: string;
  sourcePath: string;
}

export interface StorePiece {
  modelId: string;
  name: string;
  revisionId: string;
  revisionNote: string;
  revisionCreatedAt: string;
  source: ModelSource;
  provenance?: ModelProvenance;
  files: StoreFile[];
  tile?: import("./glb-edges.ts").TileGrid;
  tileOmission?: string;
  spots?: import("./glb-spots.ts").Spot[];
  /** Read from the GLB when the ZIP is built: what it draws, without its collision. */
  triangles?: number;
  /** Distinct materials used by the drawn geometry. */
  materials?: number;
  /** Names of mesh nodes in the shipped GLB, in node order. */
  parts?: string[];
  /** The shipped GLB scene name for packs that keep part names. */
  rootName?: string;
  /** Read from the GLB when the ZIP is built; animated pieces only. */
  clips?: GlbClip[];
  /** Read from the GLB when the ZIP is built; the morph targets of expressive pieces only. */
  expressions?: string[];
  /** Read from the GLB when the ZIP is built: characters on the standard humanoid skeleton. */
  skeleton?: "humanoid";
  /** Read from the GLB when the ZIP is built: some of its colour is on the mesh itself. */
  vertexColors?: true;
  /** Added to the GLB when the ZIP is built. */
  collision?: GlbCollision;
}

/** What the last build step is doing right now; `done` and `total` count files. */
export interface ReleaseProgress {
  label: string;
  done?: number;
  total?: number;
}

export const STORE_FILE_LABELS: Record<StoreFileKind, string> = {
  glb: "GLB",
  fbx: "FBX",
  blend: "Blend file",
  vox: "VOX file",
  preview: "turnaround preview",
};

type Vector = [number, number, number];

/**
 * How the showcase scene is framed and lit, for renderers outside CatKit. Glb
 * coordinates: Y up, metres, the front of a piece faces +Z.
 */
export interface ShowcaseSceneSettings {
  effects?: PlaygroundScene["effects"];
  objects?: Array<{
    id: string;
    glb: string;
    position: Vector;
    rotation: [number, number, number, number];
    scale: number;
    part?: string;
    attached?: SceneAttachment;
  }>;
  format: "catkit-showcase-scene";
  version: 1;
  name: string;
  glb: string;
  camera: {
    projection: "perspective" | "orthographic";
    position: Vector;
    target: Vector;
    /** Vertical field of view in degrees, for perspective. */
    fov: number;
    /** Visible height in metres, for orthographic. */
    viewHeight?: number | undefined;
  };
  /** Other cameras saved in the scene, each with the picture size it was framed for. */
  shots?: {
    name: string;
    width: number;
    height: number;
    camera: ShowcaseSceneSettings["camera"];
  }[];
  /** Direction points from the scene towards the sun. */
  sun: { direction: Vector; color: string; intensity: number };
  ambient: { skyColor: string; groundColor: string; intensity: number };
  sky: { topColor: string; horizonColor: string };
  /** Exponential squared fog, as three.js FogExp2: 1 - exp(-(density × distance)²). */
  fog: { color: string; density: number };
  /** The endless floor around the terrain; `hidden` when the scene has none. */
  ground: { color: string; height: number; hidden?: true };
  exposure: number;
  /**
   * The HDRI environment map, when the scene is lit by one; it then replaces the
   * ambient light. CatKit multiplies the map by `energy` and takes its sun (the
   * brightest region) out of it, since `sun` stands in for it. `rotation` is
   * degrees around +Y, as three.js `scene.environmentRotation.y`.
   */
  hdri?: {
    file: string;
    rotation: number;
    energy: number;
    background: boolean;
    blur: number;
    provenance?: ModelProvenance;
  };
}

/** A store ZIP's showcase scene: the assembled GLB and its settings beside it. */
export interface StoreScene {
  sceneId: string;
  omittedModels: string[];
  name: string;
  glbPath: string;
  /** A PNG of the scene from its saved camera. */
  picturePath: string;
  settingsPath: string;
  settings: ShowcaseSceneSettings;
  /** The pack's HDRI file the scene is lit by, copied to `settings.hdri.file`. */
  hdriSourcePath?: string;
}

/** The size of the showcase scene's picture in a release. */
export const showcasePicture = { width: 1920, height: 1080 } as const;

/** The scene chosen in the Store ZIP tab, or the first one until something is chosen. */
export function showcaseScene(pack: Pack): PlaygroundScene | undefined {
  return pack.scenes.find((scene) => scene.id === pack.showcaseSceneId) ?? pack.scenes[0];
}

export function showcaseSceneSettings(
  scene: PlaygroundScene,
  glb: string,
  hdri?: { file: string; entry: PackHdri },
): ShowcaseSceneSettings {
  const environment = resolveEnvironment(scene);
  const length = Math.hypot(...environment.sunPosition);
  const settings = scene.environment?.hdri;
  return {
    format: "catkit-showcase-scene",
    version: 1,
    name: scene.name,
    glb,
    camera: {
      projection: scene.cameraProjection ?? "perspective",
      position: scene.camera,
      target: scene.cameraTarget ?? [0, 0.7, 0],
      fov: scene.cameraFov ?? 36,
      ...(scene.cameraViewHeight === undefined ? {} : { viewHeight: scene.cameraViewHeight }),
    },
    ...(scene.shots?.length
      ? {
          shots: scene.shots.map(({ name, width, height, camera }) => ({
            name,
            width,
            height,
            camera,
          })),
        }
      : {}),
    sun: {
      direction: environment.sunPosition.map((value) => value / length) as Vector,
      color: environment.sunColor,
      intensity: environment.sunIntensity,
    },
    ambient: {
      skyColor: environment.ambientSkyColor,
      groundColor: environment.ambientGroundColor,
      intensity: environment.ambientIntensity,
    },
    sky: environment.showSkyGradient
      ? { topColor: environment.skyTop, horizonColor: environment.skyHorizon }
      : { topColor: environment.background, horizonColor: environment.background },
    fog: { color: environment.fogColor, density: environment.fogDensity },
    ground: {
      color: environment.ground,
      height: sceneFloorHeight(scene.terrain),
      ...(scene.ground === "none" ? { hidden: true as const } : {}),
    },
    exposure: environment.exposure,
    ...(hdri && settings
      ? {
          hdri: {
            file: hdri.file,
            rotation: settings.rotation ?? 0,
            energy: Number((hdri.entry.scale * (settings.intensity ?? 1)).toPrecision(4)),
            background: settings.background ?? true,
            blur: settings.blur ?? 0,
            ...(hdri.entry.provenance ? { provenance: { ...hdri.entry.provenance } } : {}),
          },
        }
      : {}),
  };
}

const STATUS_LABELS = { planned: "Planned", "in-progress": "In progress", ready: "Ready" };

/** A problem found before building. Errors block the build; warnings are only shown. */
export interface StoreIssue {
  /** The piece it belongs to; pack-wide problems have none. */
  modelId?: string;
  area: "piece" | "license" | "scene" | "pack";
  /** Shown under the piece or row it belongs to. */
  text: string;
  /** The whole sentence, naming the piece, for lists and the agent. */
  message: string;
  warning?: boolean;
  /** The pack rule a warning comes from. */
  rule?: RuleResult["rule"];
  /** The text without what names this piece; pieces sharing it show one grouped warning. */
  group?: string;
}

/** What a build wrote: the pack with its History, and the ZIP, which a WIP build leaves out of History. */
export interface BuiltStorePack {
  pack: Pack;
  wip: boolean;
  zip: Pick<StoreRelease, "fileName" | "bytes" | "sha256"> & { path: string };
}

/**
 * What stops a build. A work-in-progress build waives the problems of single pieces,
 * which it can leave out or include as they are, but not the pack-wide ones (license,
 * showcase scene), which have nothing to build from.
 */
export function blockingIssues(issues: readonly StoreIssue[], wip = false): StoreIssue[] {
  return issues.filter((issue) => !issue.warning && !(wip && issue.area === "piece"));
}

/** A built store ZIP, recorded in the pack's History. */
export interface StoreRelease {
  version: string;
  createdAt: string;
  fileName: string;
  /** Where it was saved, for Show in folder. A backup leaves it out: it names folders of yours. */
  path?: string;
  bytes: number;
  sha256: string;
  pieces: Array<{
    modelId: string;
    name: string;
    revisionId: string;
    /** The version's number in the model inspector, counting from 1. */
    versionNumber: number;
    revisionNote: string;
    /** Missing from older releases. "None" means the piece shipped without a fitted shape. */
    collisionSummary?: string;
    /** The piece's GLB. */
    sha256: string;
  }>;
}

/** What a build holds: a draft, and of which models, by ID. */
export interface BuildChoice {
  wip?: boolean | undefined;
  /** Every deliverable without it. Only a draft can leave some out. */
  only?: readonly string[] | undefined;
}

/**
 * The store ZIP holds every accepted deliverable and its available sources.
 * FBX copies and turnarounds are derived from the GLB, so their paths are known
 * before they exist; the caller makes them and fails if it can't.
 *
 * A work-in-progress plan (`wip`) keeps pieces that aren't Ready, leaves out the
 * ones that can't be built (no GLB, an unusable folder, a path another piece
 * already takes) and doesn't count piece problems as errors.
 *
 * With `only`, the plan holds just those models: it has no scene, and names the
 * deliverables it leaves out.
 */
export function planStorePack(
  pack: Pack,
  { wip = false, only }: BuildChoice = {},
): {
  pieces: StorePiece[];
  scene?: StoreScene;
  leftOut?: string[];
  issues: StoreIssue[];
  /** The blocking issues' messages. */
  errors: string[];
} {
  const issues: StoreIssue[] = [];
  const pieces: StorePiece[] = [];
  const paths = new Set<string>();
  const every = pack.models.filter((model) => (model.role ?? "deliverable") === "deliverable");
  const deliverables = every.filter(({ id }) => !only || only.includes(id));
  const pieceIssue = (model: { id: string; name: string }, text: string, message: string) =>
    issues.push({ modelId: model.id, area: "piece", text, message: `${model.name} ${message}` });
  if (!deliverables.length)
    issues.push({
      area: "pack",
      text: "No deliverable models.",
      message: "The pack has no deliverable models.",
    });
  if (!pack.license?.trim())
    issues.push({
      area: "license",
      text: "Missing",
      message: `Give the pack a license: ${Object.keys(knownLicenses).join(", ")}, or the whole text of another. It becomes LICENSE.txt.`,
    });
  else if (isLicenseName(pack.license) && !knownLicense(pack.license))
    issues.push({
      area: "license",
      text: `LICENSE.txt would hold just “${pack.license.trim()}”.`,
      message: `LICENSE.txt would hold just “${pack.license.trim()}”, which says no terms. CatKit has the full text of ${Object.keys(knownLicenses).join(", ")}; paste the whole text of any other license.`,
      warning: true,
    });
  for (const model of deliverables) {
    const status = STATUS_LABELS[model.status];
    if (model.status !== "ready")
      pieceIssue(
        model,
        `Not marked Ready (${status}).`,
        `isn't accepted (${status}). Mark it Ready, or make it scene support.`,
      );
    const revision = selectedRevision(model);
    if (!revision) {
      pieceIssue(model, "Has no GLB yet.", "has no GLB.");
      continue;
    }
    let folder: string;
    try {
      folder = normalizeModelFolder(model.folder ?? "");
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : String(cause);
      issues.push({ modelId: model.id, area: "piece", text, message: `${model.name}: ${text}` });
      continue;
    }
    const base = `${folder ? `${folder}/` : ""}${releaseSlug(model.name)}`;
    const files: StoreFile[] = [
      { kind: "glb", path: `GLB/${base}.glb`, sourcePath: revision.path },
      ...(pack.releaseFbx === false
        ? []
        : [
            {
              kind: "fbx" as const,
              path: `FBX/${base}.fbx`,
              sourcePath: fbxCopyPath(revision.path),
            },
          ]),
      ...(revision.blendPath
        ? [{ kind: "blend" as const, path: `Blend/${base}.blend`, sourcePath: revision.blendPath }]
        : []),
      ...(revision.voxPath
        ? [{ kind: "vox" as const, path: `VOX/${base}.vox`, sourcePath: revision.voxPath }]
        : []),
      {
        kind: "preview",
        path: `Previews/${base}.png`,
        sourcePath: revision.path.replace(/\.glb$/i, ".turnaround.png"),
      },
    ];
    const portable = base.toLocaleLowerCase();
    if (paths.has(portable))
      issues.push({
        modelId: model.id,
        area: "piece",
        text: `Exports as ${base}, like another piece. Rename or move one.`,
        message: `Two pieces export as ${base}. Rename or move one.`,
      });
    if (wip && paths.has(portable)) continue;
    paths.add(portable);
    pieces.push({
      modelId: model.id,
      name: model.name,
      revisionId: revision.id,
      revisionNote: revision.note,
      revisionCreatedAt: revision.createdAt,
      source: revision.source,
      ...(model.provenance ? { provenance: { ...model.provenance } } : {}),
      files,
    });
  }
  if (wip && deliverables.length && !pieces.length)
    issues.push({
      area: "pack",
      text: "No piece has a GLB yet.",
      message: "No piece has a GLB to include.",
    });
  const result = (scene?: StoreScene) => ({
    pieces,
    ...(scene ? { scene } : {}),
    issues,
    errors: blockingIssues(issues, wip).map((issue) => issue.message),
    ...(only && {
      leftOut: every
        .filter(({ id }) => !pieces.some(({ modelId }) => modelId === id))
        .map(({ name }) => name),
    }),
  });
  if (only) return result();
  const chosen = showcaseScene(pack);
  if (!chosen) {
    issues.push({
      area: "scene",
      text: "The pack has no scene.",
      message: "The pack has no scene to showcase.",
    });
    return result();
  }
  if (!chosen.objects.some((object) => !object.hidden))
    issues.push({
      area: "scene",
      text: `${chosen.name} is empty. Pick a scene with pieces in it.`,
      message: `The showcase scene ${chosen.name} is empty. Pick a scene with pieces in it.`,
    });
  const slug = releaseSlug(chosen.name);
  const hdriPath = chosen.environment?.hdri?.path;
  const entry = hdriPath ? pack.hdris?.find((item) => item.path === hdriPath) : undefined;
  if (hdriPath && !entry)
    issues.push({
      area: "scene",
      text: `${chosen.name} is lit by an HDRI the pack no longer has. Choose another in Lighting.`,
      message: `The showcase scene ${chosen.name} is lit by a missing HDRI (${hdriPath}).`,
    });
  const hdri = entry
    ? { file: `Scenes/${slug}${entry.path.slice(entry.path.lastIndexOf("."))}`, entry }
    : undefined;
  const visible = new Set(
    chosen.objects.filter((object) => !object.hidden).map((object) => object.modelId),
  );
  const objects = releaseObjects(chosen, pieces);
  const shown = new Set(objects.map((o) => o.id));
  const effects = chosen.effects?.filter((row) => !row.attach || shown.has(row.attach.to));
  return result({
    sceneId: chosen.id,
    omittedModels: pack.models
      .filter((model) => model.role === "scene-support" && visible.has(model.id))
      .map((model) => model.name),
    name: chosen.name,
    glbPath: `Scenes/${slug}.glb`,
    picturePath: `Scenes/${slug}.png`,
    settingsPath: `Scenes/${slug}.json`,
    settings: {
      ...showcaseSceneSettings(chosen, `Scenes/${slug}.glb`, hdri),
      objects,
      ...(effects?.length && { effects }),
    },
    ...(entry ? { hdriSourcePath: entry.path } : {}),
  });
}

/** Versions are dotted numbers, such as 1.0 or 2.1.3, so they fit in a file name. */
export function validReleaseVersion(version: string): boolean {
  return /^\d{1,4}(\.\d{1,4}){0,3}$/.test(version);
}

/** The version after the last one built: 1.0 becomes 1.1, 1.9 becomes 1.10. The first is 1.0. */
export function nextReleaseVersion(history: readonly StoreRelease[] = []): string {
  const match = history.at(-1)?.version.match(/^(.*?)(\d+)$/);
  return match ? `${match[1]}${Number(match[2]) + 1}` : "1.0";
}

export interface CollisionChange {
  modelId: string;
  name: string;
  before: string;
  after: string;
}

/** How pieces differ from the last release, including overrides made without a revision. */
export function releaseChanges(
  pieces: ReadonlyArray<{
    modelId: string;
    name: string;
    revisionId: string;
    collisionSummary?: string | undefined;
  }>,
  history: readonly StoreRelease[] = [],
) {
  const last = history.at(-1);
  if (!last) return null;
  const previous = new Map(last.pieces.map((piece) => [piece.modelId, piece]));
  const added: string[] = [];
  const updated: string[] = [];
  const collisionChanges: CollisionChange[] = [];
  for (const { modelId, name, revisionId, collisionSummary: after } of pieces) {
    const old = previous.get(modelId);
    if (!old) {
      added.push(modelId);
      continue;
    }
    const before = old.collisionSummary;
    const changed = before !== undefined && after !== undefined && before !== after;
    if (changed) collisionChanges.push({ modelId, name, before, after });
    if (changed || old.revisionId !== revisionId) updated.push(modelId);
  }
  const current = new Set(pieces.map((piece) => piece.modelId));
  const removed = last.pieces
    .filter((piece) => !current.has(piece.modelId))
    .map((piece) => piece.name);
  return { added, updated, removed, collisionChanges };
}

/** The pack's name for file names, e.g. `WillowMarket`. */
export function packFileStem(packName: string): string {
  const words = packName
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  return words.map((word) => word[0]!.toUpperCase() + word.slice(1)).join("") || "Pack";
}

/** What a build calls its version: `1.0`, `1.0-wip`, or `1.0-wip-partial` with only some models. */
export const buildVersion = (version: string, { wip, only }: BuildChoice = {}): string =>
  `${version}${wip ? "-wip" : ""}${only ? "-partial" : ""}`;

/** The ZIP's default name, e.g. `WillowMarket_v1.0.zip`; a work-in-progress build adds `-wip`. */
export function storePackFileName(
  packName: string,
  version = "1.0",
  choice: BuildChoice = {},
): string {
  return `${packFileStem(packName)}_v${buildVersion(version, choice)}.zip`;
}

export function storePackReadme(
  pack: Pack,
  pieces: StorePiece[],
  /** The textures in the ZIP: "atlases" of their own, or only "embedded" in the GLBs. */
  textures: "atlases" | "embedded" | "none" = "atlases",
  hdri?: ModelProvenance | true,
  /** A work-in-progress build: the problems it was built despite. */
  wip?: readonly string[],
  omittedModels: readonly string[] = [],
  /** A draft of some models: the names of those it leaves out. It has no showcase scene. */
  leftOut?: readonly string[],
): string {
  const lit = hdri !== undefined;
  const hdriCredit =
    hdri && hdri !== true && (hdri.license || hdri.author || hdri.sourceUrl)
      ? `\nThe showcase scene's HDRI is ${[
          hdri.author && `by ${hdri.author}`,
          hdri.license && `licensed ${hdri.license}`,
          hdri.sourceUrl && `from ${hdri.sourceUrl}`,
        ]
          .filter(Boolean)
          .join(", ")}; LICENSE.txt covers the pieces.\n`
      : "";
  const fbx = pack.releaseFbx !== false;
  const hasBlend = (piece: StorePiece) => piece.files.some((file) => file.kind === "blend");
  const blends = pieces.some(hasBlend)
    ? "  Blend/     editable Blender scenes for the versions built in Blender\n"
    : "";
  const list = pieces
    .map((piece) => {
      const notes = [
        ...(!hasBlend(piece) ? ["no Blend file"] : []),
        ...(piece.skeleton ? ["standard humanoid skeleton"] : []),
        ...(piece.vertexColors ? ["vertex colours"] : []),
        ...(piece.clips ?? []).map(describeClip),
        ...(piece.expressions?.length ? [`expressions: ${piece.expressions.join(", ")}`] : []),
        ...(piece.collision ? [`collision: ${describeCollision(piece.collision, true)}`] : []),
      ];
      return `  ${piece.name}${notes.length ? ` — ${notes.join(", ")}` : ""}`;
    })
    .join("\n");
  const collision = pieces.some((piece) => piece.collision)
    ? `
Pieces carry their collision in their GLB, as the OMI_physics_shape and
OMI_physics_body glTF extensions (checked on Godot 4.7.2). Godot imports a static
piece's shape as a StaticBody3D with a CollisionShape3D. In a jointed piece, the parts
that never move share that static shape, and each part that moves has its own shape on
a StaticBody3D under it, named "<part> collision", which goes where a clip or code takes
the part. It stops what runs into it, but under Jolt, the physics of new projects, it
passes through a RigidBody3D that has come to rest. For a lift or a door that has to
carry or push those there, run this on that body once the piece is in the scene:
  PhysicsServer3D.body_set_mode(body.get_rid(), PhysicsServer3D.BODY_MODE_KINEMATIC)

A skinned piece has one capsule (or box) on an AnimatableBody3D at its root, sized from
its rest pose. It stays where the piece was placed and doesn't follow the limbs. To move
any piece inside a body of your own, such as a CharacterBody3D, delete the piece's bodies
first, or the two push each other.

Other engines ignore the extensions and see empty nodes: one named Collision, and one on
each moving part. In manifest.json, each piece's "collision" names those nodes and the part
each one follows.${fbx ? " The FBX and Blend files have no collision." : ""}
`
    : "";
  const animated = pieces.some((piece) => piece.clips?.length)
    ? `
Animated pieces move whole parts or bend a mesh on a skeleton. The GLB has one
animation per clip${fbx ? " and the FBX one take per clip, with the same names" : ""}.
When included, the Blend file keeps each clip as an NLA track on the CatKit rig.
${fbx ? "GLB and FBX have" : "GLB has"} no loop flag, so set the looping clips to loop on import (in Godot,
the clip's Loop Mode in the import settings). manifest.json and each GLB
animation's extras record which clips loop.

Each clip says where every part is, but Godot's import drops the tracks that hold a
part at rest, so a part that one clip moved stays there in the next. Switch off Remove
Immutable Tracks in the import settings, or blend clips in an AnimationTree.

In the GLB a part that moves is one node with the part's name, and turns about the
point it was modelled to: code can turn that node too, while no clip does.
${pack.keepPartNames ? "Parts keep their names. Find the model root under rootName in manifest.json." : "A part named like its file is called <name>_part there, so that the model itself keeps the name."}
${fbx ? "In the FBX, and on" : "On"} a piece with a skeleton, the part hangs from a bone called <part>_joint: turn the bone.
`
    : "";
  const humanoids = pieces.some((piece) => piece.skeleton)
    ? `
Characters on the standard humanoid skeleton share its bones: Root, Hips, Spine, Chest,
Neck, Head, and Left and Right Shoulder, UpperArm, LowerArm, Hand, UpperLeg, LowerLeg,
Foot and Toes, the names Unity's Humanoid, VRM and Godot's SkeletonProfileHumanoid use.
They rest in the same T-pose with the same bone rotations, so a clip from one plays on
another, and the names match what engines' humanoid retargeting looks for (Unity's
Humanoid avatar, a Godot BoneMap with SkeletonProfileHumanoid). The files are not VRM
files. Root stands on the ground under Hips and bends nothing.
`
    : "";
  const rootMotion = pieces.some((piece) => piece.clips?.some((clip) => clip.rootMotion))
    ? `
Clips marked root motion move the Root bone: the body travels as far as listed above and
in manifest.json (rootMotion, in glTF's Y-up metres, +Z forward). Let your engine take
that travel as root motion (in Godot, an AnimationTree whose Root Motion Track is the
skeleton's Root bone), or drop Root's track to play the clip in place.
`
    : "";
  const expressive = pieces.some((piece) => piece.expressions?.length)
    ? `
Expressive pieces have named morph targets (blend shapes in Godot and Unity, morph
targets in Unreal), such as blink, in ${fbx ? "both the GLB and the FBX" : "the GLB"}. Set a weight from 0 to
1 to pose one and mix them freely.${
        fbx
          ? ` FBX clips key every expression. To layer a face
over a body clip, use the GLB or remove the expression tracks from the FBX clip.`
          : ""
      }
`
    : "";
  const voxels = pieces.some((piece) => piece.files.some((file) => file.kind === "vox"))
    ? "  VOX/       MagicaVoxel models of the pieces built from voxels\n"
    : "";
  const vertexColors = pieces.some((piece) => piece.vertexColors)
    ? `
Pieces marked vertex colours keep colour on the mesh itself, which shows only in a
material that reads it. Godot 4.7.2 turns that on for some materials of a GLB and
leaves the rest white: in each material, set Vertex Color > Use as Albedo${fbx ? ", and for the FBX also Is sRGB" : ""}. Elsewhere, use a shader that multiplies the base colour by the vertex
colour; an engine's default material often doesn't.
`
    : "";
  const embedded = textures === "none" ? "" : "embedded textures";
  const atlases =
    textures === "atlases" ? "  Textures/  the palette atlases the pieces are textured with\n" : "";
  const partial = leftOut
    ? `
ONLY PART OF THE PACK. This ZIP has ${pieces.length} of its ${pieces.length + leftOut.length} models, and no showcase scene or
effects.${leftOut.length ? ` It leaves out:\n\n${leftOut.map((name) => `  ${name}`).join("\n")}` : ""}
`
    : "";
  const unfinished = wip
    ? `
WORK IN PROGRESS. This is not a release: pieces may be unfinished, and some files
described below may be missing.${wip.length ? `\nBuilt despite:\n\n${wip.map((problem) => `  ${problem}`).join("\n")}\n` : "\n"}`
    : "";
  const notes = pack.releaseNotes?.trim();
  const known = knownLicense(pack.license ?? "");
  return `${pack.name}
${partial}${unfinished}${notes ? `\n${notes}\n` : ""}
${pieces.length} ${pieces.length === 1 ? "piece" : "pieces"}${fbx ? "" : "\nThis release contains no FBX copies."}

  GLB/       glTF binary${embedded && ` with ${embedded}`}
${fbx ? `  FBX/       converted from the GLB by Blender: Y-up, metres${embedded && `, ${embedded}`}\n` : ""}${blends}${voxels}  Previews/  front, side, back and top views of each piece
${atlases}${leftOut ? "" : `  Scenes/    a showcase scene built from the pieces, as one GLB${lit ? ",\n             with a picture of it and the HDRI it is lit by" : "\n             with a picture of it"}\n`}
${
  !leftOut && pack.effectSets?.some((s) => s.effects.length)
    ? `  effects/   Godot 4 scenes and their shared player and tables

Copy effects/ as a unit anywhere in your Godot project. Drag a .tscn
from its set into your scene. Parent it to a moving object or socket,
with +Y up and +Z forward. Old trail points stay in the world.
Toggle Playing off to stop emission and on to fire again. Set Size
and Amount in the Inspector (1000 is 100%). Changing Size restarts playback.
In GDScript, use fx.start(), fx.stop(), fx.size = 1500 or fx.amount = 500.
Keep fx.velocity at the parent's velocity, in world millimetres per second,
so births spread along its path. fx.tint colors the effects that take a tint.

`
    : ""
}${omittedModels.length ? `Shown in the picture but omitted from the scene GLB: ${omittedModels.join(", ")}.\n\n` : ""}manifest.json lists every file with its SHA-256, the piece and version it comes
from (for an atlas, the pieces that use it), and each piece's provenance.
${known ? `Licensed under ${knownLicenses[known].name}; LICENSE.txt has the full terms.` : "See LICENSE.txt for the terms of use."}
${hdriCredit}${vertexColors}${animated}${humanoids}${rootMotion}${expressive}${collision}
Pieces

${list}
`;
}
/** A piece that failed the Godot pack check, with the first things Godot found wrong. */
export interface GodotFailure {
  modelId: string;
  name: string;
  why: string[];
  /** Reasons that `why` leaves out; the report has them all. */
  more?: number;
}

/** The failures an agent is told of: the first dozen say why, the next hundred only their names. */
export function failuresShown(failing: GodotFailure[]) {
  const rest = failing.slice(12);
  return {
    failed: failing.length,
    failing: failing.slice(0, 12),
    ...(rest.length && { alsoFailing: rest.slice(0, 100).map(({ name }) => name) }),
    ...(rest.length > 100 && { moreFailing: rest.length - 100 }),
  };
}

/** What a release would hold now, and what stands in the way, without building anything. */
export interface ReleaseCheck {
  /** The suggested version: the one after the last built. */
  version: string;
  /** Every deliverable, ready or not, in tray order. */
  pieces: Array<{
    modelId: string;
    name: string;
    status: PackModel["status"];
    revisionId?: string;
    versionNumber?: number;
    revisionNote?: string;
    change?: "new" | "updated";
  }>;
  issues: StoreIssue[];
  changes: ReturnType<typeof releaseChanges>;
  /** Pieces in the last release that this one leaves out, by name. */
  removed: string[];
  /** The latest Godot pack check, if any: pieces that failed, and pieces not checked at their current version. */
  godot: {
    checkedAt: string;
    /** The saved report, from the pack's folder. */
    report: string;
    /** How many pieces it checked. */
    checked: number;
    failing: GodotFailure[];
    changed: string[];
  } | null;
  /** Whether each History entry's ZIP is still where it was saved, in History order. */
  savedFiles: boolean[];
}

function releaseObjects(scene: PlaygroundScene, pieces: StorePiece[]) {
  const files = new Map(
    pieces.map((p) => [p.modelId, p.files.find((f) => f.kind === "glb")?.path]),
  );
  const objects = scene.objects.filter((o) => !o.hidden && files.has(o.modelId));
  const ids = new Set(objects.map((o) => o.id));
  return objects.map(({ id, modelId, position, rotation, scale, part, attached }) => ({
    id,
    glb: files.get(modelId)!,
    ...(part && { part }),
    position,
    rotation: new Quaternion().setFromEuler(new Euler(...rotation)).toArray(),
    scale,
    ...(attached && ids.has(attached.to) ? { attached } : {}),
  }));
}
