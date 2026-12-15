import { Euler, Quaternion, Vector3 } from "three";
import type { SceneObject } from "./pack.ts";
import type { Tile } from "./glb-edges.ts";
import { GRID_TOLERANCE } from "./model-review.ts";

export function mapCells(rows: string[], legend: Record<string, string>) {
  let width: number | undefined;
  return rows.flatMap((line, row) => {
    const cells = line.trim().split(/\s+/);
    width ??= cells.length;
    if (!line.trim() || cells.length !== width)
      throw new Error("Map row " + (row + 1) + " needs " + width + " cells.");
    return cells.flatMap((cell, column) => {
      if (cell === ".") return [];
      const key = cell.replace(/[0-3]$/, "");
      const id = Object.hasOwn(legend, key) && legend[key];
      if (!id) throw new Error(`Unknown tile '${cell}' at row ${row + 1}, column ${column + 1}.`);
      return [{ row, column, id, turn: Number(cell.slice(key.length)) }];
    });
  });
}

// Clockwise from north, measured in Blender's axes. Positive scene yaw turns west.
const perimeter = ["yMax", "xMax", "yMin", "xMin"] as const;
type Cell = { tile: Tile; object: SceneObject; turn: number; col: number; row: number };
function border(cell: Cell, direction: number, opposite: boolean) {
  const side = perimeter[(direction + cell.turn + 4) % 4]!;
  const edge = cell.tile.edges[side];
  const forward = (side === "yMax" || side === "xMin") !== opposite;
  return { edge, signature: forward ? edge.forward : edge.reverse, forward };
}
function meet(a: Cell, b: Cell, direction: number) {
  const first = border(a, direction, false),
    second = border(b, direction + 2, true);
  const p = first.edge,
    q = second.edge;
  const dy = a.object.position[1] - b.object.position[1];
  if (p.name && q.name && p.name !== q.name) return false;
  if (
    a.object.scale === b.object.scale &&
    Math.abs(dy) <= GRID_TOLERANCE &&
    first.signature === second.signature
  )
    return true;
  if (p.points.length !== q.points.length) return false;
  const world = (cell: Cell, side: typeof first) =>
    side.edge.points
      .map((point) => ({
        along: (side.forward ? point.along : cell.tile.size - point.along) * cell.object.scale,
        height: point.height * cell.object.scale + cell.object.position[1],
      }))
      .sort((u, v) => u.along - v.along || u.height - v.height);
  const other = world(b, second);
  return world(a, first).every(
    (s, i) =>
      Math.abs(s.along - other[i]!.along) <= GRID_TOLERANCE &&
      Math.abs(s.height - other[i]!.height) <= GRID_TOLERANCE,
  );
}
export function checkGround(
  objects: SceneObject[],
  tiles: Map<string, Tile>,
  names: Map<string, string>,
  warn: (message: string) => void,
  /** How high the scene's own floor or terrain is at a place, which hides what lies lower. */
  floor?: (x: number, z: number) => number,
) {
  let deepest = 0;
  const grids = new Map<number, Cell[]>();
  for (const object of objects) {
    const tile = tiles.get(object.modelId);
    if (!tile || object.hidden) continue;
    const size = tile.size * object.scale;
    const list = grids.get(size) ?? [];
    const q = new Quaternion().setFromEuler(new Euler(...object.rotation));
    const front = new Vector3(0, 0, 1).applyQuaternion(q);
    const turn = Math.round(Math.atan2(front.x, front.z) / (Math.PI / 2));
    const aligned =
      q.angleTo(new Quaternion().setFromEuler(new Euler(0, (turn * Math.PI) / 2, 0))) < 1e-5;
    const [x, y, z] = object.position;
    const low = y + tile.low * object.scale;
    if (floor && low < floor(x, z) - GRID_TOLERANCE) deepest = Math.min(deepest, low);
    list.push({ tile, object, turn: aligned ? turn : NaN, col: 0, row: 0 });
    grids.set(size, list);
  }
  if (deepest < 0)
    warn(
      `The scene's own floor hides the ground below it. Raise all the ground, its water and what stands on it by ${+(-deepest).toFixed(4)} m.`,
    );
  for (const [size, list] of grids) {
    let left = Infinity,
      top = Infinity;
    for (const {
      object: {
        position: [x, , z],
      },
    } of list) {
      left = Math.min(left, x);
      top = Math.min(top, z);
    }
    const cells = new Map<string, Cell>();
    const label = (c: Cell) =>
      `row ${c.row + 1}, column ${c.col + 1} (${names.get(c.object.modelId)})`;
    for (const c of list) {
      const [x, , z] = c.object.position;
      c.col = Math.round((x - left) / size);
      c.row = Math.round((z - top) / size);
      const key = c.col + "," + c.row;
      if (!Number.isFinite(c.turn))
        warn("Turn the tile at " + label(c) + " by whole quarter turns.");
      else if (
        Math.abs(x - left - c.col * size) > GRID_TOLERANCE ||
        Math.abs(z - top - c.row * size) > GRID_TOLERANCE
      )
        warn("Tile off grid at " + label(c) + ".");
      else if (cells.has(key)) warn("Overlapping tiles at " + label(c) + ".");
      else cells.set(key, c);
    }
    for (const a of cells.values()) {
      for (const direction of [1, 2]) {
        const b = cells.get(direction === 1 ? a.col + 1 + "," + a.row : a.col + "," + (a.row + 1));
        if (b && !meet(a, b, direction))
          warn("Tile edges disagree at " + label(a) + " and " + label(b) + ". Check their turns.");
      }
    }
  }
}
