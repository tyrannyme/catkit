/** The tray's multi-selection. `anchor` is where the next Shift+click range starts. */
export type TraySelection = { ids: string[]; anchor: string | null };

export const emptySelection: TraySelection = { ids: [], anchor: null };

/**
 * The selection after clicking a card. `order` is the tray's visible order. A plain
 * click selects only that card, Ctrl/Cmd toggles it, and Shift selects the range
 * from the anchor (added to the selection when Ctrl/Cmd is held too).
 */
export function clickSelection(
  selection: TraySelection,
  id: string,
  order: readonly string[],
  modifiers: { toggle: boolean; range: boolean },
): TraySelection {
  if (modifiers.range && selection.anchor && order.includes(selection.anchor)) {
    const from = order.indexOf(selection.anchor);
    const to = order.indexOf(id);
    if (to >= 0) {
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
      const ids = modifiers.toggle ? [...new Set([...selection.ids, ...range])] : range;
      return { ids: inOrder(ids, order), anchor: selection.anchor };
    }
  }
  if (modifiers.toggle || modifiers.range) {
    const ids = selection.ids.includes(id)
      ? selection.ids.filter((item) => item !== id)
      : [...selection.ids, id];
    return { ids: inOrder(ids, order), anchor: id };
  }
  return { ids: [id], anchor: id };
}

export function selectAll(order: readonly string[]): TraySelection {
  return { ids: [...order], anchor: order[0] ?? null };
}

/** The selected ids that are still visible, in tray order. */
export function visibleSelection(selection: TraySelection, order: readonly string[]): string[] {
  return inOrder(selection.ids, order);
}

/**
 * The models a context menu or drag acts on: the whole selection when the card is
 * part of a multi-selection, otherwise just that card.
 */
export function actionTargets(
  selection: TraySelection,
  id: string,
  order: readonly string[],
): string[] {
  const visible = visibleSelection(selection, order);
  return visible.length > 1 && visible.includes(id) ? visible : [id];
}

function inOrder(ids: readonly string[], order: readonly string[]): string[] {
  const wanted = new Set(ids);
  return order.filter((item) => wanted.has(item));
}
