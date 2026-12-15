import { useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AtSign,
  Camera,
  Check,
  ChevronRight,
  ClipboardCopy,
  Download,
  Expand,
  FolderOpen,
  Image,
  ImageOff,
  ImagePlus,
  Link,
  MessageSquareQuote,
  Pencil,
  Trash2,
  X,
} from "@/icons.tsx";
import type { Pack } from "@shared/pack.ts";
import { CaptureLightbox, useCaptureAsset } from "./capture-preview.tsx";
import { captureLabel, captureMenu, type CaptureAction } from "./capture-menu.ts";
import { captureLink, type CaptureRef } from "./citations.ts";
import { CitePopover } from "./cite-popover.tsx";
import {
  ContextMenu,
  elementMenuPoint,
  isContextMenuKey,
  type ContextMenuPoint,
} from "./context-menu.tsx";
import { DropMenuItem, DropMenuSeparator } from "./drop-menu.tsx";
import { Modal } from "./modal.tsx";
import { useOverlayRoot } from "./overlay-root.ts";
import {
  actionTargets,
  clickSelection,
  emptySelection,
  selectAll,
  visibleSelection,
  type TraySelection,
} from "./tray-selection.ts";
import "./model-tray.css";

type MenuRequest = {
  targets: string[];
  point: ContextMenuPoint;
  returnFocus: HTMLElement | null;
  /** Opened from the capture viewer, for the capture it shows. */
  viewer?: boolean;
};
type DialogKind = "rename" | "remove";

const actionIcons: Record<CaptureAction, ReactNode> = {
  view: <Expand size={15} />,
  "copy-image": <ClipboardCopy size={15} />,
  "copy-path": <Link size={15} />,
  "save-as": <Download size={15} />,
  show: <FolderOpen size={15} />,
  mention: <AtSign size={15} />,
  cite: <MessageSquareQuote size={15} />,
  reference: <ImagePlus size={15} />,
  cover: <Image size={15} />,
  rename: <Pencil size={15} />,
  remove: <Trash2 size={15} />,
};

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * The Captures tab of the bottom tray, newest first. A click views a capture;
 * captures support the model tray's multi-selection (Ctrl/Cmd+click, Shift+click,
 * Ctrl/Cmd+A, Escape) and a context menu for the image file, chat and the library.
 */
export function CaptureShelf({
  pack,
  sceneId,
  tabs,
  actions,
  onCapture,
  onChanged,
  onMention,
  onCite,
  onNotice,
  onError,
}: {
  pack: Pack;
  sceneId: string;
  /** The tray's Models/Captures tabs, at the start of the toolbar row. */
  tabs: ReactNode;
  /** The scene filter and collapse, at the end of the toolbar row. */
  actions: ReactNode;
  onCapture(): void;
  onChanged(): Promise<void>;
  /** Insert the captures' links into the chat composer. */
  onMention(links: string[]): void;
  /** Attach the captures to the chat composer as a citation with an optional comment. */
  onCite(captures: CaptureRef[], comment: string): void;
  /** A short confirmation, such as "Image copied". */
  onNotice(message: string): void;
  onError(message: string): void;
}) {
  const paths = useMemo(
    () =>
      pack.captures
        .filter(
          (path) =>
            sceneId === "all" ||
            (sceneId === "unassigned"
              ? !pack.captureScenes?.[path]
              : pack.captureScenes?.[path] === sceneId),
        )
        .reverse(),
    [pack.captures, pack.captureScenes, sceneId],
  );
  const [selection, setSelection] = useState<TraySelection>(emptySelection);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  // The comment popover opens where the menu was, for the captures the menu acted on.
  const [citing, setCiting] = useState<MenuRequest | null>(null);
  const [dialog, setDialog] = useState<{ kind: DialogKind; targets: string[] } | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const picked = visibleSelection(selection, paths);
  const multi = picked.length > 1;
  const refs = (targets: string[]): CaptureRef[] =>
    targets
      .filter((path) => pack.captures.includes(path))
      .map((path) => ({ path, label: captureLabel(pack, path) }));

  function focusThumb(path: string): void {
    content.current
      ?.querySelector<HTMLElement>(`[data-capture-path="${CSS.escape(path)}"]`)
      ?.focus();
  }

  function openMenu(path: string, point: ContextMenuPoint, returnFocus: HTMLElement | null): void {
    // Like a file manager: right-clicking outside the selection selects just that capture.
    if (!picked.includes(path)) setSelection({ ids: [path], anchor: path });
    setMenu({ targets: actionTargets(selection, path, paths), point, returnFocus });
  }

  async function run(work: () => Promise<unknown>, notice?: string): Promise<void> {
    try {
      await work();
      if (notice) onNotice(notice);
    } catch (cause) {
      onError(errorText(cause));
    }
  }

  function act(action: CaptureAction, request: MenuRequest): void {
    const items = refs(request.targets);
    const [first] = items;
    if (!first) return;
    const many = items.length > 1;
    switch (action) {
      case "view":
        setViewing(first.path);
        break;
      case "copy-image":
        void run(() => window.catkit.copyCaptureImage(pack.id, first.path), "Image copied");
        break;
      case "copy-path":
        void run(
          () =>
            window.catkit.copyCapturePaths(
              pack.id,
              items.map((item) => item.path),
            ),
          many ? `${items.length} paths copied` : "Path copied",
        );
        break;
      case "save-as":
        void run(async () => {
          const saved = await window.catkit.saveCaptureAs(pack.id, first.path, first.label);
          if (saved) onNotice(`Saved to ${saved}`);
        });
        break;
      case "show":
        void run(() => window.catkit.showCapture(pack.id, first.path));
        break;
      case "mention":
        onMention(items.map(captureLink));
        break;
      case "cite":
        setCiting(request);
        break;
      case "reference":
        void run(
          async () => {
            try {
              for (const item of items) {
                const data = await window.catkit.readAsset(pack.id, item.path);
                const mime = data.slice(5, data.indexOf(";"));
                const base64 = data.slice(data.indexOf(",") + 1);
                await window.catkit.addReference(pack.id, item.label, base64, mime);
              }
            } finally {
              await onChanged();
            }
          },
          many ? `${items.length} pack references added` : "Pack reference added",
        );
        break;
      case "cover":
        void run(async () => {
          await window.catkit.setPackCover(pack.id, first.path);
          await onChanged();
        }, "Pack cover set");
        break;
      case "rename":
      case "remove":
        setDialog({ kind: action, targets: request.targets });
        break;
    }
  }

  const menuItems = menu ? refs(menu.targets) : [];
  const citedItems = citing ? refs(citing.targets) : [];
  const dialogItems = dialog ? refs(dialog.targets) : [];

  // Overlays open over the viewer render inside it: its native modal makes the rest
  // of the page inert.
  const viewer = !!viewing && paths.includes(viewing);
  const overlays = (
    <>
      {menu && menuItems.length > 0 && (
        <ContextMenu
          key={`${menu.targets.join()}:${menu.point.x}:${menu.point.y}`}
          point={menu.point}
          label={
            menuItems.length === 1
              ? `${menuItems[0].label} actions`
              : `Actions for ${menuItems.length} captures`
          }
          returnFocus={menu.returnFocus}
          onClose={() => setMenu(null)}
        >
          {(close) =>
            captureMenu(menuItems.length, menu.viewer).map((entry, index) =>
              entry ? (
                <DropMenuItem
                  key={entry.action}
                  icon={actionIcons[entry.action]}
                  danger={entry.action === "remove"}
                  title={
                    entry.action === "cite"
                      ? "Attach to your next message with an optional comment."
                      : entry.action === "reference"
                        ? "Adds a copy to the Pack tab's references."
                        : entry.action === "cover"
                          ? "Shows this capture for the pack in the pack switcher."
                          : undefined
                  }
                  onSelect={() => {
                    close();
                    act(entry.action, menu);
                  }}
                >
                  {entry.label}
                </DropMenuItem>
              ) : (
                <DropMenuSeparator key={`separator-${index}`} />
              ),
            )
          }
        </ContextMenu>
      )}
      {citing && citedItems.length > 0 && (
        <CitePopover
          point={citing.point}
          label={
            citedItems.length === 1
              ? `Cite ${citedItems[0].label}`
              : `Cite ${citedItems.length} captures`
          }
          onSave={(comment) => {
            setCiting(null);
            onCite(citedItems, comment);
          }}
          onCancel={() => {
            setCiting(null);
            if (citing.returnFocus?.isConnected) citing.returnFocus.focus();
          }}
        />
      )}
      {dialog && dialogItems.length > 0 && (
        <CaptureActionDialog
          packId={pack.id}
          items={dialogItems}
          kind={dialog.kind}
          onClose={() => setDialog(null)}
          onDone={async () => {
            if (dialog.kind === "remove") setSelection(emptySelection);
            await onChanged();
          }}
        />
      )}
    </>
  );

  return (
    <>
      <div className="tray-toolbar">
        {tabs}
        {multi && (
          <div className="model-tray-filters">
            <div className="model-tray-selection" role="status">
              <span>{picked.length} selected</span>
              <button
                type="button"
                className="plain-icon"
                aria-label="Clear selection"
                title="Clear selection (Escape)"
                onClick={() => setSelection(emptySelection)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
        <div className="tray-toolbar-end">{actions}</div>
      </div>
      <div
        ref={content}
        className="tray-content capture-grid"
        tabIndex={-1}
        aria-label="Captures"
        onClick={(event) => {
          if (!(event.target as Element).closest(".capture-thumbnail"))
            setSelection(emptySelection);
        }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
            event.preventDefault();
            setSelection(selectAll(paths));
          } else if (event.key === "Escape" && selection.ids.length) {
            event.stopPropagation();
            setSelection(emptySelection);
          }
        }}
      >
        {paths.length ? (
          paths.map((path) => (
            <CaptureThumb
              key={path}
              packId={pack.id}
              path={path}
              label={captureLabel(pack, path)}
              picked={multi && picked.includes(path)}
              onClick={(modifiers) => {
                setSelection((current) => clickSelection(current, path, paths, modifiers));
                // A plain click still opens the viewer, as before multi-selection.
                if (!modifiers.toggle && !modifiers.range) setViewing(path);
              }}
              onMenu={(point, returnFocus) => openMenu(path, point, returnFocus)}
            />
          ))
        ) : (
          <button className="capture-empty" type="button" onClick={onCapture}>
            <Camera size={16} aria-hidden="true" /> Capture current view
          </button>
        )}
      </div>
      {viewer && (
        <CaptureLightbox
          packId={pack.id}
          items={paths.map((path) => ({ path, label: captureLabel(pack, path) }))}
          initialIndex={paths.indexOf(viewing)}
          onRename={async (path, name) => {
            await window.catkit.renameCapture(pack.id, path, name);
            await onChanged();
          }}
          onRemove={async (path) => {
            await window.catkit.removeCapture(pack.id, path);
            setViewing(null);
            await onChanged();
          }}
          onMenu={(path, point, returnFocus) =>
            setMenu({ targets: [path], point, returnFocus, viewer: true })
          }
          onClose={() => {
            setViewing(null);
            requestAnimationFrame(() => focusThumb(viewing));
          }}
        >
          {overlays}
        </CaptureLightbox>
      )}
      {!viewer && overlays}
    </>
  );
}

function CaptureThumb({
  packId,
  path,
  label,
  picked,
  onClick,
  onMenu,
}: {
  packId: string;
  path: string;
  label: string;
  picked: boolean;
  onClick(modifiers: { toggle: boolean; range: boolean }): void;
  onMenu(point: ContextMenuPoint, returnFocus: HTMLElement): void;
}) {
  const { url, error, onError } = useCaptureAsset(packId, path);
  const [dimensions, setDimensions] = useState<string | null>(null);
  return (
    <button
      type="button"
      className={`capture-thumbnail ${picked ? "picked" : ""}`}
      data-capture-path={path}
      aria-label={`View ${label}`}
      aria-pressed={picked || undefined}
      aria-keyshortcuts="Shift+F10"
      onClick={(event) =>
        onClick({ toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })
      }
      onContextMenu={(event) => {
        event.preventDefault();
        // Keyboard-opened context menus report no pointer position.
        const fromKeyboard = event.clientX === 0 && event.clientY === 0;
        onMenu(
          fromKeyboard
            ? elementMenuPoint(event.currentTarget)
            : { x: event.clientX, y: event.clientY },
          event.currentTarget,
        );
      }}
      onKeyDown={(event) => {
        if (!isContextMenuKey(event)) return;
        event.preventDefault();
        onMenu(elementMenuPoint(event.currentTarget), event.currentTarget);
      }}
    >
      <span className="capture-thumbnail-art">
        {error ? (
          <ImageOff size={20} aria-hidden="true" />
        ) : (
          <img
            src={url}
            alt=""
            loading="lazy"
            decoding="async"
            onError={onError}
            onLoad={(event) =>
              setDimensions(
                `${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`,
              )
            }
          />
        )}
        {picked && (
          <span className="model-card-picked" aria-hidden="true">
            <Check size={12} strokeWidth={3} />
          </span>
        )}
      </span>
      <span className="capture-thumbnail-meta">
        <strong title={label}>{label}</strong>
        <span>{error ? "Unavailable" : (dimensions ?? "Loading…")}</span>
      </span>
    </button>
  );
}

/** Rename and remove dialogs for the Captures menu; one confirmation covers a selection. */
function CaptureActionDialog({
  packId,
  items,
  kind,
  onClose,
  onDone,
}: {
  packId: string;
  items: CaptureRef[];
  kind: DialogKind;
  onClose(): void;
  onDone(): Promise<void>;
}) {
  const root = useOverlayRoot();
  const [first] = items;
  const many = items.length > 1;
  const [draft, setDraft] = useState(first.label);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    if (busy || (kind === "rename" && !draft.trim())) return;
    setBusy(true);
    setError(null);
    try {
      // The store edits one capture per call; reload the pack once at the end.
      if (kind === "rename") await window.catkit.renameCapture(packId, first.path, draft.trim());
      else for (const item of items) await window.catkit.removeCapture(packId, item.path);
      await onDone();
      onClose();
    } catch (cause) {
      setError(errorText(cause));
      await onDone();
      setBusy(false);
    }
  }

  const copy =
    kind === "rename"
      ? { title: "Rename capture", icon: <Pencil size={21} />, action: "Save name" }
      : {
          title: many ? `Remove ${items.length} captures?` : `Remove ${first.label}?`,
          icon: <Trash2 size={21} />,
          action: many ? `Remove ${items.length} captures` : "Remove capture",
        };

  // On the body like the studio's other dialogs, outside the tray panel's layout,
  // or inside the capture viewer when it opened from there.
  return createPortal(
    <Modal label={copy.title} onClose={onClose}>
      <form
        className="model-action-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="modal-icon">{copy.icon}</div>
        <h2>{copy.title}</h2>
        {kind === "remove" ? (
          <>
            {many && (
              <ul className="model-action-list">
                {items.map((item) => (
                  <li key={item.path}>{item.label}</li>
                ))}
              </ul>
            )}
            <p>
              {many ? "They leave" : "It leaves"} the Captures tray. The image{" "}
              {many ? "files stay" : "file stays"} on disk, so chat links still open.
            </p>
          </>
        ) : (
          <>
            <label htmlFor="capture-action-input">Capture name</label>
            <input
              id="capture-action-input"
              autoFocus
              maxLength={120}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
            />
          </>
        )}
        {error && <p className="modal-error">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            className={`primary-button ${kind === "remove" ? "model-action-danger" : ""}`}
            autoFocus={kind === "remove"}
            disabled={busy || (kind === "rename" && !draft.trim())}
          >
            {copy.action} {kind !== "remove" && <ChevronRight size={16} />}
          </button>
        </div>
      </form>
    </Modal>,
    root,
  );
}
