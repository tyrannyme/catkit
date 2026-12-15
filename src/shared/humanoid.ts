import { accessorView, localMatrix, multiply, type GlbDocument } from "./glb-complexity.ts";

type Vec3 = [number, number, number];

/**
 * CatKit's standard humanoid skeleton, as a GLB carries it: the bone names Unity's humanoid,
 * VRM 1.0 and Godot's SkeletonProfileHumanoid share (without their optional UpperChest, eyes,
 * jaw and fingers), with Godot's Root on the ground under Hips. The rest pose is a T-pose
 * facing +Z (Blender's -Y). `y` and `x` are each bone's own axes at rest in the file's Y-up
 * space: Blender's bones point along their Y axis with no roll, so every character built with
 * catkit_add_humanoid rests its bones exactly so, and one character's clip plays on another.
 * `next` is the joint the bone points at, which a T-pose puts within `spread` degrees of `y`.
 */
export const HUMANOID_BONES: Record<
  string,
  { parent: string | null; y: Vec3; x: Vec3; next?: string; spread?: number }
> = {
  Root: { parent: null, y: [0, 0, 1], x: [-1, 0, 0] },
  Hips: { parent: "Root", y: [0, 1, 0], x: [1, 0, 0], next: "Spine", spread: 25 },
  Spine: { parent: "Hips", y: [0, 1, 0], x: [1, 0, 0], next: "Chest", spread: 25 },
  Chest: { parent: "Spine", y: [0, 1, 0], x: [1, 0, 0], next: "Neck", spread: 25 },
  Neck: { parent: "Chest", y: [0, 1, 0], x: [1, 0, 0], next: "Head", spread: 25 },
  Head: { parent: "Neck", y: [0, 1, 0], x: [1, 0, 0] },
};
for (const [side, s] of [
  ["Left", 1],
  ["Right", -1],
] as const) {
  const out: Vec3 = [s, 0, 0];
  const arm: Vec3 = [0, 0, s];
  Object.assign(HUMANOID_BONES, {
    [`${side}Shoulder`]: { parent: "Chest", y: out, x: arm, next: `${side}UpperArm`, spread: 20 },
    [`${side}UpperArm`]: {
      parent: `${side}Shoulder`,
      y: out,
      x: arm,
      next: `${side}LowerArm`,
      spread: 20,
    },
    [`${side}LowerArm`]: {
      parent: `${side}UpperArm`,
      y: out,
      x: arm,
      next: `${side}Hand`,
      spread: 20,
    },
    [`${side}Hand`]: { parent: `${side}LowerArm`, y: out, x: arm },
    [`${side}UpperLeg`]: {
      parent: "Hips",
      y: [0, -1, 0],
      x: [1, 0, 0],
      next: `${side}LowerLeg`,
      spread: 15,
    },
    [`${side}LowerLeg`]: {
      parent: `${side}UpperLeg`,
      y: [0, -1, 0],
      x: [1, 0, 0],
      next: `${side}Foot`,
      spread: 15,
    },
    // The ankle sits above the ball of the foot, so the foot slopes down to its toes.
    [`${side}Foot`]: {
      parent: `${side}LowerLeg`,
      y: [0, 0, 1],
      x: [-1, 0, 0],
      next: `${side}Toes`,
      spread: 60,
    },
    [`${side}Toes`]: { parent: `${side}Foot`, y: [0, 0, 1], x: [-1, 0, 0] },
  });
}

/** The skeleton a model declares it is on in its acceptance criteria. */
export const STANDARD_SKELETONS = ["humanoid"] as const;
export type StandardSkeleton = (typeof STANDARD_SKELETONS)[number];

/** A bone's rest axes may stray this many degrees from the standard's. */
const AXIS_TOLERANCE = 2;
/** Root sits this close to the origin, in metres. */
const ROOT_TOLERANCE = 0.01;

/** One joint of a GLB's skin, at rest in the file's Y-up metres. */
export interface GlbBone {
  name: string;
  parent: string | null;
  position: Vec3;
  /** The bone's own Y and X axes in the file's space. */
  y: Vec3;
  x: Vec3;
}

/** Each node's world matrix at rest, and its parent's index. */
function nodeWorlds(document: GlbDocument): { worlds: number[][]; parents: number[] } {
  const nodes = document.nodes ?? [];
  const parents = nodes.map(() => -1);
  nodes.forEach((node, index) => {
    for (const child of node.children ?? [])
      if (child >= 0 && child < nodes.length) parents[child] = index;
  });
  const worlds: number[][] = [];
  const world = (index: number, depth = 0): number[] => {
    if (worlds[index]) return worlds[index];
    const local = localMatrix(nodes[index]!);
    const parent = parents[index]!;
    // A cycle can't be a valid glTF; stop rather than recurse forever.
    worlds[index] = parent < 0 || depth > 256 ? local : multiply(world(parent, depth + 1), local);
    return worlds[index];
  };
  nodes.forEach((_, index) => world(index));
  return { worlds, parents };
}

const unit = (v: number[]): Vec3 => {
  const length = Math.hypot(v[0]!, v[1]!, v[2]!) || 1;
  return [v[0]! / length, v[1]! / length, v[2]! / length];
};
const angle = (a: Vec3, b: Vec3) =>
  (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;

/** The joints of the GLB's skins, by name. */
export function glbBones(document: GlbDocument): Map<string, GlbBone> {
  const nodes = document.nodes ?? [];
  const { worlds, parents } = nodeWorlds(document);
  const joints = new Set((document.skins ?? []).flatMap((skin) => skin.joints ?? []));
  const bones = new Map<string, GlbBone>();
  for (const index of joints) {
    const node = nodes[index];
    if (!node?.name || bones.has(node.name)) continue;
    const m = worlds[index]!;
    const parent = parents[index]!;
    bones.set(node.name, {
      name: node.name,
      parent: parent >= 0 && joints.has(parent) ? (nodes[parent]!.name ?? null) : null,
      position: [m[12]!, m[13]!, m[14]!],
      y: unit([m[4]!, m[5]!, m[6]!]),
      x: unit([m[0]!, m[1]!, m[2]!]),
    });
  }
  return bones;
}

const degrees = (value: number) => `${Math.round(value)}°`;

/**
 * Where a GLB's skeleton misses the standard humanoid: missing or misnamed bones, a wrong
 * parent, rest axes off the standard, joints off the T-pose. Empty when it is on it.
 */
export function humanoidIssues(document: GlbDocument): string[] {
  const bones = glbBones(document);
  const missing = Object.keys(HUMANOID_BONES).filter((name) => !bones.has(name));
  if (missing.length) {
    const lower = new Map([...bones.keys()].map((name) => [name.toLowerCase(), name]));
    const misnamed = missing.flatMap((name) => {
      const near = lower.get(name.toLowerCase());
      return near ? [`${near} should be ${name}`] : [];
    });
    return [
      `Standard humanoid skeleton: ${bones.size ? `missing ${missing.length} of its ${Object.keys(HUMANOID_BONES).length} bones (${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ", …" : ""})` : "the model has no skeleton"}${misnamed.length ? `; ${misnamed.slice(0, 4).join(", ")}` : ""}. Build it with catkit_add_humanoid.`,
    ];
  }
  const issues: string[] = [];
  const parents: string[] = [];
  const axes: string[] = [];
  const pose: string[] = [];
  for (const [name, standard] of Object.entries(HUMANOID_BONES)) {
    const bone = bones.get(name)!;
    if (standard.parent ? bone.parent !== standard.parent : bone.parent !== null)
      parents.push(
        `${name} is under ${bone.parent ?? "no bone"}, not ${standard.parent ?? "nothing"}`,
      );
    const off = Math.max(angle(bone.y, standard.y), angle(bone.x, standard.x));
    if (off > AXIS_TOLERANCE) axes.push(`${name} ${degrees(off)}`);
    if (standard.next && standard.spread !== undefined) {
      const next = bones.get(standard.next)!;
      const toward = unit(next.position.map((value, axis) => value - bone.position[axis]!));
      const spread = angle(toward, standard.y);
      if (spread > standard.spread)
        pose.push(
          `${standard.next} is ${degrees(spread)} off ${name}'s direction (limit ${degrees(standard.spread)})`,
        );
    }
  }
  if (parents.length) issues.push(`Standard humanoid skeleton: ${parents.slice(0, 4).join("; ")}.`);
  if (axes.length)
    issues.push(
      `Standard humanoid skeleton: bones rest turned off the standard (${axes.slice(0, 6).join(", ")}), so other characters' clips would pose them wrongly. Build the skeleton with catkit_add_humanoid rather than by hand.`,
    );
  const root = bones.get("Root")!.position;
  if (Math.hypot(...root) > ROOT_TOLERANCE)
    issues.push(
      `Standard humanoid skeleton: Root is ${(Math.hypot(...root) * 100).toFixed(1)} cm from the origin; it stands on the ground at the origin.`,
    );
  if (bones.get("LeftUpperArm")!.position[0] <= 0 || bones.get("LeftUpperLeg")!.position[0] <= 0)
    issues.push(
      "Standard humanoid skeleton: the Left bones are on the character's right. It faces -Y in Blender, so its left is +X.",
    );
  if (pose.length)
    issues.push(
      `Standard humanoid skeleton: the rest pose is off the T-pose: ${pose.slice(0, 4).join("; ")}${pose.length > 4 ? `; ${pose.length - 4} more` : ""}. Model the character standing, legs straight down, arms straight out along X, feet forward, and put each joint at the centre of its bend.`,
    );
  return issues;
}

/** Whether the GLB's skeleton is the standard humanoid in every respect the checks hold it to. */
export function hasHumanoidSkeleton(document: GlbDocument): boolean {
  return !humanoidIssues(document).length;
}

/**
 * How far an animation carries the Root bone of the standard skeleton from its first
 * sample to its last, in the file's Y-up metres, or nothing when it doesn't move it.
 */
export function rootTravel(
  document: GlbDocument & {
    animations?: Array<{
      channels?: Array<{ sampler?: number; target?: { node?: number; path?: string } }>;
      samplers?: Array<{ output?: number }>;
    }>;
  },
  binary: Uint8Array | undefined,
  animation: number,
): Vec3 | undefined {
  const nodes = document.nodes ?? [];
  const joints = new Set((document.skins ?? []).flatMap((skin) => skin.joints ?? []));
  const root = [...joints].find((index) => nodes[index]?.name === "Root");
  if (root === undefined) return undefined;
  // Only the standard skeleton's Root carries root motion. An imported rig that names
  // its top bone Root is read as it always was.
  const names = new Set([...joints].map((index) => nodes[index]?.name));
  const hips = (nodes[root]?.children ?? []).some((child) => nodes[child]?.name === "Hips");
  if (!hips || !Object.keys(HUMANOID_BONES).every((name) => names.has(name))) return undefined;
  const clip = document.animations?.[animation];
  const channel = clip?.channels?.find(
    (item) => item.target?.node === root && item.target.path === "translation",
  );
  const output = channel ? clip?.samplers?.[channel.sampler ?? -1]?.output : undefined;
  const values = accessorView(document, binary, output);
  if (!values || values.width !== 3 || values.count < 2) return undefined;
  const local = [0, 1, 2].map(
    (axis) => values.read(values.count - 1, axis) - values.read(0, axis),
  ) as Vec3;
  // Root's travel is in its parent's space, such as an armature node that may turn or scale.
  const { worlds, parents } = nodeWorlds(document);
  const parent = parents[root]!;
  const m = parent >= 0 ? worlds[parent]! : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const travel = [0, 1, 2].map(
    (row) => m[row]! * local[0] + m[4 + row]! * local[1] + m[8 + row]! * local[2],
  ) as Vec3;
  return Math.hypot(...travel) > 0.001 ? travel : undefined;
}
