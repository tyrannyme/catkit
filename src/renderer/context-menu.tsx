import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { contextMenuPosition, nextMenuIndex } from "./menu-navigation.ts";
import { useOverlayRoot } from "./overlay-root.ts";
import "./popover.css";
import "./drop-menu.css";

export type ContextMenuPoint = { x: number; y: number };

/** The point a keyboard-opened menu (ContextMenu key, Shift+F10) appears at: inside the element's top-left. */
export function elementMenuPoint(element: Element): ContextMenuPoint {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + 12, y: rect.top + 12 };
}

/** True for the keys that open a context menu from the keyboard. */
export function isContextMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

/**
 * A menu opened at a pointer position, styled like DropMenu's list. It focuses its
 * first item, moves with the arrow keys, Home and End, and closes on Escape, outside
 * clicks, scrolling, resizing or window blur. Closing returns focus to `returnFocus`.
 */
export function ContextMenu({
  point,
  label,
  returnFocus,
  onClose,
  children,
}: {
  point: ContextMenuPoint;
  label: string;
  returnFocus?: HTMLElement | null;
  onClose(): void;
  children(close: () => void): ReactNode;
}) {
  const root = useOverlayRoot();
  const panel = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<{ left: number; top: number } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const close = useRef(() => {
    closeRef.current();
    if (returnFocus?.isConnected) returnFocus.focus();
  }).current;

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    setPlacement(
      contextMenuPosition(
        point,
        { width: element.offsetWidth, height: element.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [point]);
  // Focus once placed: the panel is hidden while it is measured, and hidden items can't take focus.
  useLayoutEffect(() => {
    if (placement)
      panel.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [placement]);

  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      if (!panel.current?.contains(event.target as Node)) closeRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Tab") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const onScroll = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) closeRef.current();
    };
    const onAway = () => closeRef.current();
    document.addEventListener("mousedown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onAway);
    window.addEventListener("blur", onAway);
    return () => {
      document.removeEventListener("mousedown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onAway);
      window.removeEventListener("blur", onAway);
    };
  }, [close]);

  return createPortal(
    <div
      ref={panel}
      className="popover-panel drop-menu-list context-menu"
      role="menu"
      aria-label={label}
      style={placement ?? { left: point.x, top: point.y, visibility: "hidden" }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const items = [
          ...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'),
        ];
        const next = nextMenuIndex(
          items.indexOf(document.activeElement as HTMLElement),
          items.length,
          event.key,
        );
        if (next === null) return;
        event.preventDefault();
        items[next]?.focus();
      }}
    >
      {children(close)}
    </div>,
    root,
  );
}
