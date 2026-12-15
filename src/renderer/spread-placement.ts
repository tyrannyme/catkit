/** A model's ground footprint: its bounds' X and Z size, and the bounds' centre relative to its origin. */
export type Footprint = { width: number; depth: number; centerX: number; centerZ: number };

const minimumSize = 0.1;

/**
 * Origins on the ground (x, z) that lay several models out side by side instead of
 * stacking them: a compact grid of rows centred on `center`, each model spaced by its
 * own footprint plus `gap`. Rows run along X in the given order; the first row is the
 * one furthest back (-Z), so the layout reads like the selection in the tray.
 */
export function spreadPositions(
  footprints: readonly Footprint[],
  center: readonly [number, number],
  gap = 0.3,
): [number, number][] {
  if (!footprints.length) return [];
  const columns = Math.ceil(Math.sqrt(footprints.length));
  const rows: Footprint[][] = [];
  for (let index = 0; index < footprints.length; index += columns)
    rows.push(footprints.slice(index, index + columns));
  const size = (value: number) => Math.max(value, minimumSize);
  const rowDepths = rows.map((row) => Math.max(...row.map((item) => size(item.depth))));
  const totalDepth = rowDepths.reduce((sum, depth) => sum + depth, 0) + gap * (rows.length - 1);
  const positions: [number, number][] = [];
  let z = center[1] - totalDepth / 2;
  rows.forEach((row, rowIndex) => {
    const rowWidth = row.reduce((sum, item) => sum + size(item.width), 0) + gap * (row.length - 1);
    let x = center[0] - rowWidth / 2;
    const slotZ = z + rowDepths[rowIndex] / 2;
    for (const item of row) {
      const width = size(item.width);
      positions.push([x + width / 2 - item.centerX, slotZ - item.centerZ]);
      x += width + gap;
    }
    z += rowDepths[rowIndex] + gap;
  });
  return positions;
}
