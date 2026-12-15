import {
  memo,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  AtSign,
  Box,
  Check,
  ChevronRight,
  CircleDashed,
  Clock3,
  Folder,
  FolderOpen,
  FolderInput,
  ImagePlus,
  Layers,
  MessageSquareQuote,
  Pencil,
  Plus,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from "@/icons.tsx";
import type { Pack, PackModel } from "@shared/pack.ts";
import { selectedRevision } from "@shared/pack.ts";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { familyGrid, familyRows, type FamilyGrid, type FamilyRow } from "./model-families.ts";
import { DropMenuItem, DropMenuSeparator } from "./drop-menu.tsx";
import {
  ContextMenu,
  elementMenuPoint,
  isContextMenuKey,
  type ContextMenuPoint,
} from "./context-menu.tsx";
import { CitePopover } from "./cite-popover.tsx";
import { Modal } from "./modal.tsx";
import {
  actionTargets,
  clickSelection,
  emptySelection,
  selectAll,
  visibleSelection,
  type TraySelection,
} from "./tray-selection.ts";
import {
  folderTree,
  groupLabel,
  inFolder,
  matchesStatus,
  needsChanges,
  type FolderFilter,
  type FolderNode,
  type StatusFilter,
} from "./asset-filters.ts";
import { DeleteModelsDialog } from "./delete-models-dialog.tsx";
import "./model-tray.css";
import "./assets-panel.css";

type ModelStatus = PackModel["status"];
export type { StatusFilter };
/** Search, folder and status filters; kept by the studio so switching tray tabs keeps them. */
export type ModelTrayFilters = { query: string; folder: FolderFilter; status: StatusFilter };

const statuses: [ModelStatus, string][] = [
  ["ready", "Ready"],
  ["in-progress", "In progress"],
  ["planned", "Planned"],
];
const cardSizeKey = "catkit.tray-card-size";
const cardSizes = { min: 64, max: 168, default: 124 };
// Family grids name each tile by its row and column, so their tiles start smaller.
const tileSizeKey = "catkit.tray-tile-size";
const tileSizes = { min: 44, max: 120, default: 60 };
const familyLabelWidth = 42;
const tileGap = 6;
const familyGap = 16;

function storedSize(key: string, sizes: { min: number; max: number; default: number }): number {
  try {
    const value = Number(localStorage.getItem(key));
    if (value >= sizes.min && value <= sizes.max) return value;
  } catch {
    /* The default size still works without browser storage. */
  }
  return sizes.default;
}

type MenuRequest = { targets: string[]; point: ContextMenuPoint; returnFocus: HTMLElement | null };
type DialogKind = "rename" | "folder" | "delete";

/** How a folder's models lay out: a family × kind table, family rows, or one grid. */
type FolderLayout =
  | { kind: "grid"; grid: FamilyGrid<PackModel> }
  | { kind: "rows"; rows: FamilyRow<PackModel>[] }
  | { kind: "plain"; models: PackModel[] };

function folderLayout(models: PackModel[]): FolderLayout {
  const rows = familyRows(models, (model) => model.name);
  const grid = familyGrid(rows);
  if (grid) return { kind: "grid", grid };
  if (rows.length > 1) return { kind: "rows", rows };
  return { kind: "plain", models };
}

/** The models in the order the layout shows them, for range selection. */
function layoutOrder(layout: FolderLayout): PackModel[] {
  if (layout.kind === "grid")
    return layout.grid.rows.flatMap((row) => row.cells.filter((cell) => cell !== null));
  if (layout.kind === "rows")
    return layout.rows.flatMap((row) => row.items.map(({ item }) => item));
  return layout.models;
}

/**
 * The Models tab of the bottom tray: one toolbar row of filters and a vertically
 * scrolling set of cards grouped by folder, and by family (White, Black, …) when the
 * names share one. Cards support multi-selection (Ctrl/Cmd+click, Shift+click,
 * Ctrl/Cmd+A, Escape), a context menu, and dragging into the playground or chat.
 */
export function ModelTray({
  pack,
  activeModelId,
  sceneName,
  filters,
  tabs,
  actions,
  onFilters,
  onOpen,
  onDragModel,
  onAddToScene,
  onMention,
  onCite,
  onChanged,
  onError,
  onFirstAction,
}: {
  pack: Pack;
  activeModelId: string | null;
  sceneName: string;
  filters: ModelTrayFilters;
  /** The tray's Models/Captures tabs, at the start of the toolbar row. */
  tabs: ReactNode;
  /** Add and collapse, at the end of the toolbar row. */
  actions: ReactNode;
  onFilters(filters: ModelTrayFilters): void;
  onOpen(modelId: string): void;
  /** The card being dragged and every model that travels with it; null when the drag ends. */
  onDragModel(modelId: string | null, group: string[]): void;
  onAddToScene(modelIds: string[]): void;
  onMention(names: string[]): void;
  /** Attach the models to the chat composer as a citation with an optional comment. */
  onCite(names: string[], comment: string): void;
  onChanged(): Promise<void>;
  onError(message: string): void;
  /** The first actions an empty pack offers in place of an empty grid. */
  onFirstAction(action: "import" | "reference"): void;
}) {
  const [selection, setSelection] = useState<TraySelection>(emptySelection);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  // The comment popover opens where the menu was, for the models the menu acted on.
  const [citing, setCiting] = useState<MenuRequest | null>(null);
  const [dialog, setDialog] = useState<{ kind: DialogKind; targets: string[] } | null>(null);
  const [cardSize, setCardSize] = useState(() => storedSize(cardSizeKey, cardSizes));
  const [tileSize, setTileSize] = useState(() => storedSize(tileSizeKey, tileSizes));
  const content = useRef<HTMLDivElement>(null);
  const [contentWidth, setContentWidth] = useState(0);

  useEffect(() => {
    try {
      localStorage.setItem(cardSizeKey, String(cardSize));
      localStorage.setItem(tileSizeKey, String(tileSize));
    } catch {
      /* Size only lasts for this session without browser storage. */
    }
  }, [cardSize, tileSize]);
  useEffect(() => {
    const element = content.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setContentWidth(Math.floor(entry.contentRect.width)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Filtering and family layout run when the models or filters change, not on every
  // studio render, and at low priority: a keystroke in the search shows at once, and
  // React can leave a grid half rendered when the next one arrives.
  const applied = useDeferredValue(filters);
  const { tree, searched, statusCounts, filtered, groups, layouts, order } = useMemo(() => {
    const tree = folderTree(pack.models);
    const query = applied.query.trim().toLocaleLowerCase();
    const searched = pack.models.filter((item) => {
      const folder = item.folder ?? "";
      if (!inFolder(item, applied.folder)) return false;
      return (
        !query ||
        `${item.name} ${folder} ${item.tags.join(" ")} ${item.role === "scene-support" ? "scene support" : "deliverable"}`
          .toLocaleLowerCase()
          .includes(query)
      );
    });
    const statusCounts = new Map<StatusFilter, number>();
    for (const item of searched) {
      statusCounts.set(item.status, (statusCounts.get(item.status) ?? 0) + 1);
      if (needsChanges(item))
        statusCounts.set("needs-changes", (statusCounts.get("needs-changes") ?? 0) + 1);
    }
    const filtered = searched.filter((item) => matchesStatus(item, applied.status));
    const groups = new Map<string, PackModel[]>();
    for (const item of filtered) {
      const folder = item.folder ?? "";
      const group = groups.get(folder);
      if (group) group.push(item);
      else groups.set(folder, [item]);
    }
    const layouts = [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([folder, models]) => ({ folder, models, layout: folderLayout(models) }));
    const order = layouts.flatMap(({ layout }) => layoutOrder(layout).map((item) => item.id));
    return { tree, searched, statusCounts, filtered, groups, layouts, order };
  }, [pack.models, applied.query, applied.folder, applied.status]);
  const picked = useMemo(() => visibleSelection(selection, order), [selection, order]);
  const multi = picked.length > 1;
  const pickedCards = useMemo(() => new Set(multi ? picked : []), [multi, picked]);
  const modelsById = useMemo(
    () => new Map(pack.models.map((model) => [model.id, model])),
    [pack.models],
  );
  const byId = (ids: string[]) => ids.flatMap((id) => modelsById.get(id) ?? []);
  // The size slider sizes family tiles while a grid is showing, otherwise the cards.
  const gridShown = layouts.some(({ layout }) => layout.kind === "grid");
  const sizes = gridShown ? tileSizes : cardSizes;
  const size = gridShown ? tileSize : cardSize;
  const setSize = gridShown ? setTileSize : setCardSize;

  function openMenu(id: string, point: ContextMenuPoint, returnFocus: HTMLElement | null): void {
    // Like a file manager: right-clicking outside the selection selects just that card.
    if (!picked.includes(id)) setSelection({ ids: [id], anchor: id });
    setMenu({ targets: actionTargets(selection, id, order), point, returnFocus });
  }

  async function bulk(work: (model: PackModel) => Promise<unknown>, models: PackModel[]) {
    try {
      for (const model of models) await work(model);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      await onChanged();
    }
  }

  const menuModels = menu ? byId(menu.targets) : [];
  const dialogModels = dialog ? byId(dialog.targets) : [];
  const citedModels = citing ? byId(citing.targets) : [];

  // The cards' handlers read the latest tray state through a ref, so they stay one
  // object for the tray's lifetime and never re-render a memoised card.
  const latest = useRef({ selection, order, byId, onDragModel, onOpen, openMenu });
  latest.current = { selection, order, byId, onDragModel, onOpen, openMenu };
  const [handlers] = useState<CardHandlers>(() => ({
    onDragStart(id) {
      const { selection, order, byId, onDragModel } = latest.current;
      const group = actionTargets(selection, id, order);
      onDragModel(id, group);
      return byId(group).map((item) => item.name);
    },
    onDragEnd() {
      latest.current.onDragModel(null, []);
    },
    onClick(id, modifiers) {
      const { order, onOpen } = latest.current;
      setSelection((current) => clickSelection(current, id, order, modifiers));
      // A plain click still opens the model, as before multi-selection.
      if (!modifiers.toggle && !modifiers.range) onOpen(id);
    },
    onMenu(id, point, returnFocus) {
      latest.current.openMenu(id, point, returnFocus);
    },
  }));
  const card = (model: PackModel, compact = false) => (
    <ModelCard
      key={model.id}
      packId={pack.id}
      model={model}
      compact={compact}
      active={model.id === activeModelId}
      picked={pickedCards.has(model.id)}
      handlers={handlers}
    />
  );

  function familyTable(grid: FamilyGrid<PackModel>) {
    // In a narrow tray the tiles shrink until one family fits, rather than clipping.
    const fitting = contentWidth
      ? Math.floor((contentWidth - familyLabelWidth) / grid.kinds.length) - tileGap
      : tileSize;
    const tile = Math.max(28, Math.min(tileSize, fitting));
    const familyWidth = familyLabelWidth + grid.kinds.length * (tile + tileGap);
    const columns = Math.max(
      1,
      Math.min(
        grid.rows.length,
        Math.floor((contentWidth + familyGap) / (familyWidth + familyGap)) || 1,
      ),
    );
    return (
      <div
        className="model-family-table"
        style={
          {
            "--family-columns": columns,
            "--family-kinds": grid.kinds.length,
            "--tray-tile-size": `${tile}px`,
          } as CSSProperties
        }
      >
        {Array.from({ length: columns }, (_, column) => (
          <div className="model-family-kinds" key={`kinds-${column}`} aria-hidden="true">
            <span />
            {grid.kinds.map((kind) => (
              <span key={kind}>{kind}</span>
            ))}
          </div>
        ))}
        {grid.rows.map((row) => (
          <div className="model-family-row" key={row.family} role="group" aria-label={row.family}>
            <span className="model-family-name" title={row.family}>
              {row.family}
            </span>
            {row.cells.map((cell, index) =>
              cell ? (
                card(cell, true)
              ) : (
                <span
                  key={`gap-${grid.kinds[index]}`}
                  className="model-family-gap"
                  title={`No ${row.family} ${grid.kinds[index]}`}
                />
              ),
            )}
          </div>
        ))}
      </div>
    );
  }

  // Made again only when a card could differ, so a studio render passes over the grid.
  const grid = useMemo(
    () =>
      layouts.map(({ folder, models, layout }) => (
        <section
          className="model-folder-group"
          key={folder || "root"}
          aria-label={`${folder || "Root"} models`}
        >
          {(groups.size > 1 || folder) && (
            <h3>
              {groupLabel(folder, applied.folder)} <span>{models.length}</span>
            </h3>
          )}
          {layout.kind === "grid" ? (
            familyTable(layout.grid)
          ) : layout.kind === "rows" ? (
            layout.rows.map((row) => (
              <div
                className="model-family-wrap"
                key={row.family ?? ""}
                role="group"
                aria-label={row.family ?? undefined}
              >
                <span className="model-family-name">{row.family}</span>
                <div className="model-folder-items">{row.items.map(({ item }) => card(item))}</div>
              </div>
            ))
          ) : (
            <div className="model-folder-items">{layout.models.map((model) => card(model))}</div>
          )}
        </section>
      )),
    [
      layouts,
      groups,
      applied.folder,
      pack.id,
      activeModelId,
      pickedCards,
      handlers,
      contentWidth,
      tileSize,
    ],
  );

  return (
    <>
      <div className="tray-toolbar">
        {tabs}
        {pack.models.length > 0 && (
          <div className="model-tray-filters">
            <label className="model-tray-search">
              <Search size={14} aria-hidden="true" />
              <input
                aria-label="Search models"
                placeholder="Search models"
                value={filters.query}
                onChange={(event) => onFilters({ ...filters, query: event.target.value })}
              />
            </label>
            <StatusChips
              status={filters.status}
              total={searched.length}
              counts={statusCounts}
              onChange={(status) => onFilters({ ...filters, status })}
            />
            <label className="model-tray-size" title="Preview size">
              <span className="library-visually-hidden">Preview size</span>
              <span className="model-tray-size-small" aria-hidden="true" />
              <input
                type="range"
                min={sizes.min}
                max={sizes.max}
                step={4}
                value={size}
                aria-valuetext={`${size} pixels`}
                onChange={(event) => setSize(Number(event.target.value))}
              />
              <span className="model-tray-size-large" aria-hidden="true" />
            </label>
            {multi && (
              <div className="model-tray-selection" role="status">
                <span>
                  {picked.length}
                  <span className="model-tray-selection-label"> selected</span>
                </span>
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
            )}
          </div>
        )}
        <div className="tray-toolbar-end">{actions}</div>
      </div>
      <div className="assets-body">
        {tree.length > 0 && (
          <FolderTree
            tree={tree}
            total={pack.models.length}
            unfiled={pack.models.filter((item) => !item.folder).length}
            folder={filters.folder}
            onFolder={(folder) => onFilters({ ...filters, folder })}
          />
        )}
        <div
          ref={content}
          className="tray-content model-groups"
          tabIndex={-1}
          style={
            {
              "--tray-card-size": `${cardSize}px`,
              "--tray-tile-size": `${tileSize}px`,
            } as CSSProperties
          }
          data-size={cardSize <= 76 ? "tiny" : cardSize <= 100 ? "compact" : undefined}
          aria-label="Models"
          onClick={(event) => {
            if (!(event.target as Element).closest(".model-card")) setSelection(emptySelection);
          }}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
              event.preventDefault();
              setSelection(selectAll(order));
            } else if (event.key === "Escape" && selection.ids.length) {
              event.stopPropagation();
              setSelection(emptySelection);
            }
          }}
        >
          {grid}
          {!pack.models.length ? (
            <div className="assets-first-actions">
              {(
                [
                  [
                    "import",
                    FolderInput,
                    "Import a GLB, FBX or VOX",
                    "Bring in a model you already have.",
                  ],
                  [
                    "reference",
                    ImagePlus,
                    "Add a reference image",
                    "Concept art the agent should match.",
                  ],
                ] as const
              ).map(([action, Icon, title, text]) => (
                <button key={action} type="button" onClick={() => onFirstAction(action)}>
                  <Icon size={20} />
                  <strong>{title}</strong>
                  <span>{text}</span>
                </button>
              ))}
            </div>
          ) : (
            !filtered.length && <p className="model-tray-empty">No models match this filter.</p>
          )}
        </div>
      </div>
      {menu && menuModels.length > 0 && (
        <ModelCardMenu
          key={`${menu.targets.join()}:${menu.point.x}:${menu.point.y}`}
          models={menuModels}
          point={menu.point}
          returnFocus={menu.returnFocus}
          sceneName={sceneName}
          onClose={() => setMenu(null)}
          onOpen={() => onOpen(menuModels[0].id)}
          onAddToScene={() => onAddToScene(menuModels.map((item) => item.id))}
          onMention={() => onMention(menuModels.map((item) => item.name))}
          onCite={() => setCiting(menu)}
          onSetRole={(role) =>
            void bulk(
              (model) => window.catkit.updateModel(pack.id, model.id, { role }),
              menuModels.filter((model) => (model.role ?? "deliverable") !== role),
            )
          }
          onDialog={(kind) => setDialog({ kind, targets: menu.targets })}
        />
      )}
      {citing && citedModels.length > 0 && (
        <CitePopover
          point={citing.point}
          label={
            citedModels.length === 1
              ? `Cite ${citedModels[0].name}`
              : `Cite ${citedModels.length} models`
          }
          onSave={(comment) => {
            setCiting(null);
            onCite(
              citedModels.map((item) => item.name),
              comment,
            );
          }}
          onCancel={() => {
            setCiting(null);
            if (citing.returnFocus?.isConnected) citing.returnFocus.focus();
          }}
        />
      )}
      {dialog?.kind === "delete" && dialogModels.length > 0 && (
        <DeleteModelsDialog
          pack={pack}
          models={dialogModels}
          onClose={() => setDialog(null)}
          onDeleted={async () => {
            setSelection(emptySelection);
            await onChanged();
          }}
        />
      )}
      {dialog && dialog.kind !== "delete" && dialogModels.length > 0 && (
        <ModelActionDialog
          pack={pack}
          models={dialogModels}
          kind={dialog.kind}
          onClose={() => setDialog(null)}
          onDone={async () => {
            if (dialog.kind === "delete") setSelection(emptySelection);
            await onChanged();
          }}
        />
      )}
    </>
  );
}

/**
 * The status filter as chips with counts: a radio group, so Tab enters it once and
 * the arrow keys move between statuses. Statuses with no models hide unless chosen.
 */
function StatusChips({
  status,
  total,
  counts,
  onChange,
}: {
  status: StatusFilter;
  total: number;
  counts: ReadonlyMap<StatusFilter, number>;
  onChange(status: StatusFilter): void;
}) {
  const chips = useRef<Array<HTMLButtonElement | null>>([]);
  const options: { value: StatusFilter; label: string; count: number }[] = [
    { value: "all", label: "All", count: total },
    ...[...statuses, ["needs-changes", "Needs changes"] as const]
      .filter(([value]) => counts.get(value) || status === value)
      .map(([value, label]) => ({ value, label, count: counts.get(value) ?? 0 })),
  ];
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === status),
  );
  return (
    <div
      className="model-tray-status"
      role="radiogroup"
      aria-label="Filter models by status"
      onKeyDown={(event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (step === undefined) return;
        event.preventDefault();
        const next = (index + step + options.length) % options.length;
        onChange(options[next]!.value);
        chips.current[next]?.focus();
      }}
    >
      {options.map((option, position) => (
        <button
          key={option.value}
          ref={(element) => {
            chips.current[position] = element;
          }}
          type="button"
          role="radio"
          aria-checked={position === index}
          aria-label={`${option.label}, ${option.count}`}
          tabIndex={position === index ? 0 : -1}
          onClick={() => onChange(option.value)}
        >
          {option.value === "needs-changes" ? (
            <TriangleAlert size={14} className="model-tray-status-alert" />
          ) : (
            option.value !== "all" && (
              <i className={`status-dot ${option.value}`} aria-hidden="true" />
            )
          )}
          <span className={option.value === "all" ? undefined : "model-tray-status-label"}>
            {option.label}
          </span>
          <span>{option.count}</span>
        </button>
      ))}
    </div>
  );
}

type CardHandlers = {
  onClick(id: string, modifiers: { toggle: boolean; range: boolean }): void;
  /** Returns the names of every model in the drag, for chat tags. */
  onDragStart(id: string): string[];
  onDragEnd(): void;
  onMenu(id: string, point: ContextMenuPoint, returnFocus: HTMLElement | null): void;
};

type ModelCardProps = {
  packId: string;
  model: PackModel;
  /** A family-grid tile: the row and column name it, so the name line is hidden. */
  compact: boolean;
  active: boolean;
  picked: boolean;
  /** Stable for the tray's lifetime, so they never re-render a card. */
  handlers: CardHandlers;
};

/** What a card shows of its model; a pack reload with the model unchanged keeps the card. */
const sameCardModel = (a: PackModel, b: PackModel) =>
  a === b ||
  (a.id === b.id &&
    a.name === b.name &&
    a.status === b.status &&
    a.role === b.role &&
    a.selectedRevisionId === b.selectedRevisionId &&
    needsChanges(a) === needsChanges(b) &&
    selectedRevision(a)?.path === selectedRevision(b)?.path);

/**
 * One tray model. Cards re-render only when their own model, selection or size
 * changes, not when the studio re-renders around the tray.
 */
const ModelCard = memo(
  ModelCardView,
  (previous, next) =>
    previous.packId === next.packId &&
    previous.compact === next.compact &&
    previous.active === next.active &&
    previous.picked === next.picked &&
    previous.handlers === next.handlers &&
    sameCardModel(previous.model, next.model),
);

const sceneSupportLabel = "Scene support — left out of releases";

function ModelCardView({ packId, model, compact, active, picked, handlers }: ModelCardProps) {
  const { onClick, onDragStart, onDragEnd, onMenu } = handlers;
  const revision = selectedRevision(model);
  const statusLabel = needsChanges(model)
    ? "Needs changes"
    : (statuses.find(([value]) => value === model.status)?.[1] ?? "Planned");
  return (
    <div
      className={`model-card ${compact ? "tile" : ""} ${needsChanges(model) ? "needs-changes" : ""} ${active ? "selected" : ""} ${picked ? "picked" : ""} ${revision ? "can-drag" : ""}`}
      draggable={!!revision}
      title={`${model.name} · ${statusLabel}${model.role === "scene-support" ? " · Scene support" : ""}${revision ? ". Drag into the playground" : ""}`}
      onDragStart={(event) => {
        if (!revision) return event.preventDefault();
        const names = onDragStart(model.id);
        // The world-space ghost is the drag image; hide the browser's card snapshot.
        const image = document.createElement("canvas");
        image.width = image.height = 1;
        event.dataTransfer.setDragImage(image, 0, 0);
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData("application/x-catkit-model", model.id);
        event.dataTransfer.setData("text/x-catkit-tag", model.name);
        if (names.length > 1)
          event.dataTransfer.setData("text/x-catkit-tags", JSON.stringify(names));
      }}
      onDragEnd={onDragEnd}
      onContextMenu={(event) => {
        event.preventDefault();
        const button = event.currentTarget.querySelector<HTMLElement>(".model-card-main");
        // Keyboard-opened context menus report no pointer position.
        const fromKeyboard = event.clientX === 0 && event.clientY === 0;
        onMenu(
          model.id,
          fromKeyboard
            ? elementMenuPoint(event.currentTarget)
            : { x: event.clientX, y: event.clientY },
          button,
        );
      }}
    >
      <button
        type="button"
        className="model-card-main"
        aria-pressed={picked || undefined}
        aria-keyshortcuts="Shift+F10"
        onClick={(event) =>
          onClick(model.id, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })
        }
        onKeyDown={(event) => {
          if (!isContextMenuKey(event)) return;
          event.preventDefault();
          onMenu(model.id, elementMenuPoint(event.currentTarget), event.currentTarget);
        }}
      >
        <div className="model-card-art">
          <ModelThumbnail packId={packId} model={model} />
          {/* Ready is the norm; only the exceptions carry a mark. */}
          <span className={`model-card-status ${model.status}`} role="img" aria-label={statusLabel}>
            {model.status === "ready" ? null : needsChanges(model) ? (
              <TriangleAlert size={14} />
            ) : model.status === "in-progress" ? (
              <Clock3 size={14} />
            ) : (
              <CircleDashed size={14} />
            )}
          </span>
          {model.role === "scene-support" && (
            <span className="model-card-support" role="img" aria-label={sceneSupportLabel}>
              <Layers size={14} />
            </span>
          )}
          {picked && (
            <span className="model-card-picked" aria-hidden="true">
              <Check size={12} strokeWidth={3} />
            </span>
          )}
        </div>
        <span className="model-card-info">
          <strong>{model.name}</strong>
        </span>
      </button>
    </div>
  );
}

/** Right-click actions for one tray model or a multi-selection; each reuses an inspector control. */
function ModelCardMenu({
  models,
  point,
  returnFocus,
  sceneName,
  onClose,
  onOpen,
  onAddToScene,
  onMention,
  onCite,
  onSetRole,
  onDialog,
}: {
  models: PackModel[];
  point: ContextMenuPoint;
  returnFocus: HTMLElement | null;
  sceneName: string;
  onClose(): void;
  onOpen(): void;
  onAddToScene(): void;
  onMention(): void;
  onCite(): void;
  onSetRole(role: "deliverable" | "scene-support"): void;
  onDialog(kind: DialogKind): void;
}) {
  const single = models.length === 1;
  const count = single ? "" : `${models.length} `;
  const placeable = models.filter((model) => selectedRevision(model)).length;
  const skipped = models.length - placeable;
  const allSupport = models.every((model) => model.role === "scene-support");
  return (
    <ContextMenu
      point={point}
      label={single ? `${models[0].name} actions` : `Actions for ${models.length} models`}
      returnFocus={returnFocus}
      onClose={onClose}
    >
      {(close) => {
        const pick = (action: () => void) => () => {
          close();
          action();
        };
        return (
          <>
            {single && (
              <DropMenuItem icon={<Box size={15} />} onSelect={pick(onOpen)}>
                Open in Model view
              </DropMenuItem>
            )}
            <DropMenuItem
              icon={<Plus size={15} />}
              disabled={!placeable}
              title={
                !placeable
                  ? "Needs a GLB before it can be placed."
                  : skipped
                    ? `${skipped} without a GLB will be skipped.`
                    : undefined
              }
              onSelect={pick(onAddToScene)}
            >
              Add {count}to {sceneName}
            </DropMenuItem>
            <DropMenuItem icon={<AtSign size={15} />} onSelect={pick(onMention)}>
              Mention {count}in chat
            </DropMenuItem>
            <DropMenuItem
              icon={<MessageSquareQuote size={15} />}
              title="Attach to your next message with an optional comment."
              onSelect={pick(onCite)}
            >
              Cite {count}in chat…
            </DropMenuItem>
            <DropMenuSeparator />
            {single && (
              <DropMenuItem icon={<Pencil size={15} />} onSelect={pick(() => onDialog("rename"))}>
                Rename…
              </DropMenuItem>
            )}
            <DropMenuItem
              icon={<FolderInput size={15} />}
              onSelect={pick(() => onDialog("folder"))}
            >
              Move {single ? "" : `${models.length} models `}to folder…
            </DropMenuItem>
            <DropMenuItem
              icon={<Layers size={15} />}
              title="Releases include every deliverable. Scene support stays out of them."
              onSelect={pick(() => onSetRole(allSupport ? "deliverable" : "scene-support"))}
            >
              {allSupport
                ? single
                  ? "Make a deliverable"
                  : "Make deliverables"
                : "Make scene support"}
            </DropMenuItem>
            <DropMenuSeparator />
            <DropMenuItem
              icon={<Trash2 size={15} />}
              danger
              onSelect={pick(() => onDialog("delete"))}
            >
              {single ? "Delete…" : `Delete ${models.length} models…`}
            </DropMenuItem>
          </>
        );
      }}
    </ContextMenu>
  );
}

/** Rename, move and delete dialogs for the tray menu; they call the inspector's IPC. */
function ModelActionDialog({
  pack,
  models,
  kind,
  onClose,
  onDone,
}: {
  pack: Pack;
  models: PackModel[];
  kind: DialogKind;
  onClose(): void;
  onDone(): Promise<void>;
}) {
  const [first] = models;
  const sharedFolder = models.every((model) => (model.folder ?? "") === (first.folder ?? ""))
    ? (first.folder ?? "")
    : "";
  const [draft, setDraft] = useState(kind === "folder" ? sharedFolder : first.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folders = [...new Set(pack.models.map((item) => item.folder ?? "").filter(Boolean))].sort(
    (a, b) => a.localeCompare(b),
  );
  const many = models.length > 1;

  async function run(work: (model: PackModel) => Promise<unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      // The store edits one model per call; reload the pack once at the end.
      for (const model of models) await work(model);
      await onDone();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      await onDone();
      setBusy(false);
    }
  }

  function submit(): void {
    if (busy) return;
    if (kind === "rename") {
      if (!draft.trim()) return;
      void run((model) => window.catkit.updateModel(pack.id, model.id, { name: draft.trim() }));
    } else
      void run((model) => window.catkit.updateModel(pack.id, model.id, { folder: draft.trim() }));
  }

  const copy = {
    rename: { title: "Rename model", icon: <Pencil size={21} />, action: "Save name" },
    folder: {
      title: many ? `Move ${models.length} models` : "Move to folder",
      icon: <FolderInput size={21} />,
      action: "Move",
    },
  }[kind as "rename" | "folder"];

  // On the body like the studio's other dialogs, outside the tray panel's layout.
  return createPortal(
    <Modal label={copy.title} onClose={onClose}>
      <form
        className="model-action-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="modal-icon">{copy.icon}</div>
        <h2>{copy.title}</h2>
        {
          <>
            <label htmlFor="model-action-input">
              {kind === "rename" ? "Model name" : "Folder"}
            </label>
            <input
              id="model-action-input"
              autoFocus
              maxLength={120}
              list={kind === "folder" ? "model-action-folders" : undefined}
              placeholder={kind === "folder" ? "e.g. props/market" : undefined}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
            />
            {kind === "folder" && (
              <>
                <datalist id="model-action-folders">
                  {folders.map((folder) => (
                    <option key={folder} value={folder} />
                  ))}
                </datalist>
                <p className="model-action-hint">
                  Groups the tray and the files in a release. Leave empty for Root.
                </p>
              </>
            )}
          </>
        }
        {error && <p className="modal-error">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary-button"
            disabled={busy || (kind === "rename" && !draft.trim())}
          >
            {copy.action} <ChevronRight size={16} />
          </button>
        </div>
      </form>
    </Modal>,
    document.body,
  );
}

/**
 * The models' folders as a tree beside the grid, as in Substance's asset browser:
 * choosing a folder shows it and every folder below it.
 */
function FolderTree({
  tree,
  total,
  unfiled,
  folder,
  onFolder,
}: {
  tree: FolderNode[];
  total: number;
  unfiled: number;
  folder: FolderFilter;
  onFolder(folder: FolderFilter): void;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        folder === null
          ? []
          : folder.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/")),
      ),
  );
  const toggle = (path: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const row = (node: FolderNode, depth: number): ReactNode => {
    const expanded = open.has(node.path);
    return (
      <li key={node.path} role="none">
        <div
          className="folder-row"
          data-selected={folder === node.path || undefined}
          style={{ "--depth": depth } as CSSProperties}
        >
          {node.children.length > 0 ? (
            <button
              type="button"
              className="folder-toggle"
              aria-label={`${expanded ? "Fold" : "Unfold"} ${node.name}`}
              aria-expanded={expanded}
              onClick={() => toggle(node.path)}
            >
              <ChevronRight size={12} />
            </button>
          ) : (
            <span className="folder-toggle" aria-hidden="true" />
          )}
          <button
            type="button"
            className="folder-select"
            aria-pressed={folder === node.path}
            onClick={() => {
              onFolder(node.path);
              if (node.children.length && !expanded) toggle(node.path);
            }}
          >
            {expanded ? <FolderOpen size={14} /> : <Folder size={14} />}
            <span>{node.name}</span>
            <small>{node.count}</small>
          </button>
        </div>
        {expanded && node.children.length > 0 && (
          <ul role="group">{node.children.map((child) => row(child, depth + 1))}</ul>
        )}
      </li>
    );
  };
  return (
    <nav className="folder-tree" aria-label="Folders">
      <ul>
        <li role="none">
          <div className="folder-row" data-selected={folder === null || undefined}>
            <span className="folder-toggle" aria-hidden="true" />
            <button
              type="button"
              className="folder-select"
              aria-pressed={folder === null}
              onClick={() => onFolder(null)}
            >
              <Folder size={14} />
              <span>All models</span>
              <small>{total}</small>
            </button>
          </div>
        </li>
        {tree.map((node) => row(node, 0))}
        {unfiled > 0 && (
          <li role="none">
            <div className="folder-row" data-selected={folder === "" || undefined}>
              <span className="folder-toggle" aria-hidden="true" />
              <button
                type="button"
                className="folder-select"
                aria-pressed={folder === ""}
                onClick={() => onFolder("")}
              >
                <Folder size={14} />
                <span>Unfiled</span>
                <small>{unfiled}</small>
              </button>
            </div>
          </li>
        )}
      </ul>
    </nav>
  );
}
