import { createContext, useContext } from "react";

/**
 * Where menus, popovers and dialogs portal to. A native modal dialog makes the
 * rest of the page inert and sits above it, so overlays opened from inside one,
 * such as the capture viewer, must render inside it.
 */
export const OverlayRoot = createContext<HTMLElement | null>(null);

export function useOverlayRoot(): HTMLElement {
  return useContext(OverlayRoot) ?? document.body;
}
