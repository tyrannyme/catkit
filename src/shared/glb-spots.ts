import { Matrix4, Quaternion, Vector3 } from "three";
import { localMatrix, type GlbDocument } from "./glb-complexity.ts";
import { parseGlb } from "./glb.ts";

export type Spot = {
  name: string;
  position: [number, number, number];
  rotation: [number, number, number, number];
};
const identity = new Matrix4();
const unit = (matrix: Matrix4) =>
  [0, 1, 2].every(
    (i) => Math.abs(new Vector3().setFromMatrixColumn(matrix, i).length() - 1) < 1e-5,
  ) && Math.abs(Math.abs(matrix.determinant()) - 1) < 1e-5;

/** Rest transforms in the exported model's Y-up frame, including the carrying part. */
export function glbSpots(bytes: Uint8Array) {
  return documentSpots(parseGlb(bytes).document as GlbDocument);
}
export function documentSpots(doc: GlbDocument) {
  const nodes = doc.nodes ?? [];
  const errors: string[] = [];
  const spots: Spot[] = [];
  const seen = new Set<string>();
  const parents = new Map<number, number>();
  nodes.forEach((n, i) => n.children?.forEach((c) => parents.set(c, i)));
  const joints = new Set(doc.skins?.flatMap((s) => s.joints ?? []));
  nodes.forEach((node, i) => {
    const name = node.name;
    if (!name || !/^socket(?:_|$)/i.test(name)) return;
    if (
      !/^socket_[a-z][a-z0-9]*(?:_[a-z0-9]+)*(?:_[FB]?[LR])?$/.test(name) ||
      seen.has(name) ||
      node.mesh !== undefined
    )
      errors.push(
        `${name.slice(0, 80)} must be a uniquely named socket_ empty, such as socket_light_1 or socket_end_R.`,
      );
    seen.add(name);
    const matrix = new Matrix4().fromArray(localMatrix(node));
    const localUnit = unit(matrix);
    const path = new Set([i]);
    let hinge = false;
    for (let p = parents.get(i); p !== undefined; p = parents.get(p)) {
      if (path.has(p)) throw new Error("Cyclic spot hierarchy.");
      path.add(p);
      const parent = nodes[p]!;
      const grand = parents.get(p);
      hinge ||=
        joints.has(p) ||
        parent.name?.endsWith("_joint") === true ||
        (grand !== undefined && nodes[grand]?.name === parent.name + "_joint");
      const local = new Matrix4().fromArray(localMatrix(parent));
      if (!hinge && local.elements.some((n, k) => Math.abs(n - identity.elements[k]!) > 1e-5))
        errors.push(
          `${name} has a transformed parent ${parent.name ?? p}. Place it at the root or on a hinge.`,
        );
      matrix.premultiply(local);
    }
    if (!localUnit || !unit(matrix)) errors.push(`${name} must have scale 1.`);
    if (matrix.determinant() < 0 || node.scale?.some((s) => s < 0))
      errors.push(`${name} is mirrored.`);
    const position = new Vector3(),
      rotation = new Quaternion();
    matrix.decompose(position, rotation, new Vector3());
    spots.push({ name, position: position.toArray(), rotation: rotation.normalize().toArray() });
  });
  return { spots, errors };
}
