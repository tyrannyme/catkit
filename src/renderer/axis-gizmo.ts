type Vec3 = readonly [number, number, number];

export type GizmoAxis = {
  axis: "x" | "y" | "z";
  /** The positive end (true) or the negative one. */
  positive: boolean;
  /** Screen offset from the gizmo's centre, -1 to 1, y down. */
  x: number;
  y: number;
  /** Towards the viewer is positive; nearer ends are drawn last. */
  depth: number;
};

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (a: Vec3): Vec3 => {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

/**
 * Where the world's axes point on screen for a Y-up camera at `position` looking at
 * `target`, as Blender's and Godot's navigation gizmos draw them. Ends are sorted
 * back to front.
 */
export function gizmoAxes(position: Vec3, target: Vec3): GizmoAxis[] {
  const forward = normalize([
    target[0] - position[0],
    target[1] - position[1],
    target[2] - position[2],
  ]);
  // Looking straight up or down, the camera's up is the -Z or +Z it was orbiting from.
  const worldUp: Vec3 = Math.abs(forward[1]) > 0.999 ? [0, 0, forward[1] > 0 ? 1 : -1] : [0, 1, 0];
  const right = normalize(cross(forward, worldUp));
  const up = cross(right, forward);
  const axes: GizmoAxis[] = [];
  for (const [axis, vector] of [
    ["x", [1, 0, 0]],
    ["y", [0, 1, 0]],
    ["z", [0, 0, 1]],
  ] as const)
    for (const positive of [true, false]) {
      const sign = positive ? 1 : -1;
      axes.push({
        axis,
        positive,
        x: sign * dot(vector, right),
        y: -sign * dot(vector, up),
        depth: -sign * dot(vector, forward),
      });
    }
  return axes.sort((a, b) => a.depth - b.depth);
}

/** The standard view that looks down an axis end: CatKit's front looks down -Z. */
export function axisView(axis: GizmoAxis["axis"], positive: boolean) {
  const view = axis === "x" ? "right" : axis === "y" ? "top" : "front";
  return { view, opposite: !positive } as const;
}
