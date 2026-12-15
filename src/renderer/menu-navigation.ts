/** Keeps a pointer-placed menu inside the window, flipping it left or up when it would overflow. */
export function contextMenuPosition(
  point: { x: number; y: number },
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 6,
): { left: number; top: number } {
  const left = point.x + menu.width + margin <= viewport.width ? point.x : point.x - menu.width;
  const top = point.y + menu.height + margin <= viewport.height ? point.y : point.y - menu.height;
  return {
    left: Math.max(margin, Math.min(left, viewport.width - menu.width - margin)),
    top: Math.max(margin, Math.min(top, viewport.height - menu.height - margin)),
  };
}

/** The menu item a navigation key moves to, wrapping at the ends; null for other keys. */
export function nextMenuIndex(current: number, count: number, key: string): number | null {
  if (count < 1) return null;
  switch (key) {
    case "ArrowDown":
      return current < 0 ? 0 : (current + 1) % count;
    case "ArrowUp":
      return current < 0 ? count - 1 : (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
