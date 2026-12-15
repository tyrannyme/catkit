import { useEffect } from "react";
import { nextRegion, panelRegions, type PanelRegion } from "./panel-focus.ts";

const region = (name: PanelRegion) =>
  document.querySelector<HTMLElement>(`[data-panel-region="${name}"]`);

/**
 * F6 and Shift F6 move focus between the app bar, inspector, viewport, Assets and
 * chat, as in Adobe apps. The focused panel shows a 2px ring until focus leaves it.
 */
export function usePanelFocus(): void {
  useEffect(() => {
    let marked: HTMLElement | null = null;
    const unmark = () => {
      marked?.removeAttribute("data-panel-focused");
      marked = null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "F6" || event.ctrlKey || event.metaKey || event.altKey) return;
      const available = panelRegions.filter((name) => region(name));
      const active = document.activeElement?.closest<HTMLElement>("[data-panel-region]");
      const current = (active?.dataset.panelRegion as PanelRegion | undefined) ?? null;
      const next = nextRegion(available, current, event.shiftKey);
      const element = next && region(next);
      if (!element) return;
      event.preventDefault();
      unmark();
      // The viewport's keys (G, R, S, F, Home, the numpad, Delete) listen on its
      // canvas's container, so focus lands on the canvas itself.
      const target = next === "viewport" ? element.querySelector<HTMLElement>("canvas") : null;
      (target ?? element).focus({ preventScroll: true });
      element.setAttribute("data-panel-focused", "");
      marked = element;
    };
    // The ring stays while focus visits a dialog or menu over the panel (Ctrl K over
    // Assets, board 14) and moves only when another panel takes focus.
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const panel = target?.closest("[data-panel-region]");
      if (marked && panel && panel !== marked) unmark();
    };
    const onPointer = () => unmark();
    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPointer);
      unmark();
    };
  }, []);
}
