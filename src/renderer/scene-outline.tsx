import { ChevronRight, Copy, Eye, EyeOff, Group, Layers3, Search, Ungroup } from "@/icons.tsx";
import { memo, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { Pack, PackModel, PlaygroundScene, SceneGroup } from "@shared/pack.ts";
import { clickSelection, renameGroup, setObjectsHidden } from "@shared/scene-groups.ts";
import { familyRows } from "./model-families.ts";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { InspectorSection } from "./inspector-fields.tsx";
import { shortcuts } from "./shortcuts.ts";

/** Above this many objects, colour families start folded so the inspector stays short. */
const foldAbove = 12;

type OutlineObject = PlaygroundScene["objects"][number] & {
  label: string;
  model: PackModel | undefined;
};

type OutlineRowHandlers = {
  click(event: MouseEvent, id: string): void;
  setHidden(ids: string[], hidden: boolean): void;
};

function VisibilityButton({
  label,
  hidden,
  onToggle,
}: {
  label: string;
  hidden: boolean;
  onToggle(): void;
}) {
  return (
    <button
      type="button"
      className="outline-visibility"
      aria-label={`${hidden ? "Show" : "Hide"} ${label}`}
      aria-pressed={!hidden}
      title={`${hidden ? "Show" : "Hide"} ${label}`}
      onClick={onToggle}
    >
      {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
    </button>
  );
}

/** One object's row; an edit or a new selection renders only the rows it changes. */
const OutlineRow = memo(function OutlineRow({
  id,
  label,
  model,
  packId,
  hidden,
  selected,
  handlers,
}: {
  id: string;
  label: string;
  model: PackModel | undefined;
  packId: string;
  hidden: boolean;
  selected: boolean;
  /** Stable for the outline's lifetime. */
  handlers: OutlineRowHandlers;
}) {
  return (
    <div className="outline-row" data-hidden={hidden}>
      <button
        type="button"
        className="outline-select"
        aria-pressed={selected}
        onClick={(event) => handlers.click(event, id)}
      >
        {model ? (
          <ModelThumbnail packId={packId} model={model} className="outline-thumb" />
        ) : (
          <span className="outline-thumb" aria-hidden="true" />
        )}
        <span>{label}</span>
      </button>
      <VisibilityButton
        label={label}
        hidden={hidden}
        onToggle={() => handlers.setHidden([id], !hidden)}
      />
    </div>
  );
});

/**
 * The scene's Objects list: its groups first, each a named row that folds, then the
 * objects outside any group, by colour family when their names share one. Click selects,
 * Ctrl-click toggles, Shift-click selects a run; a group's row selects its members.
 */
export function SceneOutline({
  pack,
  scene,
  selectedIds,
  onSelect,
  onEdit,
  onDuplicate,
  onGroup,
  onUngroup,
  onError,
}: {
  pack: Pack;
  scene: PlaygroundScene;
  selectedIds: readonly string[];
  onSelect(ids: string[]): void;
  onEdit(change: (scene: PlaygroundScene) => PlaygroundScene): Promise<void>;
  onDuplicate(): void;
  onGroup(): void;
  onUngroup(): void;
  onError(message: string): void;
}) {
  const [query, setQuery] = useState("");
  // Families and groups the user opened or closed; the rest follow their defaults.
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [renaming, setRenaming] = useState<string | null>(null);
  const selectionKey = selectedIds.join(",");
  const selected = useMemo(() => new Set(selectedIds), [selectionKey]);
  // The rows' data and elements follow the scene and the selection, not each studio render.
  const { objects, groups, loose, families } = useMemo(() => {
    const models = new Map(pack.models.map((model) => [model.id, model]));
    const counts = new Map<string, number>();
    const objects: OutlineObject[] = scene.objects.map((object) => {
      const count = (counts.get(object.modelId) ?? 0) + 1;
      counts.set(object.modelId, count);
      const model = models.get(object.modelId);
      return {
        ...object,
        model,
        label: `${model?.name ?? "Missing model"}${object.part ? " · " + object.part : ""}${count > 1 ? ` · ${count}` : ""}`,
      };
    });
    const needle = query.toLowerCase();
    const matches = (object: OutlineObject) => object.label.toLowerCase().includes(needle);
    const groups = (scene.groups ?? []).flatMap((group) => {
      const members = objects.filter((object) => object.groupId === group.id);
      const shown =
        !needle || group.name.toLowerCase().includes(needle) ? members : members.filter(matches);
      return shown.length ? [{ group, members: shown, all: members }] : [];
    });
    const loose = objects.filter((object) => object.groupId === undefined && matches(object));
    const families = familyRows(loose, (object) => object.model?.name ?? object.label);
    return { objects, groups, loose, families };
  }, [pack.models, scene.objects, scene.groups, query]);
  const grouped = families.length > 1;
  // Searching opens every family and group that matches; otherwise large scenes start folded.
  const openByDefault = !!query || scene.objects.length <= foldAbove;
  const isOpen = (key: string) => (query ? true : (chosen.get(key) ?? openByDefault));
  const groupKey = (id: string) => `group:${id}`;
  const groupOpen = (id: string) => (query ? true : (chosen.get(groupKey(id)) ?? false));

  // An object picked on its own in the viewport opens its folded family or group once;
  // The user can fold it again.
  const [revealed, setRevealed] = useState(selectionKey);
  if (selectionKey !== revealed) {
    setRevealed(selectionKey);
    if (selectedIds.length === 1) {
      const id = selectedIds[0];
      const object = objects.find((item) => item.id === id);
      if (object?.groupId !== undefined) {
        if (!groupOpen(object.groupId)) setOpen(groupKey(object.groupId), true);
      } else {
        const family = families.find(({ items }) =>
          items.some(({ item }) => item.id === id),
        )?.family;
        if (grouped && family != null && !isOpen(family)) setOpen(family, true);
      }
    }
  }

  // The order a Shift-click runs through: the list's, top to bottom, folded rows too.
  const order = [
    ...groups.flatMap(({ members }) => members.map((item) => item.id)),
    ...(grouped
      ? families.flatMap(({ items }) => items.map(({ item }) => item.id))
      : loose.map((item) => item.id)),
  ];
  // The memoised rows' handlers read the latest props here.
  const latest = useRef({ selectedIds, order, onSelect, onEdit, onError });
  latest.current = { selectedIds, order, onSelect, onEdit, onError };
  function click(event: MouseEvent, ids: string[]) {
    const { selectedIds, order, onSelect } = latest.current;
    onSelect(
      clickSelection(selectedIds, order, ids, {
        toggle: event.ctrlKey || event.metaKey,
        range: event.shiftKey,
      }),
    );
  }
  function setOpen(key: string, open: boolean) {
    setChosen((current) => new Map(current).set(key, open));
  }
  async function edit(change: (scene: PlaygroundScene) => PlaygroundScene) {
    try {
      await latest.current.onEdit(change);
    } catch (cause) {
      latest.current.onError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  function rename(group: SceneGroup, name: string) {
    setRenaming(null);
    if (name.trim() && name.trim() !== group.name)
      void edit((current) => renameGroup(current, group.id, name));
  }

  const rowHandlers = useRef<OutlineRowHandlers>({
    click: (event, id) => click(event, [id]),
    setHidden: (ids, hidden) => void edit((current) => setObjectsHidden(current, ids, hidden)),
  }).current;
  const row = (object: OutlineObject) => (
    <OutlineRow
      key={object.id}
      id={object.id}
      label={object.label}
      model={object.model}
      packId={pack.id}
      hidden={object.hidden === true}
      selected={selected.has(object.id)}
      handlers={rowHandlers}
    />
  );
  const groupRow = ({
    group,
    members,
    all,
  }: {
    group: SceneGroup;
    members: OutlineObject[];
    all: OutlineObject[];
  }) => {
    const open = groupOpen(group.id);
    const hidden = all.every((object) => object.hidden === true);
    const ids = all.map((object) => object.id);
    const picked = ids.every((id) => selected.has(id));
    return (
      <div className="outline-group" key={group.id}>
        <div className="outline-row outline-group-row" data-hidden={hidden}>
          <button
            type="button"
            className="outline-fold"
            aria-expanded={open}
            aria-label={`${open ? "Fold" : "Unfold"} ${group.name}`}
            onClick={() => setOpen(groupKey(group.id), !open)}
            disabled={!!query}
          >
            <ChevronRight size={13} aria-hidden="true" />
          </button>
          {renaming === group.id ? (
            <input
              className="outline-rename"
              aria-label={`Rename ${group.name}`}
              defaultValue={group.name}
              maxLength={80}
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              onBlur={(event) => rename(group, event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setRenaming(null);
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="outline-select"
              aria-pressed={picked}
              title={`${group.name} · double-click or F2 to rename`}
              onClick={(event) => click(event, ids)}
              onDoubleClick={() => setRenaming(group.id)}
              onKeyDown={(event) => {
                if (event.key === "F2") {
                  event.preventDefault();
                  setRenaming(group.id);
                }
              }}
            >
              <Group size={14} aria-hidden="true" />
              <span>{group.name}</span>
              <small>{all.length}</small>
            </button>
          )}
          <VisibilityButton
            label={group.name}
            hidden={hidden}
            onToggle={() => rowHandlers.setHidden(ids, !hidden)}
          />
        </div>
        {open && members.map(row)}
      </div>
    );
  };

  const rows = useMemo(
    () => (
      <>
        {groups.map(groupRow)}
        {grouped
          ? families.map(({ family, items }) => {
              const key = family ?? "";
              const open = isOpen(key);
              return (
                <div className="outline-family" key={key}>
                  <button
                    type="button"
                    className="outline-family-head"
                    aria-expanded={open}
                    onClick={() => setOpen(key, !open)}
                    disabled={!!query}
                  >
                    <ChevronRight size={13} aria-hidden="true" />
                    <strong>{family}</strong>
                    <small>{items.length}</small>
                    {!open && (
                      <span className="outline-family-strip" aria-hidden="true">
                        {items
                          .slice(0, 8)
                          .map(({ item }) =>
                            item.model ? (
                              <ModelThumbnail key={item.id} packId={pack.id} model={item.model} />
                            ) : null,
                          )}
                      </span>
                    )}
                  </button>
                  {open && items.map(({ item }) => row(item))}
                </div>
              );
            })
          : loose.map(row)}
      </>
    ),
    [groups, families, loose, selected, chosen, renaming, query, scene.objects.length, pack.id],
  );

  const anyGrouped = scene.objects.some(
    (object) => selected.has(object.id) && object.groupId !== undefined,
  );
  return (
    <section className="scene-outline" aria-label="Scene objects">
      <InspectorSection
        title="Objects"
        open
        hint={scene.objects.length}
        actions={
          <>
            <button
              type="button"
              className="plain-icon"
              disabled={!selected.size}
              onClick={anyGrouped ? onUngroup : onGroup}
              aria-label={anyGrouped ? "Ungroup selected objects" : "Group selected objects"}
              title={
                anyGrouped
                  ? `Ungroup selected objects (${shortcuts.ungroup})`
                  : `Group selected objects (${shortcuts.group})`
              }
            >
              {anyGrouped ? <Ungroup size={16} /> : <Group size={16} />}
            </button>
            <button
              type="button"
              className="plain-icon"
              disabled={!selected.size}
              onClick={onDuplicate}
              aria-label="Duplicate selected objects"
              title="Duplicate selected objects"
            >
              <Copy size={16} />
            </button>
          </>
        }
      >
        {scene.objects.length > 6 && (
          <label className="outline-search">
            <Search size={13} />
            <input
              aria-label="Find scene object"
              placeholder="Find object…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
        <div
          className="outline-list"
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === "Escape" && selectedIds.length) {
              event.preventDefault();
              onSelect([]);
            }
          }}
        >
          {rows}
          {!scene.objects.length && (
            <div className="outline-empty">
              <Layers3 size={20} />
              {/* How to fill the scene is the viewport's hint, once Assets has a model. */}
              <strong>No objects yet</strong>
            </div>
          )}
        </div>
        {selected.size > 0 && (
          <button type="button" className="outline-deselect" onClick={() => onSelect([])}>
            Clear selection{selected.size > 1 ? ` (${selected.size})` : ""}
          </button>
        )}
      </InspectorSection>
    </section>
  );
}
