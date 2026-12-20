import { Matrix3, Matrix4, Vector3 } from "three";
import { accessorView, localMatrix, type GlbDocument } from "./glb-complexity.ts";
import { parseGlb } from "./glb.ts";
import type { Acceptance } from "./model-review.ts";

export const sides = ["xMin", "xMax", "yMin", "yMax"] as const;
export type Side = (typeof sides)[number];
type Labels = NonNullable<Acceptance["edges"]>;
export type TileGrid = {
  size: number;
  quads: number;
  heights: number[][];
  kinds: string[][];
  edges: Labels;
};
type Sample = { along: number; height: number; materials: string[]; normals: string[] };
export type Edge = { name: string; side: Side; points: Sample[]; forward: string; reverse: string };
export type Tile = {
  size: number;
  /** The height of its lowest point. */
  low: number;
  edges: Record<Side, Edge>;
  errors: string[];
  grid?: TileGrid;
};
const round = (n: number) => Math.round(n * 1e5) / 1e5;
const snapped = (n: number) => Math.abs(n - Math.round(n * 16) / 16) < 1e-5;
const sort = (a: Sample, b: Sample) => a.along - b.along || a.height - b.height;
const mirror = (points: Sample[], size: number) =>
  points.map((p) => ({ ...p, along: round(size - p.along) })).sort(sort);
const signature = (points: Sample[]) => points.map((p) => p.along + "," + p.height).join(";");
type Vertex = { x: number; y: number; z: number; normal?: Vector3 };
type Face = { vertices: Vertex[]; material: string };

/** Read only triangles used by the active scene. Convert glTF to the axes of the tile script. */
function triangles(bytes: Uint8Array) {
  const { document, binary } = parseGlb(bytes);
  const doc = document as GlbDocument;
  const faces: Face[] = [];
  const path = new Set<number>();
  function visit(index: number, parent: Matrix4) {
    const node = doc.nodes?.[index];
    if (!node || path.has(index)) throw new Error("Invalid tile hierarchy.");
    path.add(index);
    const matrix = parent.clone().multiply(new Matrix4().fromArray(localMatrix(node)));
    const normalMatrix = new Matrix3().getNormalMatrix(matrix);
    for (const p of doc.meshes?.[node.mesh ?? -1]?.primitives ?? []) {
      const pos = accessorView(doc, binary, p.attributes?.POSITION);
      const normal = accessorView(doc, binary, p.attributes?.NORMAL);
      const indices = accessorView(doc, binary, p.indices);
      if (!pos || pos.width !== 3 || (p.mode ?? 4) !== 4 || (p.indices !== undefined && !indices))
        throw new Error("Tile checks need readable mesh triangles.");
      const material = doc.materials?.[p.material ?? -1]?.name ?? String(p.material ?? "default");
      const vertices = Array.from({ length: pos.count }, (_, i) => {
        const point = new Vector3(pos.read(i, 0), pos.read(i, 1), pos.read(i, 2)).applyMatrix4(
          matrix,
        );
        const v: Vertex = { x: round(point.x), y: round(-point.z), z: round(point.y) };
        if (normal && normal.width === 3) {
          const n = new Vector3(
            normal.read(i, 0),
            normal.read(i, 1),
            normal.read(i, 2),
          ).applyNormalMatrix(normalMatrix);
          v.normal = new Vector3(n.x, -n.z, n.y);
        }
        return v;
      });
      for (let i = 0; i < (indices?.count ?? vertices.length); i += 3) {
        const corners = [i, i + 1, i + 2].map((j) => vertices[indices ? indices.read(j, 0) : j]!);
        if (corners.some((v) => !v)) throw new Error("Invalid tile triangle.");
        faces.push({ vertices: corners, material });
      }
    }
    for (const c of node.children ?? []) visit(c, matrix);
    path.delete(index);
  }
  for (const root of doc.scenes?.[doc.scene ?? 0]?.nodes ?? []) visit(root, new Matrix4());
  return faces;
}

/** Only a square lattice with two complementary triangles of one material per cell is recoverable. */
function recover(faces: Face[], size: number, edges: Labels): TileGrid | string {
  const incomplete = "The triangles do not form a square grid with two triangles per cell.";
  const n = Math.sqrt(faces.length / 2);
  if (!Number.isInteger(n) || !n) return incomplete;
  const heights = Array.from({ length: n + 1 }, () => Array<number>(n + 1).fill(NaN));
  const kinds = Array.from({ length: n }, () => Array<string>(n).fill(""));
  const masks = new Map<number, number>();
  for (const { vertices, material } of faces) {
    const coords = vertices.map(({ x, y, z }) => ({
      x: (x / size + 0.5) * n,
      y: (y / size + 0.5) * n,
      z,
    }));
    if (
      coords.some((p) =>
        [p.x, p.y].some((v) => v < 0 || v > n || Math.abs(v - Math.round(v)) > 1e-4),
      )
    )
      return "The vertices do not lie on an evenly spaced square grid.";
    if (coords.some((p) => !snapped(p.z))) return "A vertex height is not a multiple of 1/16 m.";
    const x = Math.round(Math.min(...coords.map((p) => p.x))),
      y = Math.round(Math.min(...coords.map((p) => p.y)));
    if (x >= n || y >= n) return incomplete;
    let mask = 0;
    for (const point of coords) {
      const col = Math.round(point.x),
        row = Math.round(point.y);
      if (col > x + 1 || row > y + 1) return incomplete;
      const h = Math.round(point.z * 16),
        prev = heights[row]![col]!;
      if (Number.isFinite(prev) && prev !== h) return "A grid point has more than one height.";
      heights[row]![col] = h;
      mask |= 1 << (col - x + 2 * (row - y));
    }
    if (![7, 11, 13, 14].includes(mask)) return incomplete;
    const key = y * n + x;
    const other = masks.get(key);
    if (other !== undefined) {
      if ((mask | other) !== 15 || ![6, 9].includes(mask & other)) return incomplete;
      if (kinds[y]![x] !== material) return "A grid cell uses more than one material.";
      masks.set(key, 15);
    } else {
      masks.set(key, mask);
      kinds[y]![x] = material;
    }
  }
  if (masks.size !== n * n || [...masks.values()].some((m) => m !== 15)) return incomplete;
  return { size, quads: n, heights, kinds, edges };
}

export function tileSize(acceptance?: Acceptance) {
  const grid = acceptance?.grid;
  if (!grid?.x || grid.x !== grid.y)
    throw new Error("Ground tiles need equal grid.x and grid.y in metres.");
  return grid.x;
}

export function glbEdges(bytes: Uint8Array, acceptance: Acceptance): Tile {
  const size = tileSize(acceptance),
    half = size / 2;
  const labels = acceptance.edges ?? {};
  const faces = triangles(bytes);
  const errors = new Set<string>();
  const edges = {} as Tile["edges"];
  const samples = sides.map(() => new Map<string, Sample>());
  const open = new Map<string, number>();
  const xyz = (v: Vertex) => new Vector3(v.x, v.y, v.z);
  for (const { vertices, material } of faces) {
    const [a, b, c] = vertices as [Vertex, Vertex, Vertex];
    const faceNormal = xyz(b)
      .sub(xyz(a))
      .cross(xyz(c).sub(xyz(a)))
      .normalize();
    for (const [i, v] of vertices.entries()) {
      const next = vertices[(i + 1) % 3]!;
      if (Math.max(Math.abs(v.x), Math.abs(v.y)) > half + 1e-5)
        errors.add("A vertex lies outside the tile border. Centre the cell on the origin.");
      let border = false;
      for (const [sideIndex, side] of sides.entries()) {
        const axis = sideIndex < 2 ? "x" : "y";
        const limit = sideIndex % 2 ? half : -half;
        if (Math.abs(v[axis] - limit) > 1e-5) continue;
        if (Math.abs(next[axis] - limit) <= 1e-5) border = true;
        if (![v.x, v.y, v.z].every(snapped))
          errors.add(side + " has a vertex off the 1/16 m grid.");
        const along = round(v[axis === "x" ? "y" : "x"] + half);
        const key = along + "," + v.z;
        const map = samples[sideIndex]!;
        const sample: Sample = map.get(key) ?? { along, height: v.z, materials: [], normals: [] };
        if (!sample.materials.includes(material)) sample.materials.push(material);
        if (v.normal && v.normal.dot(faceNormal) < 0.99999) {
          // Use the edge frame, so two perpendicular sides can be compared after a turn.
          const outward = (axis === "x" ? v.normal.x : v.normal.y) * Math.sign(limit);
          const tangent = axis === "x" ? v.normal.y : v.normal.x;
          const normal = [outward, tangent, v.normal.z].map((n) => Math.round(n * 1000)).join(",");
          if (!sample.normals.includes(normal)) sample.normals.push(normal);
        }
        map.set(key, sample);
      }
      if (!border) {
        const key = [xyz(v).toArray().join(","), xyz(next).toArray().join(",")].sort().join(";");
        open.set(key, (open.get(key) ?? 0) + 1);
      }
    }
  }
  if ([...open.values()].some((n) => n === 1))
    errors.add("An open edge is off the cell border. Check for holes or inset vertices.");
  for (const [i, side] of sides.entries()) {
    const points = [...samples[i]!.values()].sort(sort);
    if (points[0]?.along !== 0 || points.at(-1)?.along !== size)
      errors.add(side + " does not span the cell border.");
    for (const p of points) {
      p.materials.sort();
      p.normals.sort();
    }
    edges[side] = {
      side,
      name: labels[side] ?? "",
      points,
      forward: signature(points),
      reverse: signature(mirror(points, size)),
    };
  }
  const grid = recover(faces, size, labels);
  const low = faces.reduce(
    (least, face) => Math.min(least, ...face.vertices.map((v) => v.z)),
    Infinity,
  );
  return { size, low, edges, errors: [...errors], ...(typeof grid === "string" ? {} : { grid }) };
}

/** A release records the exact grid or explains why it cannot represent this surface. */
export function tileGrid(bytes: Uint8Array, acceptance: Acceptance): TileGrid | string {
  try {
    return recover(triangles(bytes), tileSize(acceptance), acceptance.edges ?? {});
  } catch (cause) {
    return cause instanceof Error ? cause.message : "The tile triangles could not be read.";
  }
}

export function compareEdges(a: Edge, b: Edge, size: number, other: string) {
  const label = `${a.side} '${a.name}'`;
  const reversed = mirror(b.points, size);
  const match = (points: Sample[]) =>
    a.points.findIndex((p, i) => p.along !== points[i]?.along || p.height !== points[i]?.height);
  const score = (points: Sample[]) =>
    points.reduce(
      (n, p, i) => n + Number(p.along === a.points[i]?.along && p.height === a.points[i]?.height),
      0,
    );
  const flipped = score(reversed) > score(b.points);
  const points = flipped ? reversed : b.points;
  const index = match(points);
  if (index >= 0 || a.points.length !== points.length) {
    const p = a.points[index],
      q = points[index];
    if (p && q && p.along === q.along && a.points.length === points.length) {
      const delta = p.height - q.height;
      return {
        error: `${label} is ${+(Math.abs(delta) * 100).toFixed(2)} cm ${delta > 0 ? "higher" : "lower"} than on ${other}, ${p.along} m along.`,
      };
    }
    return {
      error: `${label} and ${b.side} on ${other} need the same border vertices (${a.points.length} vs ${points.length}).`,
    };
  }
  const notes: string[] = [];
  if (a.points.some((p, i) => p.materials.join("|") !== points[i]!.materials.join("|")))
    notes.push(`${label} uses different materials from ${other}.`);
  const otherNormals = (sample: Sample) =>
    sample.normals
      .map((n) => {
        const [out, along, up] = n.split(",").map(Number);
        return [-out!, flipped ? -along! : along, up].join(",");
      })
      .sort()
      .join("|");
  if (a.points.some((p, i) => p.normals.join("|") !== otherNormals(points[i]!)))
    notes.push(`${label} has different smooth normals from ${other}. Check the lighting seam.`);
  return { notes };
}
