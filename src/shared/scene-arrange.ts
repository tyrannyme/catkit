import { Euler, Quaternion, Vector3 } from "three";
import { z } from "zod";
import type { PlaygroundScene, SceneObject } from "./pack.ts";
import { vector2 } from "./schema-json.ts";
import { duplicateObjects, groupObjects, selectionCenter } from "./scene-groups.ts";

/**
 * Arrays, align and distribute for playground objects. An array makes plain objects
 * (optionally grouped by the caller); there is no modifier that stays attached. The
 * agent's arrange_playground and the Scene view's commands share these functions.
 */

type Vector = [number, number, number];
type Transform = Pick<SceneObject, "position" | "rotation" | "scale">;
export type Box = { min: Vector; max: Vector };

export const maxArrayCount = 200;

const positive = z.number().finite().positive();
/** An array's fields, as one object so tool schemas stay plain; `checkArrayLayout` checks them. */
export const arrayLayoutFields = {
  shape: z.enum(["row", "grid", "circle"]),
  count: z.number().int().min(1).max(maxArrayCount).describe("How many objects in all."),
  spacing: z
    .union([positive, vector2(positive)])
    .optional()
    .describe("Row, grid: metres between origins; a grid also takes [X, Z]."),
  axis: z.enum(["x", "z"]).optional().describe("Row: its direction, x by default."),
  columns: z
    .number()
    .int()
    .min(1)
    .max(maxArrayCount)
    .optional()
    .describe("Grid: objects per row along X; about √count by default."),
  radius: positive.optional().describe("Circle: metres from the centre."),
  facing: z
    .enum(["center", "outward"])
    .optional()
    .describe("Circle: turn fronts (+Z) to the centre or away; omit to keep."),
};

export type ArrayLayout = z.infer<z.ZodObject<typeof arrayLayoutFields>>;

/** Each shape's own size: a row's single spacing, a grid's spacing, a circle's radius. */
export function checkArrayLayout(layout: ArrayLayout, context: z.RefinementCtx<unknown>) {
  const problem =
    layout.shape === "circle"
      ? layout.radius === undefined && "A circle needs its radius."
      : layout.spacing === undefined
        ? `A ${layout.shape} needs its spacing.`
        : layout.shape === "row" && typeof layout.spacing !== "number"
          ? "A row's spacing is one number."
          : false;
  if (problem) context.addIssue({ code: "custom", message: problem });
}

export const arrayLayoutSchema = z.object(arrayLayoutFields).superRefine(checkArrayLayout);

export const arrayJitterSchema = z
  .object({
    position: z
      .number()
      .finite()
      .min(0)
      .max(10)
      .optional()
      .describe("Up to this many metres off each slot, along X and Z."),
    rotation: z
      .number()
      .finite()
      .min(0)
      .max(Math.PI)
      .optional()
      .describe("Up to this many radians of turn about Y."),
    scale: z
      .number()
      .finite()
      .min(0)
      .max(0.9)
      .optional()
      .describe("Up to this fraction bigger or smaller; 0.1 is ±10%."),
    seed: z.number().int().optional().describe("The same seed repeats the variation."),
  })
  .strict();
export type ArrayJitter = z.infer<typeof arrayJitterSchema>;

/** A slot's offset from the array's centre, and the turn about Y the layout gives it. */
type Slot = { offset: Vector; yaw: number };

/** `start` is the first circle slot's angle about Y, measured from +Z. */
function slots(layout: ArrayLayout, start = 0): Slot[] {
  const { count } = layout;
  const indices = Array.from({ length: count }, (_, index) => index);
  if (layout.shape === "row") {
    const axis = layout.axis === "z" ? 2 : 0;
    const spacing =
      typeof layout.spacing === "number" ? layout.spacing : (layout.spacing?.[0] ?? 1);
    return indices.map((index) => {
      const offset: Vector = [0, 0, 0];
      offset[axis] = (index - (count - 1) / 2) * spacing;
      return { offset, yaw: 0 };
    });
  }
  if (layout.shape === "grid") {
    const columns = Math.min(count, layout.columns ?? Math.ceil(Math.sqrt(count)));
    const rows = Math.ceil(count / columns);
    const [along, across] =
      typeof layout.spacing === "number"
        ? [layout.spacing, layout.spacing]
        : (layout.spacing ?? [1, 1]);
    return indices.map((index) => ({
      offset: [
        ((index % columns) - (columns - 1) / 2) * along,
        0,
        (Math.floor(index / columns) - (rows - 1) / 2) * across,
      ],
      yaw: 0,
    }));
  }
  // From the first slot, the rest follow anticlockwise seen from above.
  return indices.map((index) => {
    const angle = start + (index / count) * Math.PI * 2;
    const offset: Vector = [
      Math.sin(angle) * (layout.radius ?? 1),
      0,
      Math.cos(angle) * (layout.radius ?? 1),
    ];
    const yaw =
      layout.facing === "outward" ? angle : layout.facing === "center" ? angle + Math.PI : 0;
    return { offset, yaw };
  });
}

/** Where an object's front (+Z) points about Y, in radians from +Z. */
function headingOf(rotation: Vector): number {
  const front = new Vector3(0, 0, 1).applyEuler(new Euler(...rotation));
  return Math.hypot(front.x, front.z) < 1e-6 ? 0 : Math.atan2(front.x, front.z);
}

/** mulberry32: a small seeded generator, so a jittered array comes out the same each time. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** `rotation` turned by `yaw` about world Y; an upright object keeps a plain Y angle. */
function turned(rotation: Vector, yaw: number): Vector {
  if (yaw === 0) return [...rotation];
  if (rotation[0] === 0 && rotation[2] === 0) {
    const angle = rotation[1] + yaw;
    return [0, angle - Math.round(angle / (Math.PI * 2)) * Math.PI * 2, 0];
  }
  const euler = new Euler().setFromQuaternion(
    new Quaternion()
      .setFromAxisAngle(new Vector3(0, 1, 0), yaw)
      .multiply(new Quaternion().setFromEuler(new Euler(...rotation))),
  );
  return [euler.x, euler.y, euler.z];
}

/**
 * The transforms of an array of `base`, in world axes. With `keepFirst` the first slot
 * is `base` itself, unchanged, and the others are placed relative to it: that is how
 * copies of an existing object extend from it. Otherwise the array is centred on
 * `base.position`, as new objects are. Jitter never moves a kept first slot.
 * `heading` is where the kept first slot faces, about Y; `base`'s own by default.
 */
export function arrayTransforms(
  base: Transform,
  layout: ArrayLayout,
  {
    jitter,
    keepFirst = false,
    heading: facingHeading,
  }: { jitter?: ArrayJitter | undefined; keepFirst?: boolean; heading?: number } = {},
): Transform[] {
  // Copies turn relative to the object they extend from, which keeps its facing: so
  // its ring lies in front of it to face the centre, or behind it to face away. New
  // objects ring their centre from the front (+Z).
  const heading = keepFirst && layout.facing ? (facingHeading ?? headingOf(base.rotation)) : 0;
  const layoutSlots = slots(
    layout,
    heading + (keepFirst && layout.facing === "center" ? Math.PI : 0),
  );
  const first = layoutSlots[0]!;
  const next = random(jitter?.seed ?? 1);
  const spread = (amount = 0) => (amount ? (next() * 2 - 1) * amount : 0);
  return layoutSlots.map((slot, index) => {
    if (keepFirst && index === 0) return structuredClone(base);
    const offset = keepFirst
      ? slot.offset.map((value, axis) => value - first.offset[axis]!)
      : slot.offset;
    const yaw = (keepFirst ? slot.yaw - first.yaw : slot.yaw) + spread(jitter?.rotation);
    return {
      position: [
        base.position[0] + offset[0]! + spread(jitter?.position),
        base.position[1] + offset[1]!,
        base.position[2] + offset[2]! + spread(jitter?.position),
      ],
      rotation: turned(base.rotation, yaw),
      scale: base.scale * (1 + spread(jitter?.scale)),
    };
  });
}

/**
 * Copies the objects as one set into each further slot of an array that starts where
 * they stand: the set moves, turns about Y and scales about its centre, keeping its
 * spacing. Copies follow duplicating's rule for groups; with `group`, the objects and
 * all their copies go into one new group of that name instead.
 */
export function arrayObjects(
  scene: PlaygroundScene,
  ids: readonly string[],
  layout: ArrayLayout,
  { jitter, group }: { jitter?: ArrayJitter | undefined; group?: string | undefined } = {},
): { scene: PlaygroundScene; ids: string[]; groupId?: string } {
  const chosen = new Set(ids);
  const members = scene.objects.filter((object) => chosen.has(object.id));
  if (!members.length) throw new Error("Select objects to repeat.");
  const center = selectionCenter(members);
  // The slots turn the set about its centre from no turn at all; a lone object's own
  // heading only decides which side of it a ring lies, so that it faces as asked.
  const slots = arrayTransforms({ position: center, rotation: [0, 0, 0], scale: 1 }, layout, {
    jitter,
    keepFirst: true,
    heading: members.length === 1 ? headingOf(members[0]!.rotation) : 0,
  }).slice(1);
  let next = scene;
  const created: string[] = [];
  for (const slot of slots) {
    const copy = duplicateObjects(next, ids, [0, 0, 0]);
    const yaw = slot.rotation[1];
    const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw);
    const placed = new Set(copy.ids);
    next = {
      ...copy.scene,
      objects: copy.scene.objects.map((object) => {
        if (!placed.has(object.id)) return object;
        const position = new Vector3(...object.position)
          .sub(new Vector3(...center))
          .multiplyScalar(slot.scale)
          .applyQuaternion(turn)
          .add(new Vector3(...slot.position));
        return {
          ...object,
          position: position.toArray() as Vector,
          rotation: turned(object.rotation, yaw),
          scale: object.scale * slot.scale,
        };
      }),
    };
    created.push(...copy.ids);
  }
  if (group === undefined) return { scene: next, ids: created };
  const grouped = groupObjects(next, [...members.map((object) => object.id), ...created], group);
  return { scene: grouped.scene, ids: created, groupId: grouped.groupId };
}

/** The world box of an object whose model has `local` bounds; its origin when unknown. */
export function objectBox(object: Transform, local: Box | undefined): Box {
  if (!local) return { min: [...object.position], max: [...object.position] };
  const turn = new Quaternion().setFromEuler(new Euler(...object.rotation));
  const min: Vector = [Infinity, Infinity, Infinity];
  const max: Vector = [-Infinity, -Infinity, -Infinity];
  const corner = new Vector3();
  for (let index = 0; index < 8; index += 1) {
    corner
      .set(
        index & 1 ? local.max[0] : local.min[0],
        index & 2 ? local.max[1] : local.min[1],
        index & 4 ? local.max[2] : local.min[2],
      )
      .multiplyScalar(object.scale)
      .applyQuaternion(turn)
      .add(new Vector3(...object.position));
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, corner.getComponent(axis));
      max[axis] = Math.max(max[axis]!, corner.getComponent(axis));
    }
  }
  return { min, max };
}

export type Axis = "x" | "y" | "z";
export type AlignTo = "min" | "center" | "max";
const axisIndex = { x: 0, y: 1, z: 2 } as const;

/**
 * What moves as one piece: a group whose members are all chosen, otherwise each
 * object on its own. Its box covers its members.
 */
function units(
  scene: PlaygroundScene,
  ids: readonly string[],
  boxes: (object: SceneObject) => Box,
): { ids: string[]; box: Box }[] {
  const chosen = new Set(ids);
  const objects = scene.objects.filter((object) => chosen.has(object.id));
  const result: { ids: string[]; box: Box }[] = [];
  const byGroup = new Map<string, { ids: string[]; box: Box }>();
  for (const object of objects) {
    const box = boxes(object);
    const whole =
      object.groupId !== undefined &&
      scene.objects.every((other) => other.groupId !== object.groupId || chosen.has(other.id));
    const unit = whole ? byGroup.get(object.groupId!) : undefined;
    if (unit) {
      unit.ids.push(object.id);
      for (let axis = 0; axis < 3; axis += 1) {
        unit.box.min[axis] = Math.min(unit.box.min[axis]!, box.min[axis]!);
        unit.box.max[axis] = Math.max(unit.box.max[axis]!, box.max[axis]!);
      }
      continue;
    }
    const created = { ids: [object.id], box: { min: [...box.min], max: [...box.max] } as Box };
    if (whole) byGroup.set(object.groupId!, created);
    result.push(created);
  }
  return result;
}

function moved(scene: PlaygroundScene, shifts: Map<string, number>, axis: number) {
  return {
    ...scene,
    objects: scene.objects.map((object) => {
      const shift = shifts.get(object.id);
      if (!shift) return object;
      const position: Vector = [...object.position];
      position[axis] += shift;
      return { ...object, position };
    }),
  };
}

/**
 * Lines the objects up along `axis`: their boxes' low sides, centres or high sides
 * meet the selection's. Whole groups move as one piece.
 */
export function alignObjects(
  scene: PlaygroundScene,
  ids: readonly string[],
  axis: Axis,
  to: AlignTo,
  boxes: (object: SceneObject) => Box,
): PlaygroundScene {
  const index = axisIndex[axis];
  const pieces = units(scene, ids, boxes);
  if (pieces.length < 2) return scene;
  const low = Math.min(...pieces.map((piece) => piece.box.min[index]!));
  const high = Math.max(...pieces.map((piece) => piece.box.max[index]!));
  const target = to === "min" ? low : to === "max" ? high : (low + high) / 2;
  const shifts = new Map<string, number>();
  for (const { ids: members, box } of pieces) {
    const side =
      to === "min"
        ? box.min[index]!
        : to === "max"
          ? box.max[index]!
          : (box.min[index]! + box.max[index]!) / 2;
    for (const id of members) shifts.set(id, target - side);
  }
  return moved(scene, shifts, index);
}

/**
 * Spaces the objects evenly along `axis`, in their current order. Without `gap` the
 * first and last stay and the gaps between neighbours' boxes come out equal; with it,
 * the first stays and each next one sits `gap` metres after the one before.
 */
export function distributeObjects(
  scene: PlaygroundScene,
  ids: readonly string[],
  axis: Axis,
  boxes: (object: SceneObject) => Box,
  gap?: number,
): PlaygroundScene {
  const index = axisIndex[axis];
  const pieces = units(scene, ids, boxes).sort(
    (a, b) => a.box.min[index]! + a.box.max[index]! - (b.box.min[index]! + b.box.max[index]!),
  );
  if (pieces.length < (gap === undefined ? 3 : 2)) return scene;
  const size = (box: Box) => box.max[index]! - box.min[index]!;
  const first = pieces[0]!.box;
  const last = pieces.at(-1)!.box;
  const space =
    gap ??
    (last.max[index]! -
      first.min[index]! -
      pieces.reduce((sum, piece) => sum + size(piece.box), 0)) /
      (pieces.length - 1);
  const shifts = new Map<string, number>();
  let cursor = first.min[index]!;
  for (const { ids: members, box } of pieces) {
    for (const id of members) shifts.set(id, cursor - box.min[index]!);
    cursor += size(box) + space;
  }
  return moved(scene, shifts, index);
}
