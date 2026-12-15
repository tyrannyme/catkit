import * as THREE from "three";
import type { PlaygroundCamera } from "../shared/playground-agent.ts";

/** Blend around the target so opposite standard views never cross through it. */
export function interpolateCamera(
  from: PlaygroundCamera,
  to: PlaygroundCamera,
  progress: number,
): PlaygroundCamera {
  if (progress <= 0) return { ...from, projection: to.projection };
  if (progress >= 1) return to;
  const start = new THREE.Vector3(...from.position).sub(new THREE.Vector3(...from.target));
  const finish = new THREE.Vector3(...to.position).sub(new THREE.Vector3(...to.target));
  const radius = THREE.MathUtils.lerp(start.length(), finish.length(), progress);
  const rotation = new THREE.Quaternion().setFromUnitVectors(
    start.clone().normalize(),
    finish.clone().normalize(),
  );
  const direction = start
    .normalize()
    .applyQuaternion(new THREE.Quaternion().slerp(rotation, progress));
  const target = new THREE.Vector3(...from.target).lerp(new THREE.Vector3(...to.target), progress);
  return {
    position: target.clone().addScaledVector(direction, radius).toArray(),
    target: target.toArray(),
    projection: to.projection,
    fov: THREE.MathUtils.lerp(from.fov, to.fov, progress),
    ...(from.viewHeight !== undefined && to.viewHeight !== undefined
      ? { viewHeight: THREE.MathUtils.lerp(from.viewHeight, to.viewHeight, progress) }
      : {}),
  };
}
