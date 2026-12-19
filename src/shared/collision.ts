/** The shapes a piece can be set to collide as. */
export type CollisionShape = "box" | "convex" | "trimesh";

/** A model's choice of collision; a model without one gets the shape that fits it. */
export type ModelCollision = CollisionShape | "none";

/** A shape that moves: never a triangle mesh, which is hollow; a skinned body can be a capsule. */
export type MovingShape = "box" | "convex" | "capsule";

export const COLLISION_LABELS: Record<ModelCollision, string> = {
  box: "Box",
  convex: "Convex hull",
  trimesh: "Triangle mesh",
  none: "None",
};

export const SHAPE_LABELS: Record<CollisionShape | MovingShape, string> = {
  box: "Box",
  convex: "Convex hull",
  trimesh: "Triangle mesh",
  capsule: "Capsule",
};

/** The Godot class a shape imports as. */
export const COLLISION_GODOT_CLASSES: Record<CollisionShape | MovingShape, string> = {
  box: "BoxShape3D",
  convex: "ConvexPolygonShape3D",
  trimesh: "ConcavePolygonShape3D",
  capsule: "CapsuleShape3D",
};

/** The shape of a jointed part that moves, or of a skinned piece's body. */
export interface MovingCollision {
  /** The jointed part it follows through the clips; absent for a skinned piece's body on its root. */
  part?: string;
  /** The GLB node that carries it. Records made before it was kept have none. */
  node?: string;
  shape: MovingShape;
  /** The shape's dimensions at rest in GLB metres. */
  size?: number[];
  /** The convex hull's points. */
  points?: number;
  /** The box around what it covers at rest, in the GLB's metres; the pack check holds the shape to it. */
  min?: number[];
  max?: number[];
}

/** The collision a release's GLB carries. */
export interface GlbCollision {
  /** The static shape, for every part that never moves; absent when every part moves. */
  shape?: CollisionShape;
  /** The GLB node that carries the static shape. Records made before it was kept have none. */
  node?: string;
  /** The shape's dimensions at rest in GLB metres. */
  size?: number[];
  /** The convex hull's points. */
  points?: number;
  /** The triangle mesh's triangles. */
  triangles?: number;
  /** One shape per jointed part (or parts moving together) that moves, or a skinned piece's body. */
  moving?: MovingCollision[];
  /** Parts a clip scales to nothing, which get no shape: a body with no size can't collide. */
  vanishing?: string[];
  /** The bounds of what it was fitted to, when cutout cards were left out (glTF axes). */
  fitted?: { min: number[]; max: number[] };
}

/** A release GLB and its collision, or why it has none. */
export interface GlbCollisionResult {
  bytes: Uint8Array;
  collision?: GlbCollision;
  /** Why there is no collision, as a sentence that follows the piece's name. */
  without?: string;
}

const sized = ({ points, triangles }: { points?: number; triangles?: number }) =>
  `${points ? ` of ${points} points` : ""}${triangles ? ` of ${triangles.toLocaleString("en-US")} triangles` : ""}`;

/** What to compare between releases, including parts that move independently. */
export function collisionSummary(collision?: GlbCollision): string {
  if (!collision) return "None";
  const dimensions = (size?: number[]) =>
    size ? ` (${size.map((side) => +side.toFixed(6)).join(" × ")} m)` : "";
  const moving = (collision.moving ?? [])
    .map(
      (item) =>
        `${item.part ?? "Root"}: ${SHAPE_LABELS[item.shape]}${sized(item)}${dimensions(item.size)}`,
    )
    .sort();
  const still = collision.shape
    ? [`${SHAPE_LABELS[collision.shape]}${sized(collision)}${dimensions(collision.size)}`]
    : [];
  return [...still, ...moving].join("; ");
}

/** What a piece collides as, such as "Box; Box on leaf, following it…", or in short, "Box + Box on leaf". */
export function describeCollision(collision: GlbCollision, short = false): string {
  const moving = (collision.moving ?? []).map((item) =>
    short
      ? `${SHAPE_LABELS[item.shape]}${item.part ? ` on ${item.part}` : ""}`
      : item.part
        ? `${SHAPE_LABELS[item.shape]}${sized(item)} on ${item.part}, following it through its clips`
        : `${SHAPE_LABELS[item.shape]}${sized(item)} on its root, which doesn't follow the limbs`,
  );
  const still = collision.shape
    ? `${SHAPE_LABELS[collision.shape]}${short ? "" : sized(collision)}${collision.fitted && !short ? ", fitted without its cutout cards" : ""}${moving.length && !short ? " for the parts that never move" : ""}`
    : undefined;
  const vanishing =
    collision.vanishing?.length && !short
      ? [`none on ${collision.vanishing.join(", ")}, which a clip scales to nothing`]
      : [];
  return [...(still ? [still] : []), ...moving, ...vanishing].join(short ? " + " : "; ");
}
