import { glbEdges, compareEdges, type Tile } from "../../src/shared/glb-edges.ts";
import { glbSpots } from "../../src/shared/glb-spots.ts";
import { isCardMaterial } from "../../src/shared/glb-complexity.ts";
import { createHash } from "node:crypto";
import {
  type Acceptance,
  declaredPivotIssues,
  describePivot,
  gridIssues,
  ORIGIN_TOLERANCE,
} from "../../src/shared/model-review.ts";
import { budgetSourceLabel, type TriangleBudget } from "../../src/shared/triangle-budget.ts";
import { nameRule } from "../../src/shared/model-rules.ts";
import type { GlbDocument } from "../../src/shared/glb-complexity.ts";
import { parseGlb } from "../../src/shared/glb.ts";
import { humanoidIssues } from "../../src/shared/humanoid.ts";
import type { CutoutMaterial } from "./glb-cutouts.ts";
import type { GlbValidation } from "./glb-validation.ts";

type Point = [number, number, number];

/** What scripts/blender_inspect.py measures for the checks, in Blender meters (Z up). */
export type CheckFacts = {
  objects: Array<{
    name: string;
    triangles: number;
    degenerate: number;
    /** The first triangle without area. */
    degenerateAt?: Point;
    /** Surface area in square meters. */
    area?: number;
    min: number[];
    max: number[];
  }>;
  materials: string[];
  /** Nodes without a mesh, such as a snap point. */
  empties?: string[];
  /** Connected pieces of all meshes. */
  parts: number;
  bounds?: { min: number[]; max: number[] };
  /** Distance under which parts count as touching: about a review-sheet pixel. */
  touch?: number;
  /** Object pairs closer than a tenth of the model's radius. */
  pairs?: Array<{
    parts: [string, string];
    distance: number;
    crossing: boolean;
    /** Where they cross, or halfway between where they are closest. */
    at?: Point;
    /** Extent of the smaller piece, here and below. */
    size?: number;
  }>;
  /** Groups of touching pieces that neither rest on the ground nor touch anything that does. */
  floating?: Array<{
    parts: string[];
    partCount: number;
    gap: number | null;
    above: number;
    size: number;
    at?: Point;
    /** The part it is closest to. */
    nearest?: string;
    /** Set when the rest of these parts is held: how many pieces float, where, and the material only they have. */
    loose?: { pieces: number; centre: Point; material?: string };
  }>;
  /** Coincident faces of two colours, by sample count, and the pieces' places, largest first. */
  overlaps?: Array<{
    sameColor?: boolean;
    parts: [string, string];
    samples: number;
    places?: Array<{
      samples: number;
      at: Point;
      size: number;
      /** The two faces there: each one's object, and its index among that object's triangles. */
      faces?: Array<[string, number]>;
      /** Degrees between them, and metres. */
      angle?: number;
      distance?: number;
    }>;
    placeCount?: number;
  }>;
  gaps?: Array<{ parts: [string, string]; width: number; at?: Point }>;
  inverted?: Array<{
    name: string;
    faces: number;
    inverted: number;
    open?: boolean;
    doubleSided: boolean;
    at?: Point;
    size?: number;
  }>;
  /**
   * Welded edges joining three or more faces, by object; `diagonal` of them join
   * four faces all facing different ways, two solids touching along an edge only.
   */
  nonManifold?: Array<{ name: string; edges: number; diagonal?: number; at?: Point }>;
  /**
   * Voxel evidence: non-degenerate triangles and how many face along an axis.
   * While (nearly) all do, `offsets` lists each axis's distinct vertex
   * coordinates from the model's minimum, or null past 600 of them.
   */
  grid?: {
    faces: number;
    aligned: number;
    offsets?: Array<number[] | null>;
    /** The first triangle that doesn't face along an axis. */
    sloped?: { part: string; at: Point };
  };
  /** MASK and BLEND materials, read from the GLB itself rather than measured in Blender. */
  cutouts?: CutoutMaterial[];
  ms?: number;
  /** Set instead of the measurements when they failed; the render still ran. */
  error?: string;
};

/**
 * Deterministic checks of an exported model. Errors block ready: setting ready
 * returns them as defects without rendering or asking the reviewer. Notes are
 * findings that are often intended, such as a gap or an off-centre pivot.
 */
export type ModelChecks = {
  status: "pass" | "fail" | "unavailable";
  errors: string[];
  notes: string[];
  passed: string[];
  reason?: string;
};

/** A place a check found something at, for a close-up of it. */
export type Finding = {
  kind: "floating" | "overlap" | "inside out" | "gap" | "not touching" | "crossing" | "voxel grid";
  parts: string[];
  at: Point;
  size?: number;
  /** What the check says, without what to do about it. */
  finding: string;
};

const most = 6;

const length = (meters: number) =>
  meters < 0.01
    ? `${(meters * 1000).toFixed(1)} mm`
    : meters < 1
      ? `${(meters * 100).toFixed(1)} cm`
      : `${meters.toFixed(2)} m`;
const quote = (names: string[]) => names.map((name) => `"${name}"`).join(", ");
/** A pair of parts, or two pieces of one part. */
const named = ([first, second]: string[]) =>
  first === second ? `two pieces of "${first}"` : quote([first!, second!]);
const count = (n: number) => n.toLocaleString("en-US");
const meters = (value: number) => `${+value.toPrecision(4)} m`;
/** Whether a length is a whole number of steps, within float and rounding noise. */
const steps = (value: number, step: number, slack = 0) =>
  Math.abs(value / step - Math.round(value / step)) * step <= 2e-5 + step * 1e-3 + slack;
const share = (part: number, whole: number) => {
  const percent = (100 * part) / whole;
  return `${percent < 1 ? percent.toFixed(1) : Math.round(percent)}%`;
};

/** Blender renames duplicates "Name.001"; a trailing * matches a name prefix. */
export function partMatches(pattern: string, name: string): boolean {
  const wanted = pattern.trim().toLowerCase();
  const base = name.toLowerCase().replace(/\.\d{3}$/, "");
  return wanted.endsWith("*")
    ? base.startsWith(wanted.slice(0, -1))
    : base === wanted || name.toLowerCase() === wanted;
}

const point = (at: Point) =>
  `X=${at[0].toFixed(3)}, Y=${at[1].toFixed(3)}, Z=${at[2].toFixed(3)} m`;
/** Where, in the metres and on the axes a build script writes in; the GLB itself has Y up. */
const where = (at?: Point) => (at ? ` at ${point(at)} (Blender, Z up)` : "");

/** What floats of the parts a group names, when it isn't all of them. */
const loosePieces = ({ loose, nearest, parts }: NonNullable<CheckFacts["floating"]>[number]) =>
  loose
    ? loose.pieces === 1
      ? "a loose piece of "
      : `${loose.pieces} loose pieces of `
    : nearest && parts.includes(nearest)
      ? "a piece of "
      : "";

function limited(list: string[], into: string[], more: (n: number) => string) {
  into.push(...list.slice(0, most));
  if (list.length > most) into.push(more(list.length - most));
}

export function evaluateChecks(
  facts: CheckFacts,
  validation?: GlbValidation,
  acceptance: Acceptance = {},
  triangleBudget?: TriangleBudget,
  /** The model's name, which releases hold to their file name rule. */
  name?: string,
  /** The exported GLB, whose skeleton a declared standard skeleton is checked against. */
  glb?: Uint8Array,
  /** Filled with the places the errors and notes name, errors first. */
  places: Finding[] = [],
  /** The pack's other tiles with an edge of the same name, which this one's edges must match. */
  peers: Iterable<{ name: string; tile: Tile }> = [],
): ModelChecks {
  if (facts.error) return unavailableChecks(`Measuring failed: ${facts.error}`);
  const errors: string[] = [];
  const notes: string[] = [];
  const passed: string[] = [];
  const names = facts.objects.map((object) => object.name);
  const matching = (pattern: string) => names.filter((name) => partMatches(pattern, name));
  const touch = facts.touch ?? 0;
  const doubtful: Finding[] = [];
  const place = (
    kind: Finding["kind"],
    parts: string[],
    { at, size }: { at?: Point | undefined; size?: number | undefined },
    finding: string,
    into = places,
  ) => {
    if (at) into.push({ kind, parts, at, finding, ...(size !== undefined && { size }) });
    return finding;
  };

  if (validation) {
    if (validation.status === "failed")
      notes.push(`glTF validation did not run: ${validation.error}`);
    else {
      const example = (severity: number) =>
        validation.issues
          .filter((issue) => issue.severity === severity)
          .slice(0, 2)
          .map(
            (issue) =>
              `${issue.code}: ${issue.message.replace(/\.$/, "")}${issue.in ? ` (${issue.in.join(", ")})` : ""}`,
          )
          .join("; ");
      if (validation.errors)
        errors.push(
          `glTF validation: ${count(validation.errors)} error(s), e.g. ${example(0)}. Engines may refuse or misread the file.`,
        );
      if (validation.warnings)
        notes.push(
          `glTF validation: ${count(validation.warnings)} warning(s), e.g. ${example(1)}.`,
        );
      if (!validation.errors && !validation.warnings) passed.push("glTF validation");
    }
  }

  const separate = acceptance.separateParts ?? [];
  const floating = (facts.floating ?? []).filter(
    (group) => !group.parts.every((name) => separate.some((pattern) => partMatches(pattern, name))),
  );
  limited(
    floating.map(
      (group) =>
        `${place(
          "floating",
          group.parts,
          group,
          `Floating: ${loosePieces(group)}${quote(group.parts)}${group.partCount > group.parts.length ? ` and ${group.partCount - group.parts.length} more` : ""}${group.loose ? `, ${group.loose.material ? `"${group.loose.material}", ` : ""}${length(group.size)} across and centred at ${point(group.loose.centre)},` : ""} ${group.gap === null ? "is far from every other part" : `is ${length(group.gap)} from ${!group.nearest ? "the nearest part" : group.parts.includes(group.nearest) ? "the rest of it" : quote([group.nearest])}`}${where(group.at)}`,
        )} and ${length(group.above)} above the ground, so nothing holds it up. Join it, or name it in acceptance separateParts if it is meant to stand apart.`,
    ),
    errors,
    (n) => `Floating: ${n} more groups.`,
  );
  if (!floating.length) passed.push("floating parts");

  const overlaps = (facts.overlaps ?? []).filter((item) => !item.sameColor);
  const pairOf = ({
    faces,
    angle = 0,
    distance = 0,
  }: NonNullable<(typeof overlaps)[number]["places"]>[number]) =>
    faces
      ? `, where triangles ${faces.map(([name, index]) => `${index} of "${name}"`).join(" and ")} in the exported GLB ${angle < 0.01 && distance < 1e-5 ? "lie in one plane" : `are ${+angle.toFixed(2)}° and ${+(distance * 1000).toFixed(2)} mm apart`}`
      : "";
  const sharing = (overlap: (typeof overlaps)[number], says: string, into = places) => {
    const spots = overlap.places ?? [];
    const others = (overlap.placeCount ?? spots.length) - 1;
    const next = spots.slice(1, 3).map(({ at }) => point(at));
    for (const spot of spots.slice(1, 3)) place("overlap", overlap.parts, spot, says, into);
    return `${place("overlap", overlap.parts, spots[0] ?? {}, `${says}${where(spots[0]?.at)}${spots[0] ? pairOf(spots[0]) : ""}`, into)}${others > 0 ? ` and ${count(others)} more ${others === 1 ? "place" : "places"}, such as ${next.join("; ")}` : ""}`;
  };
  // A few samples is a sliver at an edge; more is a visible patch.
  limited(
    overlaps
      .filter((overlap) => overlap.samples >= 3)
      .map(
        (overlap) =>
          `${sharing(overlap, `Coincident faces: ${named(overlap.parts)} share a plane with different colours`)}, which flickers (z-fights) in engines. Offset or recess one of them by about ${length(Math.max(touch / 4, 0.0005))}.`,
      ),
    errors,
    (n) => `Coincident faces: ${n} more pairs.`,
  );
  for (const overlap of overlaps.filter((item) => item.samples < 3))
    notes.push(
      `${sharing(overlap, `A sliver of ${named(overlap.parts)} shares a plane`, doubtful)}; check it does not flicker.`,
    );
  for (const overlap of (facts.overlaps ?? []).filter((item) => item.sameColor).slice(0, 3))
    notes.push(
      `${sharing(overlap, `Coincident faces: ${named(overlap.parts)} overlap with matching colours`, doubtful)}. This can leave dark patches in renders. Recess one face or remove the overlap.`,
    );
  if (!overlaps.length) passed.push("z-fighting");

  const inverted = (facts.inverted ?? []).filter(
    (part) =>
      part.open ||
      part.inverted !== part.faces ||
      !acceptance.inwardParts?.some((pattern) => partMatches(pattern, part.name)),
  );
  limited(
    inverted
      .filter((part) => !part.open && !part.doubleSided)
      .map(
        (part) =>
          `${place("inside out", [part.name], part, `Inside out: ${part.inverted} of ${part.faces} faces of "${part.name}" point inward${part.at ? `, such as the one${where(part.at)}` : ""}`)}, and its material culls back faces, so engines show it with holes. Flip those normals outward.${part.inverted === part.faces ? " For a shell seen from inside, name it in acceptance.inwardParts." : ""}`,
      ),
    errors,
    (n) => `Inside out: ${n} more parts.`,
  );
  for (const part of inverted.filter((item) => item.doubleSided).slice(0, 3))
    notes.push(
      `${part.inverted} of ${part.faces} faces of "${part.name}" point inward${part.at ? `, such as the one${where(part.at)}` : ""}; its double-sided material hides the holes, but shading may be dark. Flip them outward.`,
    );
  for (const part of inverted.filter((item) => item.open).slice(0, 3))
    notes.push(
      place(
        "inside out",
        [part.name],
        part,
        `Open surface "${part.name}" has inconsistent winding${where(part.at)}. Check both sides for missing faces.`,
        doubtful,
      ),
    );
  if (!inverted.length) passed.push("inside-out faces");

  // Cards: leaves, blades and strands cut out of a texture. Engines need them MASK and
  // double-sided, with a texture that both shows and hides something.
  const cutouts = facts.cutouts ?? [];
  const cutoutErrors: string[] = [];
  for (const material of cutouts) {
    const named = `"${material.name}"`;
    const card = isCardMaterial(material);
    if (material.alphaMode === "BLEND") {
      // A picture with holes in it, not glass or a soft glow.
      if ((material.hidden ?? 0) >= 0.05 && (material.hard ?? 0) >= 0.9)
        cutoutErrors.push(
          `Cutout: ${named} cuts its texture out but exports as alpha BLEND, which engines sort per object, so overlapping cards draw through each other and flicker. Export it as MASK, as catkit_cutout_material does.`,
        );
      continue;
    }
    // The rest holds for cards only: a face patch is single-sided on purpose, and a PS1
    // atlas is MASK because one of its blocks has a hole.
    if (!card) continue;
    if (!material.doubleSided)
      cutoutErrors.push(
        `Cutout: ${named} is single-sided, so its cards vanish when seen from behind. Make it double-sided, as catkit_cutout_material does.`,
      );
    if (material.shown === 0)
      cutoutErrors.push(
        `Cutout: ${named} cuts away every texel, so whatever uses it is invisible. Paint opaque shapes into its texture.`,
      );
    else if (material.hidden === 0)
      cutoutErrors.push(
        `Cutout: ${named} is alpha MASK but ${material.untextured ? "has no texture" : "its texture is opaque everywhere"}, so nothing is cut out and its cards show as rectangles. Paint the texture with catkit_paint_image(..., background=None).`,
      );
  }
  limited(cutoutErrors, errors, (n) => `Cutout: ${n} more.`);
  if (cutouts.some(isCardMaterial) && !cutoutErrors.length) passed.push("cutouts");

  // Voxel models declare their voxel size: faces on the axes, vertices on its lattice.
  const voxel = acceptance.voxelSize;
  if (voxel !== undefined && facts.grid) {
    const { faces, aligned, offsets, sloped } = facts.grid;
    if (aligned < faces)
      errors.push(
        `${place("voxel grid", sloped ? [sloped.part] : [], sloped ?? {}, `Voxel grid: ${count(faces - aligned)} of ${count(faces)} triangles (${share(faces - aligned, faces)}) do not face along an axis${sloped ? `, such as one of "${sloped.part}"${where(sloped.at)}` : ""}`)}, but a voxel model is cubes on one grid. Rebuild the sloped or round parts with catkit_voxels at ${meters(voxel)} (voxelize meshes into the grid).`,
      );
    else passed.push("axis-aligned faces");
    if (offsets) {
      const crowded = offsets.findIndex((values) => values === null);
      const off = offsets
        .map((values, axis) => ({ axis, value: values?.find((value) => !steps(value, voxel)) }))
        .find((item) => item.value !== undefined);
      // The coarsest finer grid every offset fits: a part built at another voxel
      // size, such as 1/32 in a 1/16 pack, or moved by part of a voxel.
      const all = offsets.flatMap((values) => values ?? []);
      const divisor =
        crowded < 0
          ? [2, 3, 4, 5, 6, 8, 10, 12, 16].find((n) =>
              all.every((value) => steps(value, voxel / n)),
            )
          : undefined;
      if (off || crowded >= 0)
        errors.push(
          `Voxel grid: ${off ? `a vertex${facts.bounds ? ` at ${"XYZ"[off.axis]}=${(facts.bounds.min[off.axis]! + off.value!).toFixed(4)} m` : ""} sits ${length(off.value!)} along ${"XYZ"[off.axis]} from the model's minimum, ${(off.value! / voxel).toFixed(2)} voxels` : `vertices take over 600 positions along ${"XYZ"[crowded]}`}, off the declared ${meters(voxel)} grid.${divisor ? ` The offsets fit ${meters(voxel / divisor)} voxels (1/${divisor} of it): a part built at another voxel size or moved by part of a voxel.` : ""} Build every part with catkit_voxels at ${meters(voxel)} and move parts by whole voxels.`,
        );
      else {
        passed.push(`voxel size ${meters(voxel)}`);
        // Every vertex on a coarser lattice suggests a part built at a larger
        // voxel size; a chunky model of even blocks can do that too, so a note.
        const coarse = [4, 3, 2].find((n) => all.every((value) => steps(value, voxel * n)));
        if (coarse && Math.max(...all) >= 4 * coarse * voxel)
          notes.push(
            `Voxel grid: every vertex sits on a ${meters(voxel * coarse)} grid, ${coarse} times the declared ${meters(voxel)}. If it was built at that larger voxel size, rebuild it at ${meters(voxel)} so it matches the pack.`,
          );
      }
    }
  }

  // Whole-voxel gaps in a voxel model are empty voxels left on purpose.
  const gaps = (facts.gaps ?? []).filter(
    (gap) =>
      (voxel === undefined || !steps(gap.width, voxel, 1e-4)) &&
      !gap.parts.some((name) => separate.some((pattern) => partMatches(pattern, name))) &&
      !acceptance.allowedGaps?.some(
        ([a, b]) =>
          (partMatches(a, gap.parts[0]) && partMatches(b, gap.parts[1])) ||
          (partMatches(b, gap.parts[0]) && partMatches(a, gap.parts[1])),
      ),
  );
  for (const gap of gaps.slice(0, 3))
    notes.push(
      `${place("gap", gap.parts, gap, `Gap: ${named(gap.parts)} leave a ${length(gap.width)} slit between panels${where(gap.at)}`, doubtful)}; close it if unintended. To allow only this gap, add ${JSON.stringify(gap.parts)} to acceptance.allowedGaps. Both parts still need support.`,
    );
  const degenerate = facts.objects.filter((object) => object.degenerate);
  if (degenerate.length)
    notes.push(
      `Zero-area triangles: ${degenerate
        .slice(0, 4)
        .map((object) => `${object.degenerate} in "${object.name}"${where(object.degenerateAt)}`)
        .join(", ")}; remove them (merge by distance).`,
    );

  const triangles = facts.objects.reduce((sum, object) => sum + object.triangles, 0);
  const area = facts.objects.reduce((sum, object) => sum + (object.area ?? 0), 0);
  // Small parts with many segments, such as round eyes, bolts or a smile tube,
  // often look the same with fewer. Listed once, so the builder sees the total.
  // Voxel triangles follow voxels and colour changes, not segments.
  const dense =
    triangles >= 500 && area > 0 && voxel === undefined
      ? facts.objects
          .filter(
            (item) =>
              item.triangles / triangles >= 0.04 &&
              item.triangles / triangles >= (6 * (item.area ?? area)) / area,
          )
          .sort((a, b) => b.triangles - a.triangles)
      : [];
  if (dense.length) {
    const listed = dense
      .slice(0, 4)
      .map(
        (item) =>
          `"${item.name}" ${share(item.triangles, triangles)} on ${share(item.area!, area)}`,
      );
    if (dense.length > 4) listed.push(`${dense.length - 4} more`);
    const together = (key: "triangles" | "area", whole: number) =>
      share(
        dense.reduce((sum, item) => sum + item[key]!, 0),
        whole,
      );
    notes.push(
      `Dense parts (share of the triangles on share of the surface): ${listed.join(", ")}.${dense.length > 1 ? ` Together ${together("triangles", triangles)} on ${together("area", area)}.` : ""} Fewer segments may read the same at game distance unless they are seen up close.`,
    );
  }
  // Voxels touching only diagonally share an edge four ways; that is voxel art.
  const nonManifold = (facts.nonManifold ?? [])
    .map((object) => ({
      ...object,
      edges: object.edges - (voxel === undefined ? 0 : (object.diagonal ?? 0)),
    }))
    .filter((object) => object.edges > 0);
  for (const object of nonManifold.slice(0, 3))
    notes.push(
      `Non-manifold: ${object.edges} edges in "${object.name}" join three or more faces${object.at ? `, one${where(object.at)}` : ""}, usually inner or doubled faces left where shapes were joined. They waste triangles and can shade or bake wrongly; delete the hidden faces.`,
    );

  if (facts.bounds && acceptance.pivot) {
    // A declared pivot replaces the bottom centre, and is held to it as the pack check will.
    const issues = declaredPivotIssues(acceptance.pivot, facts.bounds);
    if (issues.length)
      errors.push(
        ...issues.map(
          (issue) =>
            `${issue} Move the geometry so that point sits on the origin, or correct acceptance.pivot.`,
        ),
      );
    else passed.push(`declared pivot ${describePivot(acceptance.pivot) || "with no axis held"}`);
  } else if (facts.bounds) {
    const [minX, minY, minZ] = facts.bounds.min as [number, number, number];
    const [maxX, maxY] = facts.bounds.max as [number, number, number];
    const centre = [(minX + maxX) / 2, (minY + maxY) / 2];
    const grounded = Math.abs(minZ) <= Math.max(touch, 0.0005);
    // The pack check's limit, or a model approved here fails there.
    const centred = Math.hypot(centre[0]!, centre[1]!) <= ORIGIN_TOLERANCE + 1e-6;
    // Undeclared, these stay notes: a brief may still want another pivot.
    if (!grounded)
      notes.push(
        `Base at Z=${minZ.toFixed(3)} m (Blender, Z up): the pack check and releases hold it to Z=0. Move it there, or declare acceptance.pivot if it hangs, flies or turns elsewhere.`,
      );
    if (!centred)
      notes.push(
        `Footprint centred at X=${centre[0]!.toFixed(3)}, Y=${centre[1]!.toFixed(3)} m (Blender, Z up), not over the origin. The pack check and releases fail it past ${length(ORIGIN_TOLERANCE)}: centre it, or declare acceptance.pivot if it is meant.`,
      );
    if (grounded && centred) passed.push("ground and origin");
  }

  if (acceptance.skeleton === "humanoid") {
    // Clips shared across the pack's characters need every one of them on the same bones.
    if (!glb)
      errors.push("Standard humanoid skeleton: the exported GLB was not available to check.");
    else {
      const issues = humanoidIssues(parseGlb(glb).document as GlbDocument);
      if (issues.length) errors.push(...issues);
      else passed.push("standard humanoid skeleton");
    }
  }
  if (acceptance.grid && facts.bounds) {
    const issues = gridIssues(acceptance.grid, facts.bounds);
    if (issues.length)
      errors.push(
        ...issues.map(
          (issue) =>
            `${issue} Pieces of a kit must span whole cells to meet without gaps. Size it to the grid, or leave that axis out of acceptance.grid if a part must overhang.`,
        ),
      );
    else passed.push("kit grid");
  }

  if (name !== undefined) {
    const rule = nameRule(name);
    if (rule.status === "fail")
      notes.push(`File name: ${rule.detail} Releases flag it; rename the model with edit_model.`);
  }

  if (triangleBudget) {
    const limit = `${count(triangleBudget.triangles)} (${budgetSourceLabel[triangleBudget.source]})`;
    const heaviest = facts.objects
      .filter((item) => item.triangles >= triangles / 20)
      .sort((a, b) => b.triangles - a.triangles)
      .slice(0, 5)
      .map((item) => `"${item.name}" ${count(item.triangles)}`);
    if (triangles > triangleBudget.triangles)
      errors.push(
        `Triangles: ${count(triangles)}, over the ${limit}.${facts.objects.length > 1 && heaviest.length ? ` Heaviest parts: ${heaviest.join(", ")}.` : ""}`,
      );
    else passed.push(`triangles ${count(triangles)} ≤ ${limit}`);
  }
  if (acceptance.maxMaterials !== undefined) {
    if (facts.materials.length > acceptance.maxMaterials)
      errors.push(
        `Materials: ${facts.materials.length}, over the declared ${acceptance.maxMaterials}.`,
      );
    else passed.push(`materials ${facts.materials.length} ≤ ${acceptance.maxMaterials}`);
  }
  if (acceptance.size && facts.bounds) {
    const tolerance = acceptance.size.tolerance ?? 0.1;
    const wrong = (["width", "depth", "height"] as const).flatMap((dimension, axis) => {
      const target = acceptance.size?.[dimension];
      if (target === undefined) return [];
      const actual = facts.bounds!.max[axis]! - facts.bounds!.min[axis]!;
      return Math.abs(actual - target) > tolerance * target
        ? [`${dimension} ${actual.toFixed(3)} m, declared ${target} m`]
        : [];
    });
    if (wrong.length) errors.push(`Size: ${wrong.join("; ")} (±${Math.round(tolerance * 100)}%).`);
    else passed.push("size");
  }

  if (acceptance.edges && glb) {
    try {
      const tile = glbEdges(glb, acceptance);
      const problems = [...tile.errors],
        seams: string[] = [];
      const own = Object.values(tile.edges).filter((e) => e.name);
      const compare = (other: string, otherTile: Tile) => {
        for (const a of own)
          for (const b of Object.values(otherTile.edges)) {
            if (a.name !== b.name || (tile === otherTile && a.side >= b.side)) continue;
            const result = compareEdges(a, b, tile.size, other);
            if (result.error) problems.push(result.error);
            else if (result.notes) seams.push(...result.notes);
          }
      };
      compare("this tile", tile);
      for (const peer of peers) compare(peer.name, peer.tile);
      limited([...new Set(problems)], errors, (n) => n + " more border errors.");
      limited([...new Set(seams)], notes, (n) => n + " more seam notes.");
      if (!problems.length) passed.push("tile edges");
    } catch (cause) {
      errors.push(cause instanceof Error ? cause.message : "Could not check tile edges.");
    }
  }
  const mounts: string[] = [];
  if (glb) {
    try {
      const result = glbSpots(glb);
      limited(result.errors, errors, (n) => n + " more spot errors.");
      const bounds = facts.bounds;
      const distant: string[] = [];
      for (const {
        name,
        position: [x, y, z],
      } of result.spots) {
        mounts.push(name);
        if (bounds) {
          const span = Math.max(...bounds.max.map((v, i) => v - bounds.min[i]!));
          if (
            [x, -z, y].some(
              (v, i) => v < bounds.min[i]! - span / 2 || v > bounds.max[i]! + span / 2,
            )
          )
            distant.push(name + " lies far outside the model.");
        }
      }
      limited(distant, notes, (n) => n + " more distant spots.");
      if (mounts.length && !result.errors.length)
        passed.push(mounts.length + (mounts.length === 1 ? " spot" : " spots"));
    } catch {
      errors.push("Could not read spots from the GLB.");
    }
  }
  const points = [...mounts, ...(facts.empties ?? [])];
  const missing = (acceptance.requiredParts ?? []).filter(
    (pattern) => !matching(pattern).length && !points.some((name) => partMatches(pattern, name)),
  );
  const known = `Parts: ${quote(names.slice(0, 12))}${names.length > 12 ? ", …" : ""}.`;
  if (missing.length) errors.push(`Missing parts: ${quote(missing)}. ${known}`);
  else if (acceptance.requiredParts) passed.push("required parts");

  const pairs = facts.pairs ?? [];
  const between = (a: string, b: string) =>
    pairs.filter(({ parts: [x, y] }) => (x === a && y === b) || (x === b && y === a));
  const touchFailures: string[] = [];
  for (const [first, second] of acceptance.mustTouch ?? []) {
    const others = matching(second);
    const firsts = matching(first);
    if (!firsts.length || !others.length) {
      touchFailures.push(
        `Must touch: no part named ${quote([!firsts.length ? first : second])}. ${known}`,
      );
      continue;
    }
    for (const name of firsts) {
      const [nearest] = others
        .filter((other) => other !== name)
        .flatMap((other) => between(name, other))
        .sort((a, b) => a.distance - b.distance);
      if (!nearest || nearest.distance > touch)
        touchFailures.push(
          `${place("not touching", nearest?.parts ?? [name], nearest ?? {}, `Must touch: "${name}" ${nearest ? `is ${length(nearest.distance)} from` : "is far from"} ${quote(others.slice(0, 3))}${others.length > 3 ? " and the rest" : ""}${where(nearest?.at)}`)}.`,
        );
    }
  }
  limited(touchFailures, errors, (n) => `Must touch: ${n} more.`);
  if (acceptance.mustTouch && !touchFailures.length) passed.push("touching parts");

  const crossings: string[] = [];
  for (const [first, second] of acceptance.mustNotIntersect ?? [])
    for (const name of matching(first))
      for (const other of matching(second))
        for (const pair of other === name ? [] : between(name, other))
          if (pair.crossing)
            crossings.push(
              `${place("crossing", pair.parts, pair, `Must not intersect: "${name}" passes through "${other}"${where(pair.at)}`)}.`,
            );
  limited(crossings, errors, (n) => `Must not intersect: ${n} more.`);
  if (acceptance.mustNotIntersect && !crossings.length) passed.push("no intersections");

  places.push(...doubtful);
  if (errors.length) return { status: "fail", errors, notes, passed };
  // Measured errors above still count, but a clean result needs the validator to have run.
  return validation?.status === "failed"
    ? {
        status: "unavailable",
        errors,
        notes,
        passed,
        reason: `glTF validation did not run: ${validation.error}`.slice(0, 300),
      }
    : { status: "pass", errors, notes, passed };
}

/** What to do with a result, when there is something to do or to look at. */
export function checksNext(checks: ModelChecks, places: Finding[]): string | undefined {
  const look = places.length
    ? `blender_inspect_model { view: "contacts" } shows ${places.length === 1 ? "the place" : "the places"} up close.`
    : "";
  if (checks.status === "fail")
    return `Fix these errors in the next revision; setting ready returns them as defects until they pass. ${look}`.trim();
  return look || undefined;
}

/** Facts depend only on the exported bytes, so a ready review reuses the build's. */
const measured = new Map<string, CheckFacts>();

const glbKey = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function rememberCheckFacts(bytes: Uint8Array, facts: CheckFacts): void {
  if (facts.error) return;
  const key = glbKey(bytes);
  measured.delete(key);
  measured.set(key, facts);
  if (measured.size > 32) measured.delete(measured.keys().next().value!);
}

export function knownCheckFacts(bytes: Uint8Array): CheckFacts | undefined {
  return measured.get(glbKey(bytes));
}

export function unavailableChecks(reason: string): ModelChecks {
  return { status: "unavailable", errors: [], notes: [], passed: [], reason: reason.slice(0, 300) };
}
