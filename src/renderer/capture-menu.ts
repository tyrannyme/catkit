import type { Pack } from "@shared/pack.ts";

/** A capture's name in the tray: its own name, else its scene and number. */
export function captureLabel(pack: Pack, path: string): string {
  const number = pack.captures.indexOf(path) + 1;
  const scene = pack.scenes.find((item) => item.id === pack.captureScenes?.[path]);
  return (
    pack.captureNames?.[path] ?? (scene ? `${scene.name} · Capture ${number}` : `Capture ${number}`)
  );
}

export type CaptureAction =
  | "view"
  | "copy-image"
  | "copy-path"
  | "save-as"
  | "show"
  | "mention"
  | "cite"
  | "reference"
  | "cover"
  | "rename"
  | "remove";

/** One menu entry, or null for a separator. */
export type CaptureMenuEntry = { action: CaptureAction; label: string } | null;

/**
 * The Captures tray's context menu for `count` captures. A multi-selection keeps
 * the actions that apply to all of them, with counts in their labels, and drops
 * those that work on one image: viewing, the clipboard image, Save as, Show in
 * folder, the pack cover and Rename. `viewing` leaves out View for the menu inside the viewer.
 */
export function captureMenu(count: number, viewing = false): CaptureMenuEntry[] {
  if (count <= 1)
    return [
      // Opened from the viewer, the capture is already in view.
      ...(viewing ? [] : [{ action: "view" as const, label: "View" }]),
      { action: "copy-image", label: "Copy image" },
      { action: "copy-path", label: "Copy path" },
      { action: "save-as", label: "Save as…" },
      { action: "show", label: "Show in folder" },
      null,
      { action: "mention", label: "Mention in chat" },
      { action: "cite", label: "Cite in chat…" },
      { action: "reference", label: "Use as pack reference" },
      { action: "cover", label: "Use as pack cover" },
      null,
      { action: "rename", label: "Rename…" },
      null,
      { action: "remove", label: "Remove…" },
    ];
  return [
    { action: "copy-path", label: `Copy ${count} paths` },
    null,
    { action: "mention", label: `Mention ${count} in chat` },
    { action: "cite", label: `Cite ${count} in chat…` },
    { action: "reference", label: `Use ${count} as pack references` },
    null,
    { action: "remove", label: `Remove ${count} captures…` },
  ];
}
