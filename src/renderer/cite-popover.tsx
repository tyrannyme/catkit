import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOverlayRoot } from "./overlay-root.ts";
import { MessageSquareQuote } from "@/icons.tsx";
import { contextMenuPosition } from "./menu-navigation.ts";
import type { ContextMenuPoint } from "./context-menu.tsx";
import "./popover.css";

export type QuotableSelection = { text: string; point: ContextMenuPoint };

const markdownSelector = ".chat-message.assistant .chat-markdown";

function closestMarkdown(node: Node): Element | null {
  return (node instanceof Element ? node : node.parentElement)?.closest(markdownSelector) ?? null;
}

/**
 * The page's selection when it lies in one assistant reply's rendered Markdown,
 * with the point just below where it ended. With `trim`, a selection that runs
 * past the reply only by whitespace, as a triple-click does, is cut back to it.
 * Anything else, such as user bubbles, tool cards or the composer, gives null.
 */
export function quotableSelection(trim = false): QuotableSelection | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const start = closestMarkdown(range.startContainer);
  const message = start?.closest(".chat-message");
  if (!start || !message) return null;
  const end = closestMarkdown(range.endContainer);
  if (!end || end.closest(".chat-message") !== message) {
    if (!trim) return null;
    const trimmed = range.cloneRange();
    trimmed.setEnd(start, start.childNodes.length);
    if (trimmed.toString().trim() !== range.toString().trim()) return null;
    selection.removeAllRanges();
    selection.addRange(trimmed);
  }
  // Selection text keeps the line breaks between paragraphs and list items.
  const text = selection.toString().trim();
  if (!text) return null;
  const caret = document.createRange();
  caret.setStart(selection.focusNode!, selection.focusOffset);
  let box = caret.getBoundingClientRect();
  if (!box.height) box = [...selection.getRangeAt(0).getClientRects()].at(-1) ?? box;
  return { text, point: { x: box.right, y: box.bottom + 6 } };
}

/**
 * Offers to cite the selected words. Pressing it keeps the selection, and it
 * hides once the selection collapses, the page is clicked elsewhere, the chat
 * scrolls or the window resizes; `onDismiss` reports that.
 */
export function SelectionCiteButton({
  point,
  scroller,
  onCite,
  onDismiss,
}: {
  point: ContextMenuPoint;
  scroller: HTMLElement | null;
  onCite(): void;
  onDismiss(): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    const dismiss = () => dismissRef.current();
    const onSelection = () => {
      if (!quotableSelection()) dismiss();
    };
    const onPointer = (event: MouseEvent) => {
      if (!button.current?.contains(event.target as Node)) dismiss();
    };
    document.addEventListener("selectionchange", onSelection);
    document.addEventListener("mousedown", onPointer, true);
    scroller?.addEventListener("scroll", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("mousedown", onPointer, true);
      scroller?.removeEventListener("scroll", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [scroller]);
  return createPortal(
    <button
      ref={button}
      type="button"
      className="popover-panel selection-cite"
      style={{
        left: Math.min(point.x, window.innerWidth - 80),
        top: Math.min(point.y, window.innerHeight - 36),
      }}
      // Pressing a button would otherwise clear the selection being cited.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onCite}
    >
      <MessageSquareQuote size={13} aria-hidden="true" />
      Cite
    </button>,
    document.body,
  );
}

/**
 * The optional comment for a citation or an annotation mark, opened at a point
 * such as where a context menu was. Enter or Save keeps it and Shift+Enter adds a
 * line; Escape, Cancel or a click outside drops it.
 */
export function CitePopover({
  point,
  label,
  placeholder = "Add an optional comment…",
  maxLength = 2000,
  cancelLabel = "Cancel",
  onSave,
  onCancel,
}: {
  point: ContextMenuPoint;
  label: string;
  placeholder?: string;
  maxLength?: number;
  cancelLabel?: string;
  onSave(comment: string): void;
  onCancel(): void;
}) {
  const root = useOverlayRoot();
  const panel = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [comment, setComment] = useState("");
  const [placement, setPlacement] = useState<{ left: number; top: number } | null>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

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
  // Focus once placed: the panel is hidden while it is measured.
  useLayoutEffect(() => {
    if (placement) input.current?.focus();
  }, [placement]);

  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      if (!panel.current?.contains(event.target as Node)) cancelRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelRef.current();
    };
    document.addEventListener("mousedown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, []);

  return createPortal(
    <form
      ref={panel}
      className="popover-panel cite-popover"
      role="dialog"
      aria-label={label}
      style={placement ?? { left: point.x, top: point.y, visibility: "hidden" }}
      onSubmit={(event) => {
        // Portals bubble through React's tree, which may hold another form.
        event.preventDefault();
        event.stopPropagation();
        onSave(comment);
      }}
    >
      <textarea
        ref={input}
        aria-label="Comment"
        placeholder={placeholder}
        rows={3}
        maxLength={maxLength}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onSave(comment);
        }}
      />
      <div className="cite-popover-actions">
        <button type="button" className="secondary-button" onClick={onCancel}>
          {cancelLabel}
        </button>
        <button type="submit" className="primary-button">
          Save
        </button>
      </div>
    </form>,
    root,
  );
}
