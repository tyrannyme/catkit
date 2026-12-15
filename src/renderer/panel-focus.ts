/** The studio's panels in F6 order, as Adobe apps cycle them. */
export const panelRegions = ["app-bar", "inspector", "viewport", "assets", "chat"] as const;
export type PanelRegion = (typeof panelRegions)[number];

/**
 * The panel F6 (or Shift F6) moves to from `current`, skipping panels that are not on
 * screen, such as a folded inspector. From outside every panel it starts at the first
 * (or last).
 */
export function nextRegion(
  available: readonly PanelRegion[],
  current: PanelRegion | null,
  backwards = false,
): PanelRegion | null {
  const order = panelRegions.filter((region) => available.includes(region));
  if (!order.length) return null;
  const index = current ? order.indexOf(current) : -1;
  if (index < 0) return backwards ? order.at(-1)! : order[0]!;
  const step = backwards ? -1 : 1;
  return order[(index + step + order.length) % order.length]!;
}
