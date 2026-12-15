import type { PlaygroundBounds, PlaygroundCamera } from "./playground-agent.ts";

/** Depth along the viewing axis, not radial distance to an off-center subject. */
export function cameraFocusDistance(camera: PlaygroundCamera, bounds: PlaygroundBounds): number {
  const direction = camera.target.map((value, axis) => value - camera.position[axis]!);
  const length = Math.hypot(...direction);
  const distance = direction.reduce(
    (sum, value, axis) =>
      sum +
      (value / length) * ((bounds.min[axis]! + bounds.max[axis]!) / 2 - camera.position[axis]!),
    0,
  );
  if (!Number.isFinite(distance) || distance < 0.1 || distance > 200)
    throw new Error(
      "The focus subject must be in front of the camera, within 0.1–200 world units.",
    );
  return distance;
}
