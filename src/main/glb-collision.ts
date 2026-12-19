import { Matrix4, Vector3 } from "three";
import { ConvexHull } from "three/examples/jsm/math/ConvexHull.js";
import type {
  CollisionShape,
  GlbCollision,
  GlbCollisionResult,
  ModelCollision,
  MovingShape,
} from "../shared/collision.ts";
import {
  accessorView,
  isCardMaterial,
  bindMatrices,
  localMatrix,
  multiply,
  type GlbDocument,
} from "../shared/glb-complexity.ts";
import { parseGlb, writeGlb } from "../shared/glb.ts";

/** Cells along a piece's longest side when measuring how much of a shape it fills. */
const GRID = 32;
/** A piece that fills this much of its bounding box collides as the box. */
const BOX_FILL = 0.85;
/** A piece that fills this much of its convex hull collides as the hull. */
const HULL_FILL = 0.6;
/**
 * At most this share of its width and of its depth high, and at least this wide in
 * metres: ground. It is walked on, so it follows the surface unless the box already fits.
 */
const GROUND_HEIGHT = 0.25;
const GROUND_WIDTH = 1;
/** Thinner than this along an axis, in metres, a piece is flat and has no hull. */
const FLAT = 0.001;
/** The node of a piece's one shape, or of the shape of what doesn't move. */
const BODY = "Collision";
/** The most points a hull keeps. */
const HULL_POINTS = 64;
/** Above this many vertices, a hull is taken from one vertex per cell of a fine grid. */
const HULL_INPUT = 20_000;
const HULL_INPUT_GRID = 256;
/** The most triangles a triangle mesh keeps. */
const TRIMESH_TRIANGLES = 4000;
/** No side of a box is thinner than this, in metres. */
const THINNEST_BOX = 0.01;
/**
 * A clip moves a node when it takes it this far from rest: metres or scale along any
 * axis, or for a turn, 1 - |q·rest| (about 0.16°).
 */
const STILL = { move: 1e-4, turn: 1e-6 };
/** A clip that scales a part below this along any axis takes it to nothing. */
const VANISHED = 0.01;
/** Horizontal slices a skinned body is cut into to size its capsule. */
const CAPSULE_SLICES = 16;

type Point = [number, number, number];
/** `cards` is set when cutout cards were left out of the triangles. */
type Mesh = { positions: number[]; triangles: number[]; cards?: boolean };
type Bounds = { min: Point; max: Point };
type Hull = Mesh & { planes: number[][] };

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Whether a column-major 4×4 matrix mirrors what it transforms. */
function mirrored(m: number[]): boolean {
  const determinant =
    m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) -
    m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) +
    m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!);
  return determinant < 0;
}

/** Every node's world matrix at rest, in the order the scene visits them. */
function worldMatrices(document: GlbDocument): Map<number, number[]> {
  const worlds = new Map<number, number[]>();
  const visit = (index: number, parent: number[]) => {
    const node = document.nodes?.[index];
    if (!node || worlds.has(index)) return;
    const world = multiply(parent, localMatrix(node));
    worlds.set(index, world);
    for (const child of node.children ?? []) visit(child, world);
  };
  for (const root of document.scenes?.[document.scene ?? 0]?.nodes ?? []) visit(root, IDENTITY);
  return worlds;
}

/**
 * Where a skinned primitive's joints carry each vertex at rest, as glTF skins it: a
 * matrix per vertex. Undefined when the skin can't be read.
 */
function skinning(
  document: GlbDocument,
  binary: Uint8Array | undefined,
  attributes: Record<string, number> | undefined,
  matrices: number[][] | undefined,
  vertices: number,
): ((vertex: number) => number[]) | undefined {
  const joints = accessorView(document, binary, attributes?.JOINTS_0);
  const weights = accessorView(document, binary, attributes?.WEIGHTS_0);
  if (!matrices || joints?.width !== 4 || weights?.width !== 4) return undefined;
  if (joints.count < vertices || weights.count < vertices) return undefined;
  return (vertex) => {
    const blended = Array.from({ length: 16 }, () => 0);
    let total = 0;
    for (let influence = 0; influence < 4; influence++) {
      const weight = weights.read(vertex, influence);
      const matrix = weight ? matrices[joints.read(vertex, influence)] : undefined;
      if (!matrix) continue;
      total += weight;
      for (let entry = 0; entry < 16; entry++) blended[entry]! += weight * matrix[entry]!;
    }
    return total ? blended.map((entry) => entry / total) : IDENTITY;
  };
}

/**
 * The triangles of the nodes `include` picks, where they stand at rest, skinned
 * meshes where their joints carry them; undefined if they can't be read. With `fit`,
 * cutout cards (grass, leaves, vines on a card material) are left out, so a tree's
 * shape comes from its trunk and a piece of nothing but cards gets none.
 */
function sceneMesh(
  document: GlbDocument & { materials?: Array<{ name?: string }> },
  binary: Uint8Array | undefined,
  include: (node: number) => boolean = () => true,
  fit = false,
): Mesh | undefined {
  const nodes = document.nodes ?? [];
  const mesh: Mesh = { positions: [], triangles: [] };
  const worlds = worldMatrices(document);
  let readable = true;
  const visit = (index: number, parent: number[], path: number[]) => {
    const node = nodes[index];
    if (!node || path.includes(index)) return;
    const included = include(index);
    if (included && node.extensions?.EXT_mesh_gpu_instancing) readable = false;
    const world = multiply(parent, localMatrix(node));
    const skin =
      node.skin === undefined ? undefined : bindMatrices(document, binary, node.skin, worlds);
    const primitives = included ? (document.meshes?.[node.mesh ?? -1]?.primitives ?? []) : [];
    for (const primitive of primitives) {
      const mode = primitive.mode ?? 4;
      if (mode < 4) continue; // Points and lines don't collide.
      const material = document.materials?.[primitive.material ?? -1];
      if (fit && isCardMaterial(material)) {
        mesh.cards = true;
        continue;
      }
      const positions = accessorView(document, binary, primitive.attributes?.POSITION);
      const indices =
        primitive.indices === undefined
          ? undefined
          : accessorView(document, binary, primitive.indices);
      const carry =
        node.skin === undefined
          ? () => world
          : skinning(document, binary, primitive.attributes, skin, positions?.count ?? 0);
      if (positions?.width !== 3 || (primitive.indices !== undefined && !indices) || !carry) {
        readable = false;
        continue;
      }
      const start = mesh.positions.length / 3;
      for (let vertex = 0; vertex < positions.count; vertex++) {
        const x = positions.read(vertex, 0);
        const y = positions.read(vertex, 1);
        const z = positions.read(vertex, 2);
        const at = carry(vertex);
        for (const axis of [0, 1, 2])
          mesh.positions.push(
            at[axis]! * x + at[4 + axis]! * y + at[8 + axis]! * z + at[12 + axis]!,
          );
      }
      const at = (element: number) => start + (indices ? indices.read(element, 0) : element);
      const count = indices?.count ?? positions.count;
      // A mirrored node turns its triangles inside out; collision faces only count from the front.
      const add = mirrored(world)
        ? (a: number, b: number, c: number) => mesh.triangles.push(a, c, b)
        : (a: number, b: number, c: number) => mesh.triangles.push(a, b, c);
      if (mode === 4)
        for (let element = 0; element + 2 < count; element += 3)
          add(at(element), at(element + 1), at(element + 2));
      else
        for (let element = 2; element < count; element++) {
          // Fans share their first vertex; strips turn every other triangle round.
          const first = mode === 6 ? 0 : element - 2 + (element % 2);
          const second = mode === 6 ? element - 1 : element - 1 - (element % 2);
          add(at(first), at(second), at(element));
        }
    }
    for (const child of node.children ?? []) visit(child, world, [...path, index]);
  };
  for (const root of document.scenes?.[document.scene ?? 0]?.nodes ?? []) visit(root, IDENTITY, []);
  return readable ? mesh : undefined;
}

function boundsOf(positions: ArrayLike<number>): Bounds {
  const min: Point = [Infinity, Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index++) {
    const axis = index % 3;
    if (positions[index]! < min[axis]!) min[axis] = positions[index]!;
    if (positions[index]! > max[axis]!) max[axis] = positions[index]!;
  }
  return { min, max };
}

const sizeOf = ({ min, max }: Bounds) =>
  [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as Point;

/** A shallow slope can fit inside one voxel of the fill test. Check its actual planes. */
function tileShape({ positions, triangles }: Mesh, bounds: Bounds): "box" | "trimesh" {
  if (sizeOf(bounds)[1] < FLAT) return "box";
  const faces = new Set<number>();
  for (let i = 0; i < triangles.length; i += 3) {
    let onFace = false;
    for (let side = 0; side < 6; side++) {
      const axis = side % 3;
      const limit = (side < 3 ? bounds.min : bounds.max)[axis]!;
      const onPlane = (j: number) => Math.abs(positions[3 * triangles[j]! + axis]! - limit) < 1e-5;
      if (onPlane(i) && onPlane(i + 1) && onPlane(i + 2)) {
        faces.add(side);
        onFace = true;
        break;
      }
    }
    if (!onFace) return "trimesh";
  }
  return faces.size === 6 ? "box" : "trimesh";
}

/** Six axes, so a hull keeps the piece's bounds, then a Fibonacci sphere. */
function hullDirections(): number[][] {
  const directions = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const count = HULL_POINTS - directions.length;
  for (let step = 0; step < count; step++) {
    const y = 1 - ((step + 0.5) / count) * 2;
    const ring = Math.sqrt(1 - y * y);
    directions.push([Math.cos(golden * step) * ring, y, Math.sin(golden * step) * ring]);
  }
  return directions;
}

function hullFaces(points: Vector3[]) {
  try {
    const { faces } = new ConvexHull().setFromPoints(points);
    return faces.length ? faces : undefined;
  } catch {
    return undefined; // Fewer than four points.
  }
}

/**
 * The convex hull, cut down to the points furthest along a fixed set of directions.
 * Undefined when the piece is flat and has no hull.
 */
function convexHull({ positions }: Mesh, bounds: Bounds): Hull | undefined {
  if (Math.min(...sizeOf(bounds)) < FLAT) return undefined;
  const count = positions.length / 3;
  const points: Vector3[] = [];
  const cell = Math.max(...sizeOf(bounds)) / HULL_INPUT_GRID;
  const taken = new Set<string>();
  for (let index = 0; index < positions.length; index += 3) {
    const [x, y, z] = [positions[index]!, positions[index + 1]!, positions[index + 2]!];
    if (count > HULL_INPUT) {
      const key = `${Math.round(x / cell)},${Math.round(y / cell)},${Math.round(z / cell)}`;
      if (taken.has(key)) continue;
      taken.add(key);
    }
    points.push(new Vector3(x, y, z));
  }
  let faces = hullFaces(points);
  if (!faces) return undefined;
  const corners = (face: NonNullable<typeof faces>[number]) => [
    face.edge.head().point,
    face.edge.next.head().point,
    face.edge.next.next.head().point,
  ];
  const onHull = [...new Set(faces.flatMap(corners))];
  if (onHull.length > HULL_POINTS) {
    const kept = new Set<Vector3>();
    for (const [x, y, z] of hullDirections()) {
      let best = onHull[0]!;
      let furthest = -Infinity;
      for (const point of onHull) {
        const along = point.x * x! + point.y * y! + point.z * z!;
        if (along > furthest) {
          furthest = along;
          best = point;
        }
      }
      kept.add(best);
    }
    faces = hullFaces([...kept]) ?? faces;
  }
  const hull: Hull = { positions: [], triangles: [], planes: [] };
  const indices = new Map<Vector3, number>();
  for (const face of faces) {
    for (const point of corners(face)) {
      let index = indices.get(point);
      if (index === undefined) {
        index = indices.size;
        indices.set(point, index);
        hull.positions.push(point.x, point.y, point.z);
      }
      hull.triangles.push(index);
    }
    hull.planes.push([face.normal.x, face.normal.y, face.normal.z, face.constant]);
  }
  return hull;
}

/** How much of its bounding box and of its convex hull the piece fills. */
function measureFill(
  { positions, triangles }: Mesh,
  bounds: Bounds,
  hull: Hull | undefined,
): { box: number; hull: number } {
  const size = sizeOf(bounds);
  const cell = Math.max(...size) / GRID || 1;
  // One empty layer all round, so the outside is connected.
  const dims = size.map((side) => Math.floor(side / cell) + 3) as Point;
  const at = (x: number, y: number, z: number) => x + dims[0] * (y + dims[1] * z);
  const grid = new Uint8Array(dims[0] * dims[1] * dims[2]);
  const SURFACE = 1;
  const OUTSIDE = 2;
  for (let index = 0; index < triangles.length; index += 3) {
    const [a, b, c] = [triangles[index]!, triangles[index + 1]!, triangles[index + 2]!].map(
      (vertex) => [0, 1, 2].map((axis) => positions[vertex * 3 + axis]! - bounds.min[axis]!),
    ) as [Point, Point, Point];
    const longest = Math.max(
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
      Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]),
      Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]),
    );
    const steps = Math.max(1, Math.ceil(longest / (cell / 2)));
    for (let i = 0; i <= steps; i++)
      for (let j = 0; j <= steps - i; j++) {
        const u = i / steps;
        const v = j / steps;
        const w = 1 - u - v;
        grid[
          at(
            Math.floor((u * a[0] + v * b[0] + w * c[0]) / cell) + 1,
            Math.floor((u * a[1] + v * b[1] + w * c[1]) / cell) + 1,
            Math.floor((u * a[2] + v * b[2] + w * c[2]) / cell) + 1,
          )
        ] = SURFACE;
      }
  }
  // Everything the outside can't reach is the piece, so closed parts count as solid.
  const stack = [0];
  grid[0] = OUTSIDE;
  const steps = [1, -1, dims[0], -dims[0], dims[0] * dims[1], -dims[0] * dims[1]];
  while (stack.length) {
    const current = stack.pop()!;
    const x = current % dims[0];
    const y = Math.floor(current / dims[0]) % dims[1];
    const z = Math.floor(current / (dims[0] * dims[1]));
    for (const [direction, step] of steps.entries()) {
      const edge =
        (direction === 0 && x === dims[0] - 1) ||
        (direction === 1 && x === 0) ||
        (direction === 2 && y === dims[1] - 1) ||
        (direction === 3 && y === 0) ||
        (direction === 4 && z === dims[2] - 1) ||
        (direction === 5 && z === 0);
      if (edge || grid[current + step]) continue;
      grid[current + step] = OUTSIDE;
      stack.push(current + step);
    }
  }
  let solid = 0;
  let inHull = 0;
  for (let z = 1; z < dims[2] - 1; z++)
    for (let y = 1; y < dims[1] - 1; y++)
      for (let x = 1; x < dims[0] - 1; x++) {
        if (grid[at(x, y, z)] !== OUTSIDE) {
          solid++;
          inHull++;
          continue;
        }
        const px = (x - 0.5) * cell + bounds.min[0];
        const py = (y - 0.5) * cell + bounds.min[1];
        const pz = (z - 0.5) * cell + bounds.min[2];
        if (hull?.planes.every(([a, b, c, d]) => a! * px + b! * py + c! * pz <= d!)) inHull++;
      }
  return {
    box: solid / ((dims[0] - 2) * (dims[1] - 2) * (dims[2] - 2)),
    hull: inHull ? solid / inHull : 1,
  };
}

/** The shape that fits a piece, given how much of each it fills. */
export function chooseCollisionShape(
  fill: { box: number; hull: number },
  [width, height, depth]: readonly [number, number, number],
  hasHull: boolean,
): CollisionShape {
  if (!hasHull || fill.box >= BOX_FILL) return "box";
  if (Math.max(width, depth) >= GROUND_WIDTH && height <= Math.min(width, depth) * GROUND_HEIGHT)
    return "trimesh";
  return fill.hull >= HULL_FILL ? "convex" : "trimesh";
}

/**
 * The triangles with vertices merged on a grid just coarse enough to leave at most
 * `limit`. Winding is kept; triangles that collapse or repeat are dropped.
 */
function reduceTriangles(mesh: Mesh, bounds: Bounds, limit: number): Mesh {
  const weld = (cell: number): Mesh => {
    const cells = new Map<string, number>();
    const out: Mesh = { positions: [], triangles: [] };
    const merged = new Int32Array(mesh.positions.length / 3);
    for (let vertex = 0; vertex < merged.length; vertex++) {
      const x = mesh.positions[vertex * 3]!;
      const y = mesh.positions[vertex * 3 + 1]!;
      const z = mesh.positions[vertex * 3 + 2]!;
      const key = `${Math.round((x - bounds.min[0]) / cell)},${Math.round((y - bounds.min[1]) / cell)},${Math.round((z - bounds.min[2]) / cell)}`;
      let index = cells.get(key);
      if (index === undefined) {
        index = cells.size;
        cells.set(key, index);
        out.positions.push(x, y, z);
      }
      merged[vertex] = index;
    }
    const seen = new Set<string>();
    for (let index = 0; index < mesh.triangles.length; index += 3) {
      const a = merged[mesh.triangles[index]!]!;
      const b = merged[mesh.triangles[index + 1]!]!;
      const c = merged[mesh.triangles[index + 2]!]!;
      if (a === b || b === c || c === a) continue;
      const key = [a, b, c].sort((p, q) => p - q).join();
      if (seen.has(key)) continue;
      seen.add(key);
      out.triangles.push(a, b, c);
    }
    return out;
  };
  // Half a millimetre merges only what already touches.
  let cell = 0.0005;
  let reduced = weld(cell);
  const largest = Math.max(...sizeOf(bounds));
  while (reduced.triangles.length / 3 > limit && cell < largest) {
    cell *= 1.5;
    reduced = weld(cell);
  }
  return reduced;
}

type CollisionGlb = GlbDocument & {
  animations?: Array<{
    channels?: Array<{ sampler?: number; target?: { node?: number; path?: string } }>;
    samplers?: Array<{ output?: number; interpolation?: string }>;
  }>;
  buffers?: Array<{ byteLength: number }>;
  extensionsUsed?: string[];
  extensions?: Record<string, unknown>;
};

/** Adds a mesh that only physics refers to, so no renderer draws it, after the binary chunk's end. */
function appendMesh(document: CollisionGlb, binary: Uint8Array, mesh: Mesh) {
  const positions = Float32Array.from(mesh.positions);
  const vertexCount = positions.length / 3;
  const indices =
    vertexCount > 65_535 ? Uint32Array.from(mesh.triangles) : Uint16Array.from(mesh.triangles);
  const offset = Math.ceil(binary.length / 4) * 4;
  const indexOffset = offset + positions.byteLength;
  const total = indexOffset + indices.byteLength;
  const out = new Uint8Array(Math.ceil(total / 4) * 4);
  out.set(binary);
  out.set(new Uint8Array(positions.buffer), offset);
  out.set(new Uint8Array(indices.buffer), indexOffset);
  document.buffers = [{ ...document.buffers?.[0], byteLength: out.length }];
  const bufferViews = (document.bufferViews ??= []) as Array<Record<string, number>>;
  const accessors = (document.accessors ??= []);
  const meshes = (document.meshes ??= []);
  const { min, max } = boundsOf(positions);
  bufferViews.push(
    { buffer: 0, byteOffset: offset, byteLength: positions.byteLength, target: 34962 },
    { buffer: 0, byteOffset: indexOffset, byteLength: indices.byteLength, target: 34963 },
  );
  accessors.push(
    {
      bufferView: bufferViews.length - 2,
      componentType: 5126,
      count: vertexCount,
      type: "VEC3",
      min,
      max,
    },
    {
      bufferView: bufferViews.length - 1,
      componentType: indices instanceof Uint32Array ? 5125 : 5123,
      count: indices.length,
      type: "SCALAR",
    },
  );
  meshes.push({
    name: "Collision",
    primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }],
  });
  return { binary: out, mesh: meshes.length - 1, size: sizeOf({ min, max }) };
}

/** The nodes some clip takes away from their rest pose, and those it scales to nothing. */
function movingNodes(
  document: CollisionGlb,
  binary: Uint8Array,
): { moving: Set<number>; vanishing: Set<number> } {
  const moving = new Set<number>();
  const vanishing = new Set<number>();
  for (const animation of document.animations ?? [])
    for (const channel of animation.channels ?? []) {
      const index = channel.target?.node ?? -1;
      const node = document.nodes?.[index];
      const path = channel.target?.path;
      // Every scale key is read, to find one that takes the part to nothing.
      if (!node || (path !== "scale" && moving.has(index))) continue;
      if (path !== "translation" && path !== "rotation" && path !== "scale") continue;
      const rest =
        path === "translation"
          ? (node.translation ?? [0, 0, 0])
          : path === "rotation"
            ? (node.rotation ?? [0, 0, 0, 1])
            : (node.scale ?? [1, 1, 1]);
      const sampler = animation.samplers?.[channel.sampler ?? -1];
      const values = accessorView(document, binary, sampler?.output);
      if (!values || values.width !== rest.length || node.matrix) {
        moving.add(index);
        continue;
      }
      // A cubic spline keeps each key's tangents either side of its value.
      const [first, step] = sampler?.interpolation === "CUBICSPLINE" ? [1, 3] : [0, 1];
      for (let key = first; key < values.count; key += step) {
        if (path !== "scale" && moving.has(index)) break;
        const value = rest.map((_, component) => values.read(key, component));
        const off =
          path === "rotation"
            ? 1 - Math.abs(value.reduce((sum, part, component) => sum + part * rest[component]!, 0))
            : Math.max(...value.map((part, component) => Math.abs(part - rest[component]!)));
        if (off > (path === "rotation" ? STILL.turn : STILL.move)) moving.add(index);
        if (path === "scale" && value.some((part) => Math.abs(part) < VANISHED))
          vanishing.add(index);
      }
    }
  return { moving, vanishing };
}

/**
 * An upright capsule around a body's middle, sized from its rest pose: the median
 * across horizontal slices of how far the body reaches from its axis, so arms held
 * out don't widen it. Undefined when that is wider than the body is tall.
 */
export function fitCapsule(
  { positions }: Mesh,
  bounds: Bounds,
): { radius: number; height: number; centre: Point } | undefined {
  const height = bounds.max[1] - bounds.min[1];
  const sliceOf = (index: number) =>
    Math.min(
      CAPSULE_SLICES - 1,
      Math.floor(((positions[index + 1]! - bounds.min[1]) / (height || 1)) * CAPSULE_SLICES),
    );
  const slices = Array.from({ length: CAPSULE_SLICES }, () => ({
    min: [Infinity, Infinity],
    max: [-Infinity, -Infinity],
    reach: 0,
  }));
  for (let index = 0; index < positions.length; index += 3) {
    const slice = slices[sliceOf(index)]!;
    for (const [side, axis] of [
      [0, 0],
      [1, 2],
    ] as const) {
      slice.min[side] = Math.min(slice.min[side]!, positions[index + axis]!);
      slice.max[side] = Math.max(slice.max[side]!, positions[index + axis]!);
    }
  }
  const used = slices.filter((slice) => slice.min[0]! <= slice.max[0]!);
  const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
  const x = median(used.map((slice) => (slice.min[0]! + slice.max[0]!) / 2));
  const z = median(used.map((slice) => (slice.min[1]! + slice.max[1]!) / 2));
  for (let index = 0; index < positions.length; index += 3) {
    const slice = slices[sliceOf(index)]!;
    slice.reach = Math.max(
      slice.reach,
      Math.hypot(positions[index]! - x, positions[index + 2]! - z),
    );
  }
  const radius = Math.max(median(used.map((slice) => slice.reach)), THINNEST_BOX / 2);
  if (radius * 2 > height) return undefined;
  return { radius, height, centre: [x, (bounds.min[1] + bounds.max[1]) / 2, z] };
}

/** Where a shape's node sits under `parent` so that at rest it stands at `at`, unturned, in the scene. */
function placement(parent: number[], at: Point): { translation?: Point; matrix?: number[] } {
  const inverse = new Matrix4().fromArray(parent).invert();
  const local = inverse.multiply(new Matrix4().makeTranslation(...at)).toArray();
  const turned = [0, 1, 2, 4, 5, 6, 8, 9, 10].some(
    (entry) => Math.abs(local[entry]! - IDENTITY[entry]!) > 1e-6,
  );
  if (turned) return { matrix: local };
  const translation = [local[12]!, local[13]!, local[14]!] as Point;
  return translation.some((value) => Math.abs(value) > 1e-9) ? { translation } : {};
}

/**
 * The GLB with its collision added as OMI_physics_shape and OMI_physics_body, which
 * other engines ignore. Nothing already in the GLB changes, and the same bytes always
 * give the same result.
 *
 * - A static piece gets one shape, which Godot imports as a StaticBody3D.
 * - A jointed piece's parts that never move share that static shape. Each node a clip
 *   moves gets a shape for itself and every part that rides on it, on a static body
 *   under that node. Godot moves a StaticBody3D with its parent, whatever moves that; a
 *   kinematic body imports as an AnimatableBody3D that syncs to physics, which stays
 *   where it was when its parent moves. These are boxes or hulls: a triangle mesh is
 *   hollow, so what a moving one overlaps can end up inside.
 * - A skinned piece gets one kinematic body on its root, sized from its rest pose: a
 *   capsule, or a box when it is wider than it is tall. It doesn't follow the limbs, or
 *   the piece: a static one that did would push away the CharacterBody3D a game moves
 *   the piece with.
 */
export function addGlbCollision(
  bytes: Uint8Array,
  setting?: ModelCollision,
  tile = false,
): GlbCollisionResult {
  if (setting === "none") return { bytes, without: "has collision turned off" };
  const { document: raw, binary } = parseGlb(bytes);
  const document = raw as CollisionGlb;
  if (document.extensions?.OMI_physics_shape || document.extensions?.KHR_implicit_shapes)
    return { bytes, without: "already has its own collision" };
  const unreadable = {
    bytes,
    without: "has geometry CatKit can't read, such as compressed meshes",
  };
  const vanishingOnly = "only has parts its clips scale to nothing, which can't carry collision";
  const cardsOnly = "is all cutout cards, such as grass or leaves, which nothing collides with";
  // A shape chosen by hand covers everything; a fitted one leaves the cards out.
  const fit = !setting;
  const scene = document.scenes?.[document.scene ?? 0];
  const nodes = (document.nodes ??= []) as Array<Record<string, unknown> & { children?: number[] }>;
  if (!binary || !scene) return unreadable;

  const shapes: Array<Record<string, unknown>> = [];
  let output = binary;
  /** Adds the shape that fits the mesh, and returns it with where its node stands at rest. */
  const addShape = (mesh: Mesh, moving: boolean, skinned = false) => {
    const bounds = boundsOf(mesh.positions);
    const hull =
      tile || setting === "box" || (setting === "trimesh" && !moving) || (skinned && !setting)
        ? undefined
        : convexHull(mesh, bounds);
    const capsule = skinned && !setting ? fitCapsule(mesh, bounds) : undefined;
    // A ramp needs its original triangles. Even a reduced mesh can lose seam vertices.
    let shape: CollisionShape | MovingShape = tile
      ? tileShape(mesh, bounds)
      : capsule
        ? "capsule"
        : setting === "trimesh"
          ? "trimesh"
          : setting === "box" || (setting === "convex" && !hull) || (skinned && !setting)
            ? "box"
            : (setting ??
              chooseCollisionShape(measureFill(mesh, bounds, hull), sizeOf(bounds), Boolean(hull)));
    if (moving && shape === "trimesh") shape = hull ? "convex" : "box";
    const centre = bounds.min.map((low, axis) => (low + bounds.max[axis]!) / 2) as Point;
    const info: { points?: number; triangles?: number; size?: number[] } = {};
    if (shape === "capsule") {
      shapes.push({
        type: "capsule",
        capsule: { radius: capsule!.radius, height: capsule!.height },
      });
      info.size = [2 * capsule!.radius, capsule!.height, 2 * capsule!.radius];
      return { shape, info, at: capsule!.centre };
    }
    if (shape === "box") {
      const size = sizeOf(bounds).map((side) => Math.max(side, THINNEST_BOX));
      if (tile) centre[1] = bounds.max[1] - size[1]! / 2;
      info.size = size;
      shapes.push({ type: "box", box: { size } });
      return { shape, info, at: centre };
    }
    const triangles =
      shape === "trimesh"
        ? tile
          ? mesh
          : reduceTriangles(mesh, bounds, TRIMESH_TRIANGLES)
        : hull!;
    const added = appendMesh(document, output, triangles);
    output = added.binary;
    shapes.push({ type: shape, [shape]: { mesh: added.mesh } });
    info.size = added.size;
    if (shape === "trimesh") info.triangles = triangles.triangles.length / 3;
    else info.points = triangles.positions.length / 3;
    return { shape, info, at: [0, 0, 0] as Point };
  };
  const collision: GlbCollision = {};
  const added: Array<Record<string, unknown>> = [];

  if (nodes.some((node) => node.skin !== undefined && node.mesh !== undefined)) {
    const mesh = sceneMesh(document, binary, undefined, fit);
    if (mesh?.cards && !mesh.triangles.length) return { bytes, without: cardsOnly };
    if (!mesh?.triangles.length) return unreadable;
    const { shape, info, at } = addShape(mesh, true, true);
    collision.moving = [
      { node: BODY, shape: shape as MovingShape, ...info, ...boundsOf(mesh.positions) },
    ];
    added.push({
      name: BODY,
      ...placement(IDENTITY, at),
      extensions: {
        OMI_physics_body: { motion: { type: "kinematic" }, collider: { shape: 0 } },
      },
    });
    scene.nodes = [...(scene.nodes ?? []), nodes.length];
  } else {
    // Each node rides with the nearest node a clip moves, itself included: -1 for none.
    const { moving, vanishing } = movingNodes(document, binary);
    const worlds = worldMatrices(document);
    const riding = new Map<number, number>();
    // A part a clip scales to nothing, to pop in or vanish, gets no shape, and neither
    // does what hangs from it: its body would have no size, which no engine can use.
    const unsized = new Set<number>();
    const ride = (index: number, carrier: number, sized: boolean) => {
      if (riding.has(index)) return;
      const own = moving.has(index) ? index : carrier;
      const keeps = sized && !vanishing.has(index);
      if (!keeps && own >= 0) unsized.add(own);
      riding.set(index, own);
      for (const child of nodes[index]?.children ?? []) ride(child, own, keeps);
    };
    for (const root of scene.nodes ?? []) ride(root, -1, true);
    /** A moving node's part: its own mesh, or the first below it that doesn't move by itself. */
    const partOf = (carrier: number) => {
      const node = nodes[carrier]!;
      const part = [carrier, ...(node.children ?? [])].find(
        (index) => nodes[index]?.mesh !== undefined && (index === carrier || !moving.has(index)),
      );
      return String(nodes[part ?? carrier]?.name ?? `Node ${carrier}`);
    };
    const meshes = new Map<number, Mesh>();
    let cards = false;
    for (const carrier of [-1, ...[...worlds.keys()].filter((index) => moving.has(index))]) {
      const mesh = sceneMesh(document, binary, (node) => riding.get(node) === carrier, fit);
      if (!mesh) return unreadable;
      cards ||= mesh.cards === true;
      if (!mesh.triangles.length) continue;
      if (unsized.has(carrier)) (collision.vanishing ??= []).push(partOf(carrier));
      else meshes.set(carrier, mesh);
    }
    if (!meshes.size)
      return collision.vanishing
        ? { bytes, without: vanishingOnly }
        : cards
          ? { bytes, without: cardsOnly }
          : unreadable;
    for (const [carrier, mesh] of meshes) {
      const { shape, info, at } = addShape(mesh, carrier >= 0);
      const body = { collider: { shape: shapes.length - 1 } };
      if (carrier < 0) {
        Object.assign(collision, {
          shape: shape as CollisionShape,
          node: BODY,
          ...info,
          // What the pack check holds a shape fitted without its cards to, such as a trunk.
          ...(mesh.cards ? { fitted: boundsOf(mesh.positions) } : {}),
        });
        added.push({
          name: BODY,
          // A box always carries where it is, as it always has: releases of pieces
          // that don't move keep their bytes.
          ...(shape === "box" ? { translation: at } : {}),
          extensions: { OMI_physics_body: body },
        });
        scene.nodes = [...(scene.nodes ?? []), nodes.length + added.length - 1];
        continue;
      }
      // Named after the part it follows, which is how the pack check finds that part.
      const node = nodes[carrier]!;
      const name = partOf(carrier);
      (collision.moving ??= []).push({
        part: name,
        node: `${name} collision`,
        shape: shape as MovingShape,
        ...info,
        ...boundsOf(mesh.positions),
      });
      added.push({
        name: `${name} collision`,
        ...placement(worlds.get(carrier)!, at),
        extensions: { OMI_physics_body: body },
      });
      node.children = [...(node.children ?? []), nodes.length + added.length - 1];
    }
  }

  nodes.push(...added);
  document.extensionsUsed = [
    ...new Set([...(document.extensionsUsed ?? []), "OMI_physics_shape", "OMI_physics_body"]),
  ];
  document.extensions = { ...document.extensions, OMI_physics_shape: { shapes } };
  return { bytes: writeGlb(document, output), collision };
}
