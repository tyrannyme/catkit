/**
 * CatKit's keyboard shortcuts, as menus, command search and Settings show them.
 * Viewport keys work while the viewport has focus; the rest work anywhere except
 * while typing in a text field or while a dialog is open.
 */
export const shortcuts = {
  search: "Ctrl K",
  nextPanel: "F6",
  previousPanel: "Shift F6",
  newPack: "Ctrl N",
  allPacks: "Ctrl O",
  settings: "Ctrl ,",
  undo: "Ctrl Z",
  redo: "Ctrl Shift Z",
  inspector: "[",
  move: "G",
  rotate: "R",
  scale: "S",
  frameSelection: "F",
  frameAll: "Home",
  front: "Num 1",
  right: "Num 3",
  top: "Num 7",
  projection: "Num 5",
  deleteObject: "Delete",
  addToSelection: "Ctrl Click",
  selectRange: "Shift Click",
  clearSelection: "Esc",
  group: "Ctrl G",
  ungroup: "Ctrl Shift G",
} as const;

export type ShortcutId = keyof typeof shortcuts;

export const shortcutGroups: Array<{ title: string; items: Array<[ShortcutId, string]> }> = [
  {
    title: "Packs and app",
    items: [
      ["search", "Search commands"],
      ["nextPanel", "Next panel"],
      ["previousPanel", "Previous panel"],
      ["newPack", "New pack"],
      ["allPacks", "All packs"],
      ["settings", "Settings"],
      ["inspector", "Show or hide the inspector"],
    ],
  },
  {
    title: "Scene",
    items: [
      ["undo", "Undo a scene edit"],
      ["redo", "Redo a scene edit"],
      ["move", "Move the selection"],
      ["rotate", "Rotate the selection"],
      ["scale", "Scale the selection"],
      ["deleteObject", "Remove the selected objects"],
      ["addToSelection", "Add an object to the selection, or take it away"],
      ["selectRange", "Select a run of objects in the Objects list"],
      ["clearSelection", "Clear the selection"],
      ["group", "Group the selected objects"],
      ["ungroup", "Ungroup the selected objects"],
    ],
  },
  {
    title: "Camera",
    items: [
      ["frameSelection", "Frame the selection"],
      ["frameAll", "Frame everything"],
      ["front", "Front view"],
      ["right", "Right view"],
      ["top", "Top view"],
      ["projection", "Perspective or orthographic"],
    ],
  },
];

/** Input types that take typed text, where the studio's keys must not fire. */
const textInputTypes = new Set(["text", "search", "number", "url", "email", "password", "tel"]);

/**
 * True when a key press belongs to a text field rather than the studio. Sliders,
 * checkboxes, radios and colour inputs keep focus after a click, so they don't count:
 * Ctrl Z still undoes after a slider drag.
 */
export function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    (target instanceof HTMLInputElement && textInputTypes.has(target.type)) ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

/**
 * True while a modal dialog, an alert or a native modal (the capture viewer) is open.
 * The studio's shortcuts wait, so Ctrl Z in a dialog doesn't undo the scene behind it.
 */
export function dialogOpen(root: ParentNode = document): boolean {
  return !!root.querySelector('[aria-modal="true"], [role="alertdialog"], dialog[open]');
}
