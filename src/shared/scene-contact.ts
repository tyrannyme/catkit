import { Box3, Euler, Matrix4, Vector3 } from "three";
import { accessorView, localMatrix, type GlbDocument } from "./glb-complexity.ts";
import { parseGlb } from "./glb.ts";
import type { PlaygroundScene, SceneObject } from "./pack.ts";
import { sceneFloorHeight, terrainDiscSegments } from "./scene-environment.ts";
import { sceneKit } from "./scene-kit.ts";

type Ground = Pick<PlaygroundScene, "ground" | "terrain" | "objects">;
type Face = [Vector3, Vector3, Vector3];
const epsilon = 1e-6;

// The separating axes are the edge normals of both polygons. A shared edge has zero overlap.
function overlap(a: Vector3[], b: Vector3[]) {
  for (const polygon of [a, b]) {
    let previous = polygon.at(-1)!;
    for (const point of polygon) {
      const x = point.z - previous.z,
        z = previous.x - point.x;
      const project = (p: Vector3) => x * p.x + z * p.z;
      const u = a.map(project),
        v = b.map(project);
      if (
        Math.min(Math.max(...u), Math.max(...v)) - Math.max(Math.min(...u), Math.min(...v)) <=
        1e-10 * Math.hypot(x, z)
      )
        return false;
      previous = point;
    }
  }
  return true;
}

function horizontal(doc: GlbDocument, binary: Uint8Array, rotation: Matrix4, topOnly: boolean) {
  const faces: Face[] = [];
  const visited = new Set<number>();
  function visit(i: number, parent: Matrix4) {
    const node = doc.nodes?.[i];
    if (!node || visited.has(i)) return;
    visited.add(i);
    const matrix = parent.clone().multiply(new Matrix4().fromArray(localMatrix(node)));
    for (const child of node.children ?? []) visit(child, matrix);
    if (node.mesh === undefined || node.skin !== undefined) return;
    for (const p of doc.meshes?.[node.mesh]?.primitives ?? []) {
      const pos = accessorView(doc, binary, p.attributes?.POSITION);
      const indices = accessorView(doc, binary, p.indices);
      if (!pos || pos.width !== 3 || (p.mode ?? 4) !== 4 || (p.indices !== undefined && !indices))
        continue;
      const vertices = Array.from({ length: pos.count }, (_, index) =>
        new Vector3(pos.read(index, 0), pos.read(index, 1), pos.read(index, 2)).applyMatrix4(
          matrix,
        ),
      );
      const point = (index: number) => vertices[indices ? indices.read(index, 0) : index];
      for (let j = 0; j + 2 < (indices?.count ?? vertices.length); j += 3) {
        const a = point(j),
          b = point(j + 1),
          c = point(j + 2);
        if (!a || !b || !c || Math.abs(b.y - a.y) > epsilon || Math.abs(c.y - a.y) > epsilon)
          continue;
        const area = (b.z - a.z) * (c.x - a.x) - (c.z - a.z) * (b.x - a.x);
        if (topOnly ? area > 0 : area !== 0) faces.push([a, b, c]);
      }
    }
  }
  for (const i of doc.scenes?.[doc.scene ?? 0]?.nodes ?? []) visit(i, rotation);
  return faces;
}

function flatBase({ terrain }: Ground) {
  if (!terrain || terrain.hillHeight) return;
  const {
    center: [x, z],
    width,
    depth,
  } = terrain;
  if (terrain.shape === "rectangle")
    return [-1, 1].flatMap((sign) => [
      new Vector3(x + (sign * width) / 2, 0, z + (sign * depth) / 2),
      new Vector3(x + (sign * width) / 2, 0, z - (sign * depth) / 2),
    ]);
  return Array.from({ length: terrainDiscSegments }, (_, i) => {
    const angle = (i * 2 * Math.PI) / terrainDiscSegments;
    return new Vector3(x + (width / 2) * Math.cos(angle), 0, z + (depth / 2) * Math.sin(angle));
  });
}

/** Read each used file once. Copies share local faces even when turned about Y. */
export function checkGroundContact(
  scene: Ground,
  tiles: ReadonlyMap<string, unknown>,
  read: (id: string) => Uint8Array | undefined,
  labels: Map<string, string>,
  warn: (message: string) => void,
) {
  const floor = scene.ground === "none" ? undefined : sceneFloorHeight(scene.terrain);
  const base = flatBase(scene);
  if (!tiles.size && !base && floor === undefined) return;
  const groups = new Map<string, SceneObject[]>();
  for (const o of scene.objects) {
    if (o.hidden) continue;
    if (!groups.has(o.modelId)) groups.set(o.modelId, []);
    groups.get(o.modelId)!.push(o);
  }
  const tops: { object: SceneObject; faces: Face[]; box: Box3 }[] = [];
  for (const [id, objects] of [...groups].sort(
    ([a], [b]) => Number(tiles.has(b)) - Number(tiles.has(a)),
  )) {
    const tile = tiles.has(id);
    let parsed;
    try {
      const bytes = read(id);
      if (!bytes) continue;
      parsed = parseGlb(bytes);
    } catch {
      // An unavailable revision must not prevent edits to the rest of the scene.
      continue;
    }
    const { document, binary } = parsed;
    if (!binary) continue;
    const doc = document as GlbDocument;
    const kit = objects.some((o) => o.part) ? sceneKit(doc) : undefined;
    const cache = new Map<string, { faces: Face[]; bounds: Box3 }>();
    for (const o of objects) {
      const [rx, ry, rz] = o.rotation;
      const tilted = rx !== 0 || rz !== 0;
      const key = JSON.stringify([o.part, tilted ? o.rotation : null]);
      let local = cache.get(key);
      if (!local) {
        const matrix = new Matrix4();
        if (tilted) matrix.makeRotationFromEuler(new Euler(rx, ry, rz));
        const faces = horizontal(o.part ? kit!.part(o.part).document : doc, binary, matrix, tile);
        const bounds = new Box3();
        for (const face of faces) for (const point of face) bounds.expandByPoint(point);
        local = { faces, bounds };
        cache.set(key, local);
      }
      if (!local.faces.length) continue;
      const transform = new Matrix4()
        .makeRotationY(tilted ? 0 : ry)
        .scale(new Vector3().setScalar(o.scale));
      transform.setPosition(...o.position);
      const world = (face: Face) => face.map((p) => p.clone().applyMatrix4(transform)) as Face;
      const box = local.bounds.clone().applyMatrix4(transform).expandByScalar(epsilon);
      if (tile) {
        tops.push({ object: o, faces: local.faces.map(world), box });
        continue;
      }
      const nearby = tops.filter((t) => t.box.intersectsBox(box));
      for (const face of local.faces) {
        const y = face[0].y * o.scale + o.position[1];
        let surface =
          floor !== undefined && Math.abs(y - floor) <= epsilon ? "the floor" : undefined;
        if (!surface && !nearby.length && (!base || Math.abs(y) > epsilon)) continue;
        const patch = world(face);
        if (base && Math.abs(y) <= epsilon && overlap(patch, base)) surface = "the terrain";
        if (!surface) {
          const bounds = new Box3().setFromPoints(patch);
          const top = nearby.find(
            (t) =>
              t.box.intersectsBox(bounds) &&
              t.faces.some((f) => Math.abs(y - f[0].y) <= epsilon && overlap(patch, f)),
          );
          if (top) surface = labels.get(top.object.id);
        }
        if (surface) {
          warn(
            `${labels.get(o.id)} has a face flush with ${surface} and may flicker. Raise it by 1 cm.`,
          );
          break;
        }
      }
    }
  }
}
