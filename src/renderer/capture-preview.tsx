import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  ImageOff,
  MoreHorizontal,
  Pencil,
  Trash2,
  X,
} from "@/icons.tsx";
import { elementMenuPoint, isContextMenuKey, type ContextMenuPoint } from "./context-menu.tsx";
import { OverlayRoot } from "./overlay-root.ts";
import { assetUrl } from "./asset-url.ts";
import "./capture-preview.css";

/** `note` is shown in full under the viewer's header, e.g. a reference's notes. */
export type CaptureItem = { path: string; label: string; note?: string };

export function useCaptureAsset(
  packId: string,
  path: string,
): {
  url: string;
  error: boolean;
  /** For the image's `onError`: the file couldn't be read. */
  onError(): void;
} {
  // An image pasted in the composer isn't saved to the pack yet, so it is its data URL.
  const url = path.startsWith("data:") ? path : assetUrl(packId, path);
  const [failed, setFailed] = useState<string | null>(null);
  return { url, error: failed === url, onError: () => setFailed(url) };
}

/** Standalone image attachment for tool activity outside message prose. */
export function CapturePreview({
  packId,
  path,
  label,
  children,
}: {
  packId: string;
  path: string;
  label: string;
  children: ReactNode;
}) {
  const { url, error, onError } = useCaptureAsset(packId, path);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="chat-attachment-preview tool-attachment-preview"
        aria-label={`View ${label}`}
        onClick={() => setOpen(true)}
      >
        {error ? (
          <span className="chat-attachment-status" role="status">
            Image unavailable
          </span>
        ) : (
          <img src={url} alt="" loading="lazy" decoding="async" onError={onError} />
        )}
        <span className="tool-attachment-label">{children}</span>
      </button>
      {open && (
        <CaptureLightbox
          packId={packId}
          items={[{ path, label }]}
          initialIndex={0}
          onClose={() => {
            setOpen(false);
            requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      )}
    </>
  );
}

/**
 * A native modal keeps focus inside the viewer and returns it to its trigger on close.
 * `onMenu` opens the shown image's context menu; `children` are overlays such as
 * that menu, rendered inside the modal so they sit above it and stay usable.
 */
export function CaptureLightbox({
  packId,
  items,
  initialIndex,
  onClose,
  onRename,
  onRemove,
  onMenu,
  noun = "capture",
  children,
}: {
  packId: string;
  items: CaptureItem[];
  initialIndex: number;
  onClose(): void;
  onRename?(path: string, name: string): Promise<void>;
  onRemove?(path: string): Promise<void>;
  onMenu?(path: string, point: ContextMenuPoint, returnFocus: HTMLElement | null): void;
  /** What the items are, for the remove button and its confirmation. */
  noun?: string;
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const [root, setRoot] = useState<HTMLDialogElement | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [index, setIndex] = useState(initialIndex);
  const [dimensions, setDimensions] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const item = items[index];
  const { url, error, onError } = useCaptureAsset(packId, item.path);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    closeButton.current?.focus();
    return () => element?.close();
  }, []);

  useEffect(() => setDimensions(null), [item.path]);
  useEffect(() => {
    setRenaming(false);
    setConfirmRemove(false);
    setActionError(null);
  }, [item.path]);

  async function rename(): Promise<void> {
    if (!onRename || !draft.trim() || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await onRename(item.path, draft.trim());
      setRenaming(false);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    if (!onRemove || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await onRemove(item.path);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  }

  function move(delta: number): void {
    setIndex((current) => (current + delta + items.length) % items.length);
  }

  return createPortal(
    <dialog
      ref={(element) => {
        dialog.current = element;
        setRoot(element);
      }}
      className="capture-lightbox"
      aria-label={`Image viewer: ${item.label}`}
      onCancel={(event) => {
        event.preventDefault();
        // Escape closes an open menu or dialog first; they handle it themselves.
        if (event.currentTarget.querySelector(".context-menu, .cite-popover, .modal-backdrop"))
          return;
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        const target = event.target as Element;
        if (target.closest(".context-menu, .cite-popover, .modal-backdrop")) return;
        if (onMenu && isContextMenuKey(event)) {
          event.preventDefault();
          const stage = event.currentTarget.querySelector(".capture-lightbox-stage img");
          onMenu(
            item.path,
            elementMenuPoint(stage ?? event.currentTarget),
            document.activeElement instanceof HTMLElement ? document.activeElement : null,
          );
          return;
        }
        if (items.length < 2) return;
        if (event.target instanceof HTMLInputElement) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div className="capture-lightbox-header">
        <div className="capture-lightbox-heading">
          <strong>{item.label}</strong>
          {items.length > 1 && (
            <span>
              {index + 1} of {items.length}
            </span>
          )}
        </div>
        <div className="capture-lightbox-actions">
          {onMenu && (
            <button
              type="button"
              className="capture-lightbox-close"
              aria-label="More actions"
              title="More actions"
              aria-haspopup="menu"
              onClick={(event) =>
                onMenu(item.path, elementMenuPoint(event.currentTarget), event.currentTarget)
              }
            >
              <MoreHorizontal size={18} aria-hidden="true" />
            </button>
          )}
          {onRename && (
            <button
              type="button"
              className="capture-lightbox-close"
              aria-label="Rename capture"
              title="Rename capture"
              onClick={() => {
                setDraft(item.label);
                setRenaming(true);
                setConfirmRemove(false);
              }}
            >
              <Pencil size={17} aria-hidden="true" />
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              className="capture-lightbox-close"
              aria-label={`Remove ${noun}`}
              title={`Remove ${noun}`}
              onClick={() => {
                setConfirmRemove(true);
                setRenaming(false);
              }}
            >
              <Trash2 size={17} aria-hidden="true" />
            </button>
          )}
          <button
            ref={closeButton}
            type="button"
            className="capture-lightbox-close"
            onClick={onClose}
            aria-label="Close image viewer"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
      </div>
      {item.note && <p className="capture-lightbox-note">{item.note}</p>}
      {(renaming || confirmRemove || actionError) && (
        <div className="capture-lightbox-manage">
          {renaming && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void rename();
              }}
            >
              <label htmlFor="capture-rename">Capture name</label>
              <input
                id="capture-rename"
                autoFocus
                maxLength={120}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
              <button type="button" onClick={() => setRenaming(false)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" disabled={busy || !draft.trim()}>
                Save
              </button>
            </form>
          )}
          {confirmRemove && (
            <div className="capture-lightbox-confirm">
              <span>Remove this {noun} from the library? Its image stays available in chat.</span>
              <button type="button" onClick={() => setConfirmRemove(false)} disabled={busy}>
                Cancel
              </button>
              <button type="button" onClick={() => void remove()} disabled={busy}>
                Remove
              </button>
            </div>
          )}
          {actionError && <p role="alert">{actionError}</p>}
        </div>
      )}
      <div className="capture-lightbox-stage">
        {!error ? (
          <img
            key={item.path}
            src={url}
            alt={item.label}
            decoding="async"
            onError={onError}
            onContextMenu={
              onMenu
                ? (event) => {
                    event.preventDefault();
                    onMenu(item.path, { x: event.clientX, y: event.clientY }, closeButton.current);
                  }
                : undefined
            }
            onLoad={(event) =>
              setDimensions(
                `${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`,
              )
            }
          />
        ) : (
          <div className="capture-lightbox-status" role="status">
            <ImageOff size={24} aria-hidden="true" /> Image unavailable
          </div>
        )}
        {items.length > 1 && (
          <>
            <button
              type="button"
              className="capture-lightbox-nav previous"
              onClick={() => move(-1)}
              aria-label="Previous image"
            >
              <ChevronLeft size={24} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="capture-lightbox-nav next"
              onClick={() => move(1)}
              aria-label="Next image"
            >
              <ChevronRight size={24} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      <div className="capture-lightbox-footer">
        <span>{item.path.startsWith("data:") ? "Not sent yet" : item.path}</span>
        {dimensions && <span>{dimensions}</span>}
      </div>
      <OverlayRoot.Provider value={root}>{children}</OverlayRoot.Provider>
    </dialog>,
    document.body,
  );
}
