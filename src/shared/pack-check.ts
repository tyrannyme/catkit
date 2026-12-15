import { releaseSlug } from "./project-exports.ts";
import { COLLISION_GODOT_CLASSES, SHAPE_LABELS, type GlbCollision } from "./collision.ts";
import type { GlbClip } from "./glb-clips.ts";
import { HUMANOID_BONES, type StandardSkeleton } from "./humanoid.ts";
import {
  declaredPivotIssues,
  type DeclaredPivot,
  gridIssues,
  type KitGrid,
  ORIGIN_TOLERANCE,
} from "./model-review.ts";
import { selectedRevision, type Pack } from "./pack.ts";
import {
  budgetSourceLabel,
  effectiveTriangleBudget,
  type TriangleBudget,
} from "./triangle-budget.ts";

/** The only Godot build whose import results the pack check accepts. */
export const GODOT_VERSION = "4.7.2.stable.official.ed1daf0bf";

/** A clip that moves no part further than this, in metres and degrees, plays nothing. */
export const CLIP_STILL: { move: number; turn: number } = { move: 0.001, turn: 0.5 };

/** A clip takes an expression this far, as a weight from 0 to 1, or it shows nothing. */
export const CLIP_STILL_EXPRESSION = 0.01;

/** How far below the ground a clip may take a part, in metres, before it is flagged. */
export const CLIP_GROUND_TOLERANCE = 0.02;

/** Root motion may differ this much between the GLB, Godot and the FBX copy, in metres. */
export const ROOT_TRAVEL_TOLERANCE = 0.02;

/**
 * Another humanoid's clip, played on a piece, may put its lowest point this far from where
 * the piece's own version of the clip puts it: this many metres, or this share of the
 * piece's height if that is more.
 */
export const SHARED_GROUND_FIT: { metres: number; share: number } = { metres: 0.03, share: 0.03 };

/**
 * A collision shape's sides may stray this far from the mesh's: this many metres, or
 * this share of the piece's largest dimension if that is more.
 */
export const COLLISION_FIT: { metres: number; share: number } = { metres: 0.02, share: 0.05 };

/** A moving part's collision may stray this far from it while its clips play, in metres and degrees. */
export const COLLISION_FOLLOW: { move: number; turn: number } = { move: 0.005, turn: 0.5 };

/** Largest dimensions outside this range usually mean a wrong export scale. */
export const PLAUSIBLE_SIZE: readonly [number, number] = [0.05, 100];

/** What Godot measured for one piece. Missing geometry fields mean it did not load. */
export interface GodotMeasurement {
  rootName?: string;
  id: string;
  importErrors: string[];
  triangles?: number;
  materials?: number;
  min?: [number, number, number];
  max?: [number, number, number];
  /** Area of the piece's contact with the ground, in square metres. */
  baseSupport?: number;
  /** Largest contact area the piece would have resting on a side. */
  sideSupport?: number;
  /** Each animation clip, played from start to end. */
  clips?: GodotClip[];
  /** The collision shapes it imported at rest, and the box around them. */
  collision?: { shapes: GodotShape[]; min: number[]; max: number[] };
}

/** A collision shape as Godot imported it. */
export interface GodotShape {
  /** Its Godot class, such as BoxShape3D. */
  class: string;
  /** The class of the body it is on: StaticBody3D, or AnimatableBody3D for a skinned piece. */
  body: string;
  /** The mesh it should follow, by Godot node name; absent for the shape of the still parts. */
  part?: string;
  /** The box around a moving shape at rest. */
  min?: number[];
  max?: number[];
  /** How far a moving shape strayed from its part at rest, at its worst across every clip. */
  drift?: { move: number; turn: number; clip: string };
}

/** How far a clip moved the parts from rest when Godot played it. */
export interface GodotClip {
  name: string;
  seconds: number;
  tracks: number;
  /** Furthest any part moved, in metres. */
  move: number;
  /** Furthest any part turned, in degrees. */
  turn: number;
  /** Lowest point any part reached, in metres. */
  lowest: number;
  /** Highest weight any expression reached, from 0 to 1. Older reports have none. */
  expression?: number;
  /** How far the standard humanoid's Root bone travelled, in metres: root motion. */
  rootTravel?: number;
  errors: string[];
}

/** How another humanoid's clips played on a piece in Godot. */
export interface GodotShared {
  /** The piece that played them, and the piece they came from. */
  id: string;
  source: string;
  /** The source's bones the piece lacks, those under another parent, and those resting turned. */
  missing: string[];
  parents: string[];
  rest: Array<{ bone: string; degrees: number }>;
  /** Each clip both pieces have, as the source keys it. */
  clips: Array<{
    name: string;
    /** Bones the clip keys that the piece lacks. */
    unbound: string[];
    lowest: number;
    /** Furthest the lowest point strays from the piece's own version of the clip, in metres. */
    groundDifference: number;
  }>;
  errors: string[];
}

/** One clip as Godot played it from the GLB, and whether the FBX copy has it. */
export interface ClipCheck {
  name: string;
  loop: boolean;
  seconds: number;
  move: number | null;
  turn: number | null;
  lowest: number | null;
  fbx: boolean | null;
  /** Root motion: how far Godot moved the Root bone, in metres. */
  rootTravel?: number | null;
}

export interface PieceCheck {
  modelId: string;
  name: string;
  revisionId: string;
  file: string;
  status: "pass" | "warn" | "fail";
  issues: string[];
  importErrors: string[];
  triangles: number | null;
  /** The limit the triangles are held to; reports saved before budgets have none. */
  triangleBudget?: TriangleBudget;
  materials: number | null;
  /** Width (X), height (Y) and depth (Z) in metres. */
  dimensions: [number, number, number] | null;
  /** Lowest point, in metres. */
  baseHeight: number | null;
  /** Centre of the X/Z bounds, in metres. */
  footprintCentre: [number, number] | null;
  lyingOnSide: boolean | null;
  /** The pivot the piece was held to instead of the bottom centre. */
  pivot?: DeclaredPivot;
  /** The kit cells the piece was held to. */
  grid?: KitGrid;
  /** Reports saved before pivots could be declared. */
  footprintException?: string;
  /** Animated pieces only. */
  clips?: ClipCheck[];
  /** What the piece collides as in a release; reports saved before collision have none. */
  collision?: GlbCollision;
  /** The standard skeleton the piece declares. */
  skeleton?: StandardSkeleton;
  /** Another humanoid's clips, played on this piece in Godot. */
  shared?: {
    from: string;
    clips: Array<{ name: string; lowest: number; groundDifference: number }>;
  };
}

export interface PackCheckReport {
  schemaVersion: 1;
  packId: string;
  packName: string;
  checkedAt: string;
  godotVersion: string;
  pieces: PieceCheck[];
  /** Models that are not finished or have no selected version. */
  skipped: Array<{ modelId: string; name: string; reason: string }>;
}

export interface CheckPiece {
  modelId: string;
  name: string;
  revisionId: string;
  file: string;
  triangleBudget: TriangleBudget;
  /** The GLB's clips, which Godot must play from both the GLB and the FBX copy. */
  clips?: GlbClip[];
  /** The collision added to the GLB Godot measures, which it must import. */
  collision?: GlbCollision;
  pivot?: DeclaredPivot;
  grid?: KitGrid;
  /** The plan gives its size, so the build checks have measured that. */
  sized?: true;
  skeleton?: StandardSkeleton;
  /** Where the GLB's skeleton misses the standard it declares. */
  skeletonIssues?: string[];
}

/** Finished models are checked at their selected version; the rest are listed as skipped. */
export function planPackCheck(pack: Pack): {
  pieces: CheckPiece[];
  skipped: PackCheckReport["skipped"];
} {
  const pieces: CheckPiece[] = [];
  const skipped: PackCheckReport["skipped"] = [];
  for (const model of pack.models) {
    const revision = selectedRevision(model);
    if (model.status !== "ready")
      skipped.push({ modelId: model.id, name: model.name, reason: "Not marked ready." });
    else if (!revision)
      skipped.push({ modelId: model.id, name: model.name, reason: "No selected version." });
    else
      pieces.push({
        modelId: model.id,
        name: model.name,
        revisionId: revision.id,
        file: revision.path,
        triangleBudget: effectiveTriangleBudget(pack, model),
        ...(model.acceptance?.pivot ? { pivot: model.acceptance.pivot } : {}),
        ...(model.acceptance?.grid ? { grid: model.acceptance.grid } : {}),
        ...(model.acceptance?.size ? { sized: true as const } : {}),
        ...(model.acceptance?.skeleton ? { skeleton: model.acceptance.skeleton } : {}),
      });
  }
  return { pieces, skipped };
}

// "|| 0" turns -0 into 0.
const round = (value: number) => Math.round(value * 10_000) / 10_000 || 0;
const cm = (metres: number) => `${(metres * 100).toFixed(1)} cm`;

/** Why the lowest point is too far from the origin, if it is. */
export function baseIssue(baseHeight: number): string | undefined {
  if (Math.abs(baseHeight) > ORIGIN_TOLERANCE)
    return `Base is ${cm(Math.abs(baseHeight))} ${baseHeight < 0 ? "below" : "above"} the origin (limit ${cm(ORIGIN_TOLERANCE)}).`;
}

/** Why the X/Z bounds centre is too far from the origin, if it is. */
export function footprintIssue(centre: [number, number]): string | undefined {
  const offset = Math.hypot(centre[0], centre[1]);
  if (offset > ORIGIN_TOLERANCE)
    return `Footprint centre is ${cm(offset)} from the origin (limit ${cm(ORIGIN_TOLERANCE)}).`;
}

/** Ends what is wrong with the place of a model that declares no pivot. */
const undeclaredPivot =
  "It declares no pivot, so it is held to its bottom centre, as a piece that stands on the ground.";
/** Whether an issue may go away by declaring where a model hangs, flies or turns. */
export const lacksPivot = (issue: string): boolean => issue.endsWith(undeclaredPivot);

/**
 * Where the origin misses the model's pivot: the bottom centre, or the pivot it
 * declares. `min` and `max` are the file's own Y-up bounds, whose Z is Blender's -Y.
 */
export function pivotIssues(
  min: readonly number[],
  max: readonly number[],
  pivot: DeclaredPivot | undefined,
): string[] {
  if (pivot)
    return declaredPivotIssues(pivot, {
      min: [min[0]!, -max[2]!, min[1]!],
      max: [max[0]!, -min[2]!, max[1]!],
    });
  const centre: [number, number] = [(min[0]! + max[0]!) / 2, (min[2]! + max[2]!) / 2];
  const issue = [baseIssue(min[1]!), footprintIssue(centre)].filter(Boolean).join(" ");
  return issue ? [`${issue} ${undeclaredPivot}`] : [];
}

/** `min` and `max` are the file's own Y-up bounds, whose Z is Blender's -Y. */
export function kitGridIssues(
  min: readonly number[],
  max: readonly number[],
  grid: KitGrid | undefined,
): string[] {
  return grid
    ? gridIssues(grid, {
        min: [min[0]!, -max[2]!, min[1]!],
        max: [max[0]!, -min[2]!, max[1]!],
      })
    : [];
}

/** Why the largest dimension suggests a wrong export scale, if it does. */
export function scaleIssue(dimensions: [number, number, number]): string | undefined {
  const largest = Math.max(...dimensions);
  if (largest < PLAUSIBLE_SIZE[0] || largest > PLAUSIBLE_SIZE[1])
    return `Largest dimension is ${round(largest)} m, outside the plausible ${PLAUSIBLE_SIZE[0]}–${PLAUSIBLE_SIZE[1]} m; check the export scale.`;
}

/**
 * Lying on its side: a side offers a clearly larger flat contact than the base.
 * Pieces without a flat base or side, such as foliage, are never flagged.
 */
function lyingOnSide(base: number, side: number): boolean {
  return side >= 0.05 && side > base * 1.25;
}

/**
 * Each clip must import and move something in Godot, from the GLB and from the
 * FBX copy. `fbx` is the copy's measurement, or why the copy could not be made.
 */
function checkClips(
  expected: GlbClip[],
  measured: GodotMeasurement,
  fbx: GodotMeasurement | { error: string } | undefined,
  failures: string[],
  warnings: string[],
): ClipCheck[] {
  const fbxClips = fbx && "id" in fbx ? new Set(fbx.clips?.map((clip) => clip.name)) : null;
  const fbxPlayed = fbx && "id" in fbx ? (fbx.clips ?? []) : [];
  if (fbx && "error" in fbx) failures.push(`Could not make the FBX copy: ${fbx.error}`);
  else if (fbx?.importErrors.length)
    failures.push(
      `Godot reported ${fbx.importErrors.length} FBX import ${fbx.importErrors.length === 1 ? "error" : "errors"}.`,
    );
  for (const clip of fbx && "id" in fbx ? (fbx.clips ?? []) : [])
    if (clip.errors.length)
      failures.push(`Godot reported errors playing ${clip.name} from the FBX.`);
  return expected.map((clip) => {
    const played = measured.clips?.find((item) => item.name === clip.name);
    if (fbxClips && !fbxClips.has(clip.name))
      failures.push(`The FBX copy has no ${clip.name} clip.`);
    if (!played) {
      failures.push(`Godot did not import the ${clip.name} clip.`);
      return {
        ...clip,
        move: null,
        turn: null,
        lowest: null,
        fbx: fbxClips?.has(clip.name) ?? null,
      };
    }
    if (played.errors.length)
      failures.push(
        `Godot reported ${played.errors.length} ${played.errors.length === 1 ? "error" : "errors"} playing ${clip.name}.`,
      );
    const expression = (played.expression ?? 0) >= CLIP_STILL_EXPRESSION;
    if (played.move < CLIP_STILL.move && played.turn < CLIP_STILL.turn && !expression)
      failures.push(`${clip.name} moves nothing in Godot.`);
    const inFbx = fbxPlayed.find((item) => item.name === clip.name);
    if (expression && inFbx && (inFbx.expression ?? 0) < CLIP_STILL_EXPRESSION)
      failures.push(`The FBX copy's ${clip.name} clip loses its expressions.`);
    if (played.lowest < -CLIP_GROUND_TOLERANCE)
      warnings.push(`${clip.name} takes a part ${cm(-played.lowest)} below the ground.`);
    if (Math.abs(played.seconds - clip.seconds) > 0.05)
      warnings.push(
        `${clip.name} lasts ${round(played.seconds)} s in Godot but ${round(clip.seconds)} s in the GLB.`,
      );
    // Root motion is ordinary Root bone animation, which every file must carry alike.
    const travel = clip.rootMotion?.distance ?? 0;
    if (
      played.rootTravel !== undefined &&
      Math.abs(played.rootTravel - travel) > ROOT_TRAVEL_TOLERANCE
    )
      warnings.push(
        `${clip.name}'s Root travels ${round(played.rootTravel)} m in Godot but ${round(travel)} m in the GLB.`,
      );
    if (
      inFbx?.rootTravel !== undefined &&
      Math.abs(inFbx.rootTravel - travel) > ROOT_TRAVEL_TOLERANCE
    )
      failures.push(
        `The FBX copy's ${clip.name} clip moves Root ${round(inFbx.rootTravel)} m, but the GLB's ${round(travel)} m.`,
      );
    return {
      ...clip,
      move: round(played.move),
      turn: Math.round(played.turn * 10) / 10,
      lowest: round(played.lowest),
      fbx: fbxClips?.has(clip.name) ?? null,
      ...(played.rootTravel !== undefined && (travel || played.rootTravel > 0.001)
        ? { rootTravel: round(played.rootTravel) }
        : {}),
    };
  });
}

/** A glTF node name as Godot names the node it imports. */
const godotName = (name: string) => name.replace(/[.:@/"%]/g, "_");

/**
 * Godot must import the shapes the GLB carries, each on the kind of body it was given;
 * a moving part's must stay with the part through every clip, and together they must fit
 * the mesh at rest.
 */
function checkCollision(
  expected: GlbCollision,
  measured: GodotMeasurement,
  failures: string[],
  warnings: string[],
): void {
  const { collision } = measured;
  // A shape fitted without the cards matches what it was fitted to, such as a trunk.
  const { min, max } = expected.fitted ?? measured;
  const failed = failures.length;
  const shapes = collision?.shapes ?? [];
  if (
    expected.shape &&
    !shapes.some(
      (shape) =>
        shape.body === "StaticBody3D" &&
        !shape.part &&
        shape.class === COLLISION_GODOT_CLASSES[expected.shape!],
    )
  )
    failures.push(`Godot did not import its ${SHAPE_LABELS[expected.shape]} collision.`);
  const moving = shapes.filter((shape) => shape.part);
  for (const item of expected.moving ?? []) {
    const at = moving.findIndex(
      (shape) =>
        shape.class === COLLISION_GODOT_CLASSES[item.shape] &&
        shape.body === (item.part ? "StaticBody3D" : "AnimatableBody3D") &&
        (!item.part || shape.part === godotName(item.part)),
    );
    const on = item.part ? ` on ${item.part}` : "";
    if (at < 0) {
      failures.push(`Godot did not import the ${SHAPE_LABELS[item.shape]} collision${on}.`);
      continue;
    }
    const shape = moving.splice(at, 1)[0]!;
    const { drift } = shape;
    if (drift && (drift.move > COLLISION_FOLLOW.move || drift.turn > COLLISION_FOLLOW.turn))
      failures.push(
        `The collision${on} strays ${cm(drift.move)} and ${Math.round(drift.turn * 10) / 10}° from it in ${drift.clip}.`,
      );
    // Following its part proves nothing if it started in the wrong place: at rest it
    // must sit on what it covers. A capsule leaves the limbs out, so only its height counts.
    if (!item.min || !item.max || !shape.min || !shape.max) continue;
    const size = Math.max(...item.max.map((high, axis) => high - item.min![axis]!));
    const limit = Math.max(COLLISION_FIT.metres, COLLISION_FIT.share * size);
    const off = Math.max(
      ...(item.shape === "capsule" ? [1] : [0, 1, 2]).flatMap((axis) => [
        Math.abs(item.min![axis]! - shape.min![axis]!),
        Math.abs(item.max![axis]! - shape.max![axis]!),
      ]),
    );
    if (off > limit)
      warnings.push(
        `The collision${on || " on its root"} is ${cm(off)} off what it covers at rest (limit ${cm(limit)}).`,
      );
  }
  if (failures.length > failed || !collision || !min || !max) return;
  const largest = Math.max(...max.map((high, axis) => high - min[axis]!));
  const allowed = Math.max(COLLISION_FIT.metres, COLLISION_FIT.share * largest);
  // A skinned body's capsule leaves the limbs out on purpose; only its height must fit.
  const axes = expected.moving?.some((item) => item.shape === "capsule") ? [1] : [0, 1, 2];
  const offset = Math.max(
    ...axes.flatMap((axis) => [
      Math.abs(min[axis]! - collision.min[axis]!),
      Math.abs(max[axis]! - collision.max[axis]!),
    ]),
  );
  if (offset > allowed)
    warnings.push(`Collision shape is ${cm(offset)} off the mesh's bounds (limit ${cm(allowed)}).`);
}

/**
 * Another humanoid's clips must play on the piece: the standard bones all there, under the
 * same parents and resting the same way, every bone a clip keys found, and the feet meeting
 * the ground where the piece's own version of each clip puts them.
 */
function checkShared(
  shared: { result: GodotShared; from: string; clips: string[] },
  height: number | null,
  ownClips: string[],
  failures: string[],
  warnings: string[],
): NonNullable<PieceCheck["shared"]> {
  const { result, from } = shared;
  const standard = (bone: string) => bone in HUMANOID_BONES;
  const missing = result.missing.filter(standard);
  const parents = result.parents.filter(standard);
  const rest = result.rest.filter((item) => standard(item.bone));
  if (result.errors.length)
    failures.push(`Godot reported errors playing ${from}'s clips: ${result.errors[0]}`);
  if (missing.length)
    failures.push(
      `Lacks ${from}'s standard bones ${missing.slice(0, 6).join(", ")}, so their clips can't play on it.`,
    );
  if (parents.length)
    failures.push(`Its ${parents.slice(0, 6).join(", ")} hang from other bones than ${from}'s.`);
  if (rest.length)
    failures.push(
      `Its bones rest turned from ${from}'s (${rest
        .slice(0, 4)
        .map((item) => `${item.bone} ${Math.round(item.degrees)}°`)
        .join(", ")}), so ${from}'s clips pose them wrongly.`,
    );
  const allowed = Math.max(SHARED_GROUND_FIT.metres, SHARED_GROUND_FIT.share * (height ?? 0));
  for (const clip of result.clips) {
    if (clip.unbound.length)
      failures.push(
        `${from}'s ${clip.name} keys bones it lacks: ${clip.unbound.slice(0, 6).join(", ")}.`,
      );
    if (clip.groundDifference > allowed)
      warnings.push(
        `${from}'s ${clip.name}, played on it, puts its lowest point ${cm(clip.groundDifference)} from where its own ${clip.name} does (limit ${cm(allowed)}).`,
      );
  }
  const lacking = shared.clips.filter((name) => !ownClips.includes(name));
  if (lacking.length)
    warnings.push(
      `Lacks clips ${from} has, so the two don't share them: ${lacking.slice(0, 6).join(", ")}.`,
    );
  return {
    from,
    clips: result.clips.map((clip) => ({
      name: clip.name,
      lowest: round(clip.lowest),
      groundDifference: round(clip.groundDifference),
    })),
  };
}

export function checkPiece(
  piece: CheckPiece,
  measured: GodotMeasurement,
  fbx?: GodotMeasurement | { error: string },
  /** Another humanoid's clips played on this piece: what Godot found, whose they are and its clips. */
  shared?: { result: GodotShared; from: string; clips: string[] },
): PieceCheck {
  const failures: string[] = [];
  const warnings: string[] = [];
  const { clips: expected, collision: _collision, skeletonIssues, ...identity } = piece;
  const result: PieceCheck = {
    ...identity,
    status: "pass",
    issues: [],
    importErrors: measured.importErrors,
    triangles: measured.triangles ?? null,
    materials: measured.materials ?? null,
    dimensions: null,
    baseHeight: null,
    footprintCentre: null,
    lyingOnSide: null,
  };
  const expectedName = releaseSlug(piece.name);
  if (measured.rootName !== undefined && measured.rootName !== expectedName)
    failures.push(`Godot named the root "${measured.rootName}" instead of "${expectedName}".`);
  // FBXDocument leaves the root unnamed when the editor will use the file stem.
  if (fbx && "id" in fbx && fbx.rootName && fbx.rootName !== expectedName)
    failures.push(`Godot named the FBX root "${fbx.rootName}" instead of "${expectedName}".`);
  if (measured.importErrors.length)
    failures.push(
      `Godot reported ${measured.importErrors.length} import ${measured.importErrors.length === 1 ? "error" : "errors"}.`,
    );
  const { triangleBudget } = piece;
  if (measured.triangles !== undefined && measured.triangles > triangleBudget.triangles)
    failures.push(
      `Triangles: ${measured.triangles.toLocaleString("en-US")} of ${triangleBudget.triangles.toLocaleString("en-US")} (${budgetSourceLabel[triangleBudget.source]}).`,
    );
  const { min, max } = measured;
  if (!min || !max) {
    if (!measured.importErrors.length) failures.push("Godot found no mesh geometry.");
  } else {
    const dimensions = min.map((low, axis) => round(max[axis]! - low)) as [number, number, number];
    const centre: [number, number] = [round((min[0] + max[0]) / 2), round((min[2] + max[2]) / 2)];
    result.dimensions = dimensions;
    result.baseHeight = round(min[1]);
    result.footprintCentre = centre;
    // A door or a wall is meant to stand on its narrow edge, and its pivot or grid says how.
    result.lyingOnSide =
      !piece.pivot &&
      !piece.grid &&
      lyingOnSide(measured.baseSupport ?? 0, measured.sideSupport ?? 0);

    failures.push(...pivotIssues(min, max, piece.pivot), ...kitGridIssues(min, max, piece.grid));
    // A coin is 2 cm. Where the plan says how large it is, that is what its builds are held to.
    const scale = piece.sized ? undefined : scaleIssue(dimensions);
    if (scale) warnings.push(scale);
    if (result.lyingOnSide)
      warnings.push("Looks like it is lying on its side: a side is flatter than the base.");
  }
  if (expected?.length || fbx) {
    result.clips = checkClips(expected ?? [], measured, fbx, failures, warnings);
    result.importErrors = [
      ...result.importErrors,
      ...(measured.clips ?? []).flatMap((clip) =>
        clip.errors.map((error) => `${clip.name}: ${error}`),
      ),
      ...(fbx && "id" in fbx
        ? [
            ...fbx.importErrors.map((error) => `FBX: ${error}`),
            ...(fbx.clips ?? []).flatMap((clip) =>
              clip.errors.map((error) => `FBX ${clip.name}: ${error}`),
            ),
          ]
        : []),
    ];
  }
  failures.push(...(skeletonIssues ?? []));
  if (shared)
    result.shared = checkShared(
      shared,
      result.dimensions?.[1] ?? null,
      (expected ?? []).map((clip) => clip.name),
      failures,
      warnings,
    );
  if (piece.collision) {
    result.collision = piece.collision;
    if (!measured.importErrors.length)
      checkCollision(piece.collision, measured, failures, warnings);
  }
  result.issues = [...failures, ...warnings];
  result.status = failures.length ? "fail" : warnings.length ? "warn" : "pass";
  return result;
}
