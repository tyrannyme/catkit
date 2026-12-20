import type { GlbComplexity } from "./glb-complexity.ts";
import { type Acceptance, describePivot } from "./model-review.ts";
import { kitGridIssues, pivotIssues, scaleIssue } from "./pack-check.ts";
import { releaseSlug } from "./project-exports.ts";
import { budgetSourceLabel, type TriangleBudget } from "./triangle-budget.ts";

/** Words that mark a working copy rather than a finished piece. */
const WORKING_WORDS = /^(v\d+|final|copy|wip|draft|temp|tmp|test|untitled)$/;
/** Names Blender and other tools give new objects. */
const DEFAULT_NAMES = /^(cube|sphere|cylinder|cone|plane|mesh|object|model|scene)(-\d+)*$/;

export type RuleStatus = "pass" | "warn" | "fail";

export interface RuleResult {
  rule: "triangles" | "scale" | "pivot" | "grid" | "name" | "material";
  label: string;
  status: RuleStatus;
  detail: string;
  /** The detail without anything specific to this model, so identical problems group. */
  shared?: string;
}

const count = (value: number) => value.toLocaleString("en-US");
const metres = (dimensions: number[]) => dimensions.map((value) => value.toFixed(2)).join(" × ");

export function triangleRule(triangles: number, budget: TriangleBudget): RuleResult {
  const within = triangles <= budget.triangles;
  return {
    rule: "triangles",
    label: "Triangles under budget",
    status: within ? "pass" : "fail",
    detail: `${count(triangles)} of ${count(budget.triangles)} (${budgetSourceLabel[budget.source]}).`,
    ...(within ? {} : { shared: "Over its budget." }),
  };
}

type Bounds = NonNullable<GlbComplexity["bounds"]>;
const dimensionsOf = ({ min, max }: Bounds) =>
  min.map((low, axis) => max[axis]! - low) as [number, number, number];

/** `sized`: the plan says how large the model is, however small, and its checks hold it to that. */
export function scaleRule(bounds: Bounds | undefined, sized = false): RuleResult {
  const rule = { rule: "scale", label: "Scale in metres" } as const;
  if (!bounds)
    return { ...rule, status: "fail", detail: "The model's size could not be measured." };
  const dimensions = dimensionsOf(bounds);
  const issue = sized ? undefined : scaleIssue(dimensions);
  return issue
    ? { ...rule, status: "fail", detail: issue, shared: "Check the export scale." }
    : { ...rule, status: "pass", detail: `${metres(dimensions)} m.` };
}

export function pivotRule(pivot: Acceptance["pivot"], bounds: Bounds | undefined): RuleResult {
  const rule = {
    rule: "pivot",
    label: pivot ? "Pivot as declared" : "Pivot at the base",
  } as const;
  if (!bounds)
    return { ...rule, status: "fail", detail: "The model's bounds could not be measured." };
  const issues = pivotIssues(bounds.min, bounds.max, pivot);
  if (issues.length)
    return {
      ...rule,
      status: "fail",
      detail: issues.join(" "),
      shared: pivot
        ? "Move the origin to the declared pivot."
        : "Move the origin to the bottom centre, or declare the pivot of a piece that hangs, flies or turns elsewhere.",
    };
  return {
    ...rule,
    status: "pass",
    detail: pivot
      ? `${describePivot(pivot) || "No axis held"}: ${pivot.reason}`
      : "Base and footprint centre on the origin.",
  };
}

export function gridRule(grid: Acceptance["grid"], bounds: Bounds | undefined): RuleResult {
  const rule = { rule: "grid", label: "Fits the kit grid" } as const;
  if (!bounds)
    return { ...rule, status: "fail", detail: "The model's bounds could not be measured." };
  const issues = kitGridIssues(bounds.min, bounds.max, grid);
  if (issues.length)
    return {
      ...rule,
      status: "fail",
      detail: issues.join(" "),
      shared: "Resize it to whole cells of the grid.",
    };
  const cells = Object.entries(grid ?? {})
    .map(([axis, cell]) => `${axis.toUpperCase()} ${cell} m`)
    .join(", ");
  return { ...rule, status: "pass", detail: `Whole cells of ${cells}.` };
}

/**
 * The name must export as a clean kebab-case file name without losing anything: only
 * letters, digits, spaces and hyphens, no leftover tool default and no version words.
 */
export function nameRule(name: string): RuleResult {
  const rule = { rule: "name", label: "File name" } as const;
  const stem = releaseSlug(name);
  const file = `${stem}.glb`;
  const fail = (reason: string) => ({
    ...rule,
    status: "fail" as const,
    detail: `Exports as ${file}. ${reason}`,
    shared: reason,
  });
  if (!/^[A-Za-z0-9]+(?:[ -][A-Za-z0-9]+)*$/.test(name.trim()))
    return fail(
      "Use only Latin letters, digits, single spaces and hyphens, so the name exports as is.",
    );
  if (stem.length < 3 || stem.length > 48) return fail("Use a name of 3 to 48 characters.");
  if (DEFAULT_NAMES.test(stem)) return fail("Give the piece a descriptive name.");
  const working = stem.split("-").find((word) => WORKING_WORDS.test(word));
  if (working) return fail(`Drop “${working}”: releases pin versions, names don't.`);
  return { ...rule, status: "pass", detail: `Exports as ${file}.` };
}

const maxFlatColours = 8;

/**
 * Materials placed copies can recolour per palette colour: one palette atlas, or a few flat
 * colours and tiling surfaces, each its own colour slot. Only warns.
 */
export function materialRule(
  materials: number,
  untextured: number,
  painted = 0,
  /** Cutout card materials: alpha mode is per material, so cards need one of their own. */
  cutouts = 0,
  /** Different base colour textures: materials that share one atlas count once. */
  textures = materials - untextured,
  /** Materials whose texture repeats over a surface, such as wood grain. */
  tiling = 0,
  noTextures = false,
): RuleResult {
  const rule = { rule: "material", label: "Palette materials" } as const;
  const cards = Math.min(cutouts, 1);
  if (cards && materials === 1)
    return { ...rule, status: "pass", detail: "One cutout material for its cards." };
  if (materials - cards === 1 && untextured === 0)
    return {
      ...rule,
      status: "pass",
      detail:
        (painted
          ? "One painted texture, not the palette atlas: placed copies can tint it only as a whole, not per palette colour."
          : "One textured material.") +
        (cards
          ? " Its cards have a cutout material of their own, as alpha mode is per material."
          : ""),
    };
  // A flat colour per material tints per colour like an atlas column; past a handful the
  // draw calls cost more than an atlas would.
  // One texture may sit among them, such as printed eyes and markings. Materials that differ
  // only in their finish, such as glass and brass, can share the atlas.
  const textured = materials - untextured - tiling - cards;
  const surfaces = [
    ...(untextured ? [`${untextured} flat ${untextured === 1 ? "colour" : "colours"}`] : []),
    ...(tiling ? [`${tiling} tiling ${tiling === 1 ? "surface" : "surfaces"}`] : []),
  ].join(" and ");
  if (textured > 1 && textures - cards === 1 && materials <= maxFlatColours)
    return {
      ...rule,
      status: "pass",
      detail: `${textured} materials share one texture${surfaces && `, beside ${surfaces}`}.`,
    };
  if (
    materials > 0 &&
    (materials <= maxFlatColours || (noTextures && materials === untextured)) &&
    textured <= 1
  )
    return {
      ...rule,
      status: "pass",
      detail:
        `${surfaces}, each its own colour slot` +
        (textured ? ", and one textured material for the rest." : "."),
    };
  const flat = surfaces && ` (${surfaces})`;
  // The counts differ per model; the advice is what groups.
  return {
    ...rule,
    status: "warn",
    ...(materials > maxFlatColours
      ? { shared: `Over ${maxFlatColours} materials; use one palette-atlas material.` }
      : materials > 1
        ? {
            shared:
              "Use one palette-atlas material, or flat colours and tiling surfaces with at most one more texture.",
          }
        : {}),
    detail:
      materials === 0
        ? "No material."
        : materials === 1
          ? "One material, but it has no atlas texture."
          : materials > maxFlatColours
            ? `${materials} materials${flat}; past ${maxFlatColours}, use one palette-atlas material.`
            : `${materials} materials${flat}; use one palette-atlas material, or flat colours and tiling surfaces with at most one more texture.`,
  };
}

export interface ModelRuleCheck {
  status: RuleStatus;
  rules: RuleResult[];
}

export function checkModelRules(
  model: { name: string; acceptance?: Acceptance },
  complexity: Pick<
    GlbComplexity,
    "triangles" | "bounds" | "uniqueMaterials" | "untexturedMaterials"
  > &
    Partial<
      Pick<
        GlbComplexity,
        "paintedMaterials" | "cutoutMaterials" | "colorTextures" | "tilingMaterials"
      >
    >,
  budget: TriangleBudget,
  noTextures = false,
): ModelRuleCheck {
  const rules = [
    triangleRule(complexity.triangles, budget),
    scaleRule(complexity.bounds, !!model.acceptance?.size),
    pivotRule(model.acceptance?.pivot, complexity.bounds),
    ...(model.acceptance?.grid ? [gridRule(model.acceptance.grid, complexity.bounds)] : []),
    nameRule(model.name),
    materialRule(
      complexity.uniqueMaterials,
      complexity.untexturedMaterials,
      complexity.paintedMaterials,
      complexity.cutoutMaterials,
      complexity.colorTextures,
      complexity.tilingMaterials,
      noTextures,
    ),
  ];
  const status = rules.some((rule) => rule.status === "fail")
    ? "fail"
    : rules.some((rule) => rule.status === "warn")
      ? "warn"
      : "pass";
  return { status, rules };
}
