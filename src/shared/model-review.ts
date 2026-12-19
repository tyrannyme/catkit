import { z } from "zod";
import { STANDARD_SKELETONS } from "./humanoid.ts";

const partName = z.string().trim().min(1).max(120);
const pair = z.tuple([partName, partName]);
// Strict tool schemas make models send null for every unused field.
const optional = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

/** Which point of the model's bounds sits on the origin along one axis. */
const pivotAnchor = z.enum(["min", "center", "max", "any"]);
type PivotAnchor = z.infer<typeof pivotAnchor>;

/** The pivot a model declares instead of the usual bottom centre, on Blender's Z-up axes. */
export type DeclaredPivot = { x: PivotAnchor; y: PivotAnchor; z: PivotAnchor; reason: string };

/** The base and footprint centre, or a declared pivot, must be this close to the origin, in metres. */
export const ORIGIN_TOLERANCE = 0.01;

/** The cell sizes a kit piece declares along each axis, in metres, on Blender's Z-up axes. */
export type KitGrid = { x?: number; y?: number; z?: number };

/** A kit piece may miss a whole number of cells by this much, in metres: past it a gap shows. */
export const GRID_TOLERANCE = 0.002;

/**
 * Machine-checkable criteria the builder declares for a model. They run with
 * CatKit's automatic checks after every build, and setting ready requires them.
 * Part names match Blender object names, ignoring case and Blender's ".001"
 * suffixes; a trailing * matches every name that starts with the rest.
 */
export const acceptanceSchema = z.object({
  maxMaterials: optional(z.number().int().positive()),
  size: optional(
    z.object({
      width: optional(z.number().positive()).describe("X in meters."),
      depth: optional(z.number().positive()).describe("Y in meters."),
      height: optional(z.number().positive()).describe("Z in meters."),
      tolerance: optional(z.number().min(0.01).max(1)).describe("Fraction, 0.1 by default."),
    }),
  ),
  requiredParts: optional(z.array(partName).max(40)),
  mustTouch: optional(z.array(pair).max(40)).describe(
    "Each part matching the first name must touch one matching the second.",
  ),
  mustNotIntersect: optional(z.array(pair).max(40)),
  allowedGaps: optional(z.array(pair).max(40)),
  inwardParts: optional(z.array(partName).max(40)),
  separateParts: optional(z.array(partName).max(40)).describe(
    "Parts meant to float or stand apart, such as a halo or sparks; the floating check skips them.",
  ),
  voxelSize: optional(z.number().min(0.001).max(10)).describe(
    "Voxel models only: meters per voxel, the pack's one voxel size (such as 0.0625). The checks then require every face on an axis and every vertex on that grid.",
  ),
  edges: optional(
    z.object({
      xMin: optional(partName),
      xMax: optional(partName),
      yMin: optional(partName),
      yMax: optional(partName),
    }),
  ).describe(
    "Ground tiles: names the sides; those of one name must match across the pack. Needs equal grid.x and grid.y. The pivot is the cell centre at level 0.",
  ),
  grid: optional(
    z.object({
      x: optional(z.number().positive().max(100)),
      y: optional(z.number().positive().max(100)),
      z: optional(z.number().positive().max(100)),
    }),
  ).describe(
    "Kit pieces and ground tiles: the cell size in meters along each axis that must tile, the same on every piece. A wall 2 m long and 3 m tall is x 2, z 3, leaving its thickness out. The checks then require a whole number of cells on those axes; leave out an axis that parts overhang. Pivot a kit piece on the corner the kit shares.",
  ),
  skeleton: optional(z.enum(STANDARD_SKELETONS)).describe(
    "humanoid: a character rigged with catkit_add_humanoid on CatKit's standard humanoid skeleton. The checks then require its bone names, hierarchy and T-pose rest, and the pack check plays its clips on the pack's other humanoids.",
  ),
  pivot: optional(
    z.object({
      x: optional(pivotAnchor).describe("Default center."),
      y: optional(pivotAnchor).describe("Default center. min is the front, -Y."),
      z: optional(pivotAnchor).describe("Default min, the base."),
      reason: z.string().trim().min(1).max(200),
    }),
  ).describe(
    "Only for a model meant to turn or mount elsewhere than its bottom centre: which point of its bounds sits on the origin along each axis, on Blender's axes, with why. A door hinged on its left edge is x min; a lamp with its back on a wall is y max, z any; a lantern hung from its top is z max; a wall kit piece on its corner is x min, y min. any leaves an axis unchecked. The checks then use this instead of the bottom centre.",
  ),
});

const pivotAxes = ["x", "y", "z"] as const;

/**
 * Where a declared pivot misses the origin. `bounds` are in meters on Blender's
 * Z-up axes, which is how the pivot is declared whatever the file's own axes.
 */
export function declaredPivotIssues(
  pivot: DeclaredPivot,
  bounds: { min: number[]; max: number[] },
): string[] {
  return pivotAxes.flatMap((axis, index) => {
    const anchor = pivot[axis];
    if (anchor === "any") return [];
    const low = bounds.min[index]!;
    const high = bounds.max[index]!;
    const value = anchor === "min" ? low : anchor === "max" ? high : (low + high) / 2;
    return Math.abs(value) > ORIGIN_TOLERANCE
      ? [
          `Declared pivot: the ${axis.toUpperCase()} ${anchor} is ${(Math.abs(value) * 100).toFixed(1)} cm from the origin (limit ${(ORIGIN_TOLERANCE * 100).toFixed(1)} cm), on Blender's axes: Z up, the front at -Y.`,
        ]
      : [];
  });
}

/**
 * Where a kit piece misses a whole number of cells. `bounds` are in meters on Blender's
 * Z-up axes, as the grid is declared.
 */
export function gridIssues(grid: KitGrid, bounds: { min: number[]; max: number[] }): string[] {
  return pivotAxes.flatMap((axis, index) => {
    const cell = grid[axis];
    if (cell === undefined) return [];
    const size = bounds.max[index]! - bounds.min[index]!;
    const cells = Math.max(1, Math.round(size / cell));
    const off = Math.abs(size - cells * cell);
    return off > GRID_TOLERANCE
      ? [
          `Kit grid: ${axis.toUpperCase()} is ${size.toFixed(3)} m, ${(off * 100).toFixed(1)} cm off ${cells} of its ${cell} m ${cells === 1 ? "cell" : "cells"} (limit ${(GRID_TOLERANCE * 100).toFixed(1)} cm), on Blender's axes: Z up.`,
        ]
      : [];
  });
}

/** "X min, Z min" for the axes the pivot holds. */
export function describePivot(pivot: DeclaredPivot): string {
  return pivotAxes
    .filter((axis) => pivot[axis] !== "any")
    .map((axis) => `${axis.toUpperCase()} ${pivot[axis]}`)
    .join(", ");
}

type Defined<T> = { [K in keyof T]-?: Exclude<T[K], null | undefined> };
export type Acceptance = Partial<
  Omit<Defined<z.infer<typeof acceptanceSchema>>, "size" | "pivot" | "grid" | "edges"> & {
    size: Partial<Defined<NonNullable<z.infer<typeof acceptanceSchema>["size"]>>>;
    pivot: DeclaredPivot;
    grid: KitGrid;
    edges: Partial<Record<"xMin" | "xMax" | "yMin" | "yMax", string>>;
  }
>;

/** Drops nulls and empty lists, so an unused field never reads as a criterion. */
export function cleanAcceptance(input: z.infer<typeof acceptanceSchema>): Acceptance {
  const clean = (value: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(value).filter(
        ([, item]) => item !== null && item !== undefined && !(Array.isArray(item) && !item.length),
      ),
    );
  const { size, pivot, grid, edges, ...rest } = clean(input) as Omit<
    Acceptance,
    "size" | "pivot" | "grid" | "edges"
  > & {
    size?: Record<string, unknown>;
    pivot?: z.infer<typeof acceptanceSchema>["pivot"];
    edges?: Record<string, unknown>;
    grid?: Record<string, unknown>;
  };
  const dimensions = size ? clean(size) : {};
  const sides = edges ? clean(edges) : {};
  const cells = grid ? clean(grid) : {};
  return {
    ...rest,
    ...(Object.keys(sides).length ? { edges: sides } : {}),
    ...(Object.keys(dimensions).length ? { size: dimensions } : {}),
    ...(Object.keys(cells).length ? { grid: cells } : {}),
    ...(Object.keys(sides).length
      ? { pivot: { x: "center", y: "center", z: "any", reason: "Tile centre at level zero" } }
      : pivot
        ? {
            pivot: {
              x: pivot.x ?? "center",
              y: pivot.y ?? "center",
              z: pivot.z ?? "min",
              reason: pivot.reason,
            },
          }
        : {}),
  };
}

export const faceFeatures = [
  "forehead",
  "brow",
  "hairline",
  "eyes",
  "nose",
  "mouth",
  "ears",
  "neckSeam",
] as const;
export type FaceReview = Record<(typeof faceFeatures)[number], string>;

/** One independent review, kept so the next review of the model can follow up on it. */
export type ModelReviewRecord = {
  mode: "ready" | "blockout";
  revisionId: string;
  verdict: "ready" | "revise";
  defects: string[];
  face?: FaceReview;
  reviewer: string;
  at: string;
  /** The conversation turn whose tool wrote it, so undoing that turn can set it aside. */
  turnId?: string;
  /**
   * What the verdict judged besides the revision: a hash of the brief, acceptance
   * criteria and latest request. Older records have none and are never reused.
   */
  key?: string;
  /** The same without the request; a moved copy of an approved revision keeps the approval. */
  briefKey?: string;
  /** References shown to the reviewer, including those shared across a batch. */
  referenceIds?: string[];
};

/** Reviews kept per model: enough to follow up, short enough for the prompt. */
export const keptReviews = 4;
