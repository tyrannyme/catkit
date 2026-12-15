import * as THREE from "three";

/** Keep the scene transform on root and animate only its visual contents. */
export function createAppearanceRoot(content: THREE.Group): {
  root: THREE.Group;
  appearance: THREE.Group;
  offset: THREE.Group;
  groundY: number;
} {
  const root = new THREE.Group();
  const appearance = new THREE.Group();
  const offset = new THREE.Group();
  offset.add(content);
  appearance.add(offset);
  root.add(appearance);
  const groundY = setAppearanceGroundContact(root, appearance, offset);
  return { root, appearance, offset, groundY };
}

export function setAppearanceGroundContact(
  root: THREE.Group,
  appearance: THREE.Group,
  offset: THREE.Group,
): number {
  const bounds = new THREE.Box3().setFromObject(root);
  if (bounds.isEmpty()) return 0;
  const contact = root.worldToLocal(
    new THREE.Vector3(
      (bounds.min.x + bounds.max.x) / 2,
      bounds.min.y,
      (bounds.min.z + bounds.max.z) / 2,
    ),
  );
  appearance.position.copy(contact);
  offset.position.copy(contact).negate();
  return bounds.min.y;
}

export function setAppearanceScaleAtGround(
  root: THREE.Group,
  appearance: THREE.Group,
  offset: THREE.Group,
  groundY: number,
  progress: number,
): void {
  appearance.position.copy(offset.position).negate();
  appearance.scale.set(...appearanceScale(progress));
  const currentY = new THREE.Box3().setFromObject(root).min.y;
  const localOrigin = root.worldToLocal(new THREE.Vector3());
  const localShift = root.worldToLocal(new THREE.Vector3(0, groundY - currentY, 0));
  appearance.position.add(localShift.sub(localOrigin));
}

/** Grow upward, stretch, settle with a small squash, then land at authored size. */
export function appearanceScale(progress: number): [number, number, number] {
  const stops = [
    { at: 0, xz: 0.72, y: 0.62 },
    { at: 0.62, xz: 0.95, y: 1.12 },
    { at: 0.82, xz: 1.045, y: 0.94 },
    { at: 1, xz: 1, y: 1 },
  ];
  const clamped = THREE.MathUtils.clamp(progress, 0, 1);
  const next = stops.findIndex((stop) => stop.at >= clamped);
  if (next <= 0) return [stops[0]!.xz, stops[0]!.y, stops[0]!.xz];
  const from = stops[next - 1]!;
  const to = stops[next]!;
  const fraction = THREE.MathUtils.smoothstep(clamped, from.at, to.at);
  const xz = THREE.MathUtils.lerp(from.xz, to.xz, fraction);
  return [xz, THREE.MathUtils.lerp(from.y, to.y, fraction), xz];
}
