import type { ThreadTurnUsage } from "./chat-threads.ts";
import { apiCostUsd, stepCostUsd } from "./model-pricing.ts";
import type { Pack, PackModel, PlaygroundScene, ReferenceImage } from "./pack.ts";

/**
 * What an agent turn changed, and taking it back.
 *
 * A turn's record keeps items of the pack as plain JSON, keyed "model:<id>",
 * "scene:<id>", "module:<name>", "note:<id>", "palette:<id>", "reference:<id>" and
 * "style". Only the items the turn's own tools wrote count (`touched`), so another
 * conversation working in the pack at the same time isn't taken for this one. Each
 * one's `before` is the item just before the turn's first write to it, so an edit
 * made between the message and that write stays, and its `after` is the item as the
 * turn's last write to it left it (`last`), so an edit made after that write isn't
 * the turn's either: undo finds the item changed since. An item someone else wrote
 * between two of the turn's own writes is `contested`, and undo leaves it alone. A
 * written key missing from `before` is an item that didn't exist.
 *
 * Model files are never deleted: revisions and module versions are append-only, so
 * undoing re-points selections and restores small JSON, and a redo puts them back.
 */
export type TurnState = Record<string, unknown>;

/**
 * A model as a turn can change it. Revisions and reviews are left out: an undo never
 * removes them, so a revision saved later doesn't make the model "changed since".
 */
export type ModelState = {
  name: string;
  brief: string;
  tags: string[];
  status: PackModel["status"];
  selectedRevisionId: string | null;
  folder?: string;
  role?: PackModel["role"];
  collision?: PackModel["collision"];
  provenance?: PackModel["provenance"];
  triangleBudget?: number;
  acceptance?: PackModel["acceptance"];
  references: ReferenceImage[];
};

export type TurnOutcome = "completed" | "cancelled" | "failed" | "interrupted";

/** One skipped item of an undo or redo, and why. */
export type TurnSkip = { key: string; name: string; reason: string };

/** What an undo did, kept while the turn is undone so a redo can put it back. */
export type TurnUndo = {
  at: string;
  /** The items it put back; a redo touches only these. */
  applied: string[];
  /** What it wrote to them. */
  wrote: TurnState;
  skipped: TurnSkip[];
  /** Models it removed, whole, as they were then, so a redo brings back their reviews too. */
  removed?: PackModel[];
  /** The showcase and capture links of scenes it removed. */
  showcaseSceneId?: string;
  captureScenes?: Record<string, string>;
};

export interface TurnRecord {
  /** The turn key, sent as `catkitTurnId` with the message that started it. */
  id: string;
  startedAt: string;
  /** CatKit's automatic follow-up or resume started it, not the user. */
  automatic?: boolean;
  /**
   * Each item the turn's tools wrote, as it was just before their first write. Once
   * closed, only the items that ended up different.
   */
  before: TurnState;
  /** Absent while the turn runs. */
  after?: TurnState;
  endedAt?: string;
  outcome?: TurnOutcome;
  /** Items the turn's tools wrote, while it runs. */
  touched?: string[];
  /**
   * While it runs: each item as the turn's own latest write left it, null for one it
   * removed. An item marked for a write made elsewhere (grounding, which the window
   * saves) is left out until that write is done, then read from the pack; if it never
   * is, it is read when the turn closes.
   */
  last?: TurnState;
  /** Items someone else wrote between two of the turn's own writes; undo leaves them alone. */
  contested?: string[];
  /** A write after the turn had closed reopened it: a steer Eve held past the reply. */
  reopened?: boolean;
  /** Present while the turn is undone. */
  undo?: TurnUndo;
  /** The latest redo's skips, until the next undo. */
  redoSkipped?: TurnSkip[];
}

/** Records kept per conversation; older ones are deleted when a turn starts. */
export const keptTurnRecords = 50;
/** And no more than this much of them, newest first. */
export const keptTurnBytes = 16 * 1024 * 1024;
/**
 * An undone turn that removed models keeps them for its redo, so it is kept past the
 * budget above, up to this many records and bytes in all.
 */
export const keptTurnRecordsMax = 2 * keptTurnRecords;
export const keptTurnBytesMax = 2 * keptTurnBytes;

/** JSON with sorted keys, so two equal items always compare equal. */
export function stableJson(value: unknown): string {
  if (value === undefined) return "~";
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

/** Equal as JSON, whatever the key order; most items compare in one plain stringify. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b) || stableJson(a) === stableJson(b);
}
const keyId = (key: string) => key.slice(key.indexOf(":") + 1);

export function modelState(model: PackModel): ModelState {
  return structuredClone({
    name: model.name,
    brief: model.brief,
    tags: model.tags,
    status: model.status,
    selectedRevisionId: model.selectedRevisionId,
    ...(model.folder !== undefined && { folder: model.folder }),
    ...(model.role !== undefined && { role: model.role }),
    ...(model.collision !== undefined && { collision: model.collision }),
    ...(model.provenance !== undefined && { provenance: model.provenance }),
    ...(model.triangleBudget !== undefined && { triangleBudget: model.triangleBudget }),
    ...(model.acceptance !== undefined && { acceptance: model.acceptance }),
    references: model.references,
  });
}

/** Every item in the pack an agent's tools can change, raw, keyed by item. Threads are left out. */
export function packItems(pack: Pack): Map<string, unknown> {
  const items = new Map<string, unknown>([["style", pack.styleNotes]]);
  for (const model of pack.models) items.set(`model:${model.id}`, model);
  for (const scene of pack.scenes) items.set(`scene:${scene.id}`, scene);
  for (const item of pack.modules ?? []) items.set(`module:${item.name}`, item);
  for (const note of pack.notes ?? []) items.set(`note:${note.id}`, note);
  for (const palette of pack.palettes ?? []) items.set(`palette:${palette.id}`, palette);
  for (const reference of pack.references) items.set(`reference:${reference.id}`, reference);
  return items;
}

/** One item as a turn records it, or undefined when the pack doesn't have it. */
export function itemState(pack: Pack, key: string): unknown {
  if (key === "style") return pack.styleNotes;
  const id = keyId(key);
  const find = <T>(items: readonly T[] | undefined, match: (item: T) => boolean) =>
    items?.find(match);
  switch (key.slice(0, key.indexOf(":"))) {
    case "model": {
      const model = find(pack.models, (item) => item.id === id);
      return model && modelState(model);
    }
    case "scene":
      return structuredClone(find(pack.scenes, (item) => item.id === id));
    case "module":
      return structuredClone(find(pack.modules, (item) => item.name === id));
    case "note":
      return structuredClone(find(pack.notes, (item) => item.id === id));
    case "palette":
      return structuredClone(find(pack.palettes, (item) => item.id === id));
    case "reference":
      return structuredClone(find(pack.references, (item) => item.id === id));
  }
  return undefined;
}

/**
 * The items a write changed, from the pack before and after it. Plain JSON, item by
 * item: an item read and saved unchanged keeps its key order, so it compares equal.
 */
export function writtenKeys(prior: Pack, next: Pack): string[] {
  const old = packItems(prior);
  const now = packItems(next);
  const keys = new Set([...old.keys(), ...now.keys()]);
  return [...keys].filter((key) => {
    const a = old.get(key);
    const b = now.get(key);
    return a !== b && JSON.stringify(a) !== JSON.stringify(b);
  });
}

const pick = (state: TurnState, keys: readonly string[]): TurnState =>
  Object.fromEntries(keys.filter((key) => key in state).map((key) => [key, state[key]]));

/** The keys a closed record changed. */
export const recordKeys = (record: TurnRecord): string[] =>
  [...new Set([...Object.keys(record.before), ...Object.keys(record.after ?? {})])].sort();

/**
 * Add items a write of the turn changed: each as it was before that write (`prior`)
 * the first time, and as the write left it (`written`) every time. An item that is
 * no longer as the turn's previous write left it was written by someone else in
 * between, and is contested. Without `written`, the items are about to be written
 * outside this process: they are read from the pack once that write is done (a touch
 * with `written` as the pack then is), or else when the turn closes.
 *
 * A closed turn reopens: a steer that reached the agent after the turn ended runs as
 * another agent turn under the same record, and its writes join it. An undone turn
 * takes no more writes. Null when the record doesn't change.
 */
export function touchTurn(
  record: TurnRecord,
  keys: readonly string[],
  prior: Pack,
  written?: Pack,
): TurnRecord | null {
  if (!keys.length || record.undo) return null;
  const open = record.after ? reopenTurn(record) : record;
  const touched = new Set(open.touched ?? []);
  const before = { ...open.before };
  const last = { ...open.last };
  const contested = new Set(open.contested ?? []);
  let changed = open !== record;
  for (const key of keys) {
    const was = itemState(prior, key);
    if (!touched.has(key)) {
      touched.add(key);
      changed = true;
      if (was !== undefined) before[key] = was;
    } else if (key in last && !contested.has(key) && !same(was, last[key] ?? undefined)) {
      contested.add(key);
      changed = true;
    }
    if (written) {
      const now = itemState(written, key) ?? null;
      if (!(key in last) || !same(last[key], now)) {
        last[key] = now;
        changed = true;
      }
    } else if (key in last) {
      delete last[key];
      changed = true;
    }
  }
  if (!changed) return null;
  return {
    ...open,
    before,
    touched: [...touched].sort(),
    last,
    ...(contested.size && { contested: [...contested].sort() }),
  };
}

/** A closed record open again, each of its items as the turn left it. */
function reopenTurn(record: TurnRecord): TurnRecord {
  const { after = {}, endedAt: _ended, outcome: _outcome, redoSkipped: _redo, ...rest } = record;
  const keys = recordKeys(record);
  return {
    ...rest,
    touched: keys,
    last: Object.fromEntries(keys.map((key) => [key, after[key] ?? null])),
    reopened: true,
  };
}

/**
 * Close a turn: keep only the items its tools wrote that ended up different, each
 * as the turn's last write left it, or as the pack has it now when it was written
 * elsewhere.
 */
export function closeTurn(
  record: TurnRecord,
  pack: Pack,
  outcome: TurnOutcome,
  endedAt: string,
): TurnRecord {
  const last = record.last ?? {};
  const after: TurnState = {};
  const keys: string[] = [];
  for (const key of record.touched ?? []) {
    const now = key in last ? (last[key] ?? undefined) : itemState(pack, key);
    if (same(record.before[key], now)) continue;
    keys.push(key);
    if (now !== undefined) after[key] = now;
  }
  const {
    touched: _touched,
    last: _last,
    reopened: _reopened,
    contested: allContested,
    ...rest
  } = record;
  const contested = allContested?.filter((key) => keys.includes(key));
  return {
    ...rest,
    ...(contested?.length && { contested }),
    before: pick(record.before, keys),
    after,
    endedAt,
    outcome,
  };
}

/** An item's name for people, from the states that have it. */
function itemName(key: string, ...states: TurnState[]): string {
  if (key === "style") return "Style notes";
  const [kind, id] = [key.slice(0, key.indexOf(":")), keyId(key)];
  const value = states.map((state) => state[key]).find((item) => item !== undefined) as
    | { name?: string; title?: string }
    | undefined;
  const name = value?.name ?? value?.title ?? id;
  return kind === "module" ? `module ${id}` : name;
}

/**
 * Whether anything but this turn, or a turn now undone, built on a model the turn
 * created: a revision or review that names no turn, or another turn that isn't undone.
 * Undo leaves such a model in the pack.
 */
function builtOnSince(
  model: PackModel,
  record: TurnRecord,
  undone: (turnId: string) => boolean,
): boolean {
  return [...model.revisions, ...(model.reviews ?? [])].some(
    ({ turnId }) => turnId !== record.id && (!turnId || !undone(turnId)),
  );
}

/** Why undo leaves a contested item alone. */
export const contestedReason = "also changed by someone else during the turn";

/** The fields of a model that differ between two of its states. */
function changedFields(a: ModelState, b: ModelState): (keyof ModelState)[] {
  const fields = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof ModelState)[]);
  return [...fields].filter((field) => !same(a[field], b[field]));
}

/** A model's fields a ready review judges (`reviewInputs` in agent/lib/ready-review.ts). */
const reviewedFields: readonly (keyof ModelState)[] = [
  "name",
  "brief",
  "acceptance",
  "triangleBudget",
  "references",
];

/**
 * The fields that must still be as the turn left them for undo to put back `fields`.
 * Status and selection go together: ready describes one revision, so putting back
 * either one alone could leave a model ready on a revision no ready review judged. A
 * review input the turn changed also needs the status as the turn left it, so a model
 * marked ready since isn't left ready on inputs its review never saw.
 */
function guardedFields(fields: (keyof ModelState)[]): (keyof ModelState)[] {
  const guarded = new Set(fields);
  if (guarded.has("status") || guarded.has("selectedRevisionId")) {
    guarded.add("status");
    guarded.add("selectedRevisionId");
  }
  if (fields.some((field) => reviewedFields.includes(field))) guarded.add("status");
  return [...guarded];
}

/**
 * Undo puts back what the turn changed, item by item: an item still as the turn left
 * it goes back to how it was before; one changed since, by the user or another
 * conversation, is skipped, and so is one someone else wrote during the turn
 * (`contested`). A model the turn changed, rather than created, goes back field by
 * field: only the fields the turn changed, each still as the turn left it, so a
 * rename or tag made since stays and doesn't block the rest; status and selection
 * count as one, and a changed review input counts the status too (`guardedFields`).
 * Redo does the same from what the undo wrote. Models the
 * turn created are removed only when nothing built on them or placed them since;
 * `undone` names the turns whose revisions don't count, being undone themselves.
 * Changes `pack` in place and returns the record as it is now. When nothing could be
 * put back, the record stays as it was.
 */
export function restoreTurn(
  pack: Pack,
  record: TurnRecord,
  direction: "undo" | "redo",
  at: string,
  undone: (turnId: string) => boolean = () => false,
): { record: TurnRecord; applied: string[]; skipped: TurnSkip[] } {
  if (!record.after) throw new Error("This turn is still running.");
  if (direction === "undo" && record.undo) throw new Error("This turn is already undone.");
  if (direction === "redo" && !record.undo) throw new Error("This turn isn't undone.");
  const from = direction === "undo" ? record.after : record.undo!.wrote;
  const to = direction === "undo" ? record.before : record.after;
  const keys = direction === "undo" ? recordKeys(record) : record.undo!.applied;
  const current: TurnState = Object.fromEntries(keys.map((key) => [key, itemState(pack, key)]));
  const skipped: TurnSkip[] = [];
  const skip = (key: string, reason: string) =>
    skipped.push({ key, name: itemName(key, to, from, current), reason });
  const plan = new Map<string, unknown>();
  for (const key of keys) {
    if (same(current[key], to[key])) continue;
    if (direction === "undo" && record.contested?.includes(key)) {
      skip(key, contestedReason);
      continue;
    }
    const was = record.before[key] as ModelState | undefined;
    const left = record.after[key] as ModelState | undefined;
    const now = current[key] as ModelState | undefined;
    if (key.startsWith("model:") && was && left && now && from[key] && to[key]) {
      const source = from[key] as ModelState;
      const target = to[key] as ModelState;
      const fields = changedFields(was, left);
      if (fields.every((field) => same(now[field], target[field]))) continue;
      if (!guardedFields(fields).every((field) => same(now[field], source[field]))) {
        skip(key, "changed since");
        continue;
      }
      const next: Record<string, unknown> = { ...now };
      for (const field of fields)
        if (target[field] === undefined) delete next[field];
        else next[field] = target[field];
      plan.set(key, next);
    } else if (!same(current[key], from[key])) skip(key, "changed since");
    else plan.set(key, to[key]);
  }

  const removed = record.undo?.removed ?? [];
  for (const [key, value] of plan) {
    if (!key.startsWith("model:")) continue;
    const id = keyId(key);
    // Bringing a model back needs its whole record, which only an undo keeps.
    if (value !== undefined && current[key] === undefined && !removed.some((m) => m.id === id)) {
      plan.delete(key);
      skip(key, "can't be brought back");
      continue;
    }
    const model = pack.models.find((item) => item.id === id);
    if (value === undefined && model && builtOnSince(model, record, undone)) {
      plan.delete(key);
      skip(key, "changed since");
    }
  }
  const exists = (modelId: string) => {
    const key = `model:${modelId}`;
    return plan.has(key)
      ? plan.get(key) !== undefined
      : pack.models.some((model) => model.id === modelId);
  };
  // A scene put back must only use models the pack will have, and HDRIs it has.
  for (const [key, value] of plan) {
    if (!key.startsWith("scene:") || value === undefined) continue;
    const scene = value as PlaygroundScene;
    const hdri = scene.environment?.hdri?.path;
    if (scene.objects.some((object) => !exists(object.modelId))) {
      plan.delete(key);
      skip(key, "uses a model that was removed");
    } else if (hdri && !pack.hdris?.some((item) => item.path === hdri)) {
      plan.delete(key);
      skip(key, "uses an HDRI that was removed");
    }
  }
  // The pack keeps at least one scene.
  const removedScenes = [...plan].filter(([key, value]) => key.startsWith("scene:") && !value);
  const addedScenes = [...plan].filter(
    ([key, value]) => key.startsWith("scene:") && value && current[key] === undefined,
  );
  if (pack.scenes.length - removedScenes.length + addedScenes.length < 1)
    for (const [key] of removedScenes) {
      plan.delete(key);
      skip(key, "is the pack's only scene");
    }
  // A model goes only if no scene will still use it.
  const sceneAfter = (scene: PlaygroundScene) => {
    const key = `scene:${scene.id}`;
    return plan.has(key) ? (plan.get(key) as PlaygroundScene | undefined) : scene;
  };
  for (const [key, value] of plan) {
    if (!key.startsWith("model:") || value !== undefined) continue;
    const id = keyId(key);
    const user = pack.scenes
      .map(sceneAfter)
      .find((scene) => scene?.objects.some((object) => object.modelId === id));
    if (user) {
      plan.delete(key);
      skip(key, `is placed in ${user.name}`);
    }
  }

  const applied = [...plan.keys()];
  if (!applied.length) return { record, applied, skipped };
  const undo: TurnUndo = { at, applied, wrote: {}, skipped };
  for (const [key, value] of plan) applyItem(pack, key, value, record.undo, undo);
  if (direction === "redo") {
    const { undo: _undo, ...rest } = record;
    return {
      record: { ...rest, ...(skipped.length && { redoSkipped: skipped }) },
      applied,
      skipped,
    };
  }
  for (const key of applied) {
    const value = itemState(pack, key);
    if (value !== undefined) undo.wrote[key] = value;
  }
  const { redoSkipped: _redo, ...rest } = record;
  return { record: { ...rest, undo }, applied, skipped };
}

function upsert<T>(items: T[], match: (item: T) => boolean, value: T | undefined): T[] {
  const index = items.findIndex(match);
  if (value === undefined) return index < 0 ? items : items.filter((_, at) => at !== index);
  if (index < 0) return [...items, value];
  return items.map((item, at) => (at === index ? value : item));
}

/**
 * Write one item's state into the pack; undefined removes it. An undo (`undoing`)
 * keeps what a redo needs of what it removes; a redo (`undone`) puts that back.
 */
function applyItem(
  pack: Pack,
  key: string,
  value: unknown,
  undone: TurnUndo | undefined,
  undoing: TurnUndo,
): void {
  const clone = <T>(item: T) => structuredClone(item);
  if (key === "style") {
    pack.styleNotes = String(value ?? "");
    return;
  }
  const kind = key.slice(0, key.indexOf(":"));
  const id = keyId(key);
  switch (kind) {
    case "model": {
      if (value === undefined) {
        // Like deleting the model: its files stay, so old links and a redo still work.
        const model = pack.models.find((item) => item.id === id);
        if (model) (undoing.removed ??= []).push(clone(model));
        pack.models = pack.models.filter((item) => item.id !== id);
        return;
      }
      let model = pack.models.find((item) => item.id === id);
      if (!model) {
        model = clone(undone!.removed!.find((item) => item.id === id)!);
        pack.models.push(model);
      }
      const state = value as ModelState;
      model.name = state.name;
      model.brief = state.brief;
      model.tags = [...state.tags];
      // Written as it was, so a selection change can't drop ready to in progress.
      model.status = state.status;
      model.selectedRevisionId = model.revisions.some(
        (item) => item.id === state.selectedRevisionId,
      )
        ? state.selectedRevisionId
        : model.selectedRevisionId;
      for (const field of [
        "folder",
        "role",
        "collision",
        "provenance",
        "triangleBudget",
        "acceptance",
      ] as const) {
        if (state[field] === undefined) delete model[field];
        else (model as unknown as Record<string, unknown>)[field] = clone(state[field]);
      }
      model.references = clone(state.references);
      return;
    }
    case "scene": {
      const scene = value as PlaygroundScene | undefined;
      pack.scenes = upsert(pack.scenes, (item) => item.id === id, scene && clone(scene));
      if (scene) {
        // A redo brings back the links the undo took with the scene.
        if (undone?.showcaseSceneId === id && !pack.showcaseSceneId) pack.showcaseSceneId = id;
        for (const [capture, sceneId] of Object.entries(undone?.captureScenes ?? {}))
          if (sceneId === id && pack.captures.includes(capture))
            (pack.captureScenes ??= {})[capture] = id;
        return;
      }
      // As deleting the scene does: the showcase and capture links go with it.
      if (pack.showcaseSceneId === id) {
        undoing.showcaseSceneId = id;
        delete pack.showcaseSceneId;
      }
      for (const [capture, sceneId] of Object.entries(pack.captureScenes ?? {}))
        if (sceneId === id) {
          (undoing.captureScenes ??= {})[capture] = id;
          delete pack.captureScenes![capture];
        }
      return;
    }
    case "module":
      pack.modules = upsert(
        pack.modules ?? [],
        (item) => item.name === id,
        value === undefined ? undefined : clone(value as NonNullable<Pack["modules"]>[number]),
      );
      return;
    case "note":
      pack.notes = upsert(
        pack.notes ?? [],
        (item) => item.id === id,
        value === undefined ? undefined : clone(value as NonNullable<Pack["notes"]>[number]),
      );
      return;
    case "palette":
      pack.palettes = upsert(
        pack.palettes ?? [],
        (item) => item.id === id,
        value === undefined ? undefined : clone(value as NonNullable<Pack["palettes"]>[number]),
      );
      return;
    case "reference":
      pack.references = upsert(
        pack.references,
        (item) => item.id === id,
        value === undefined ? undefined : clone(value as ReferenceImage),
      );
      return;
  }
  throw new Error(`Unknown turn item: ${key}`);
}

/** One line of a turn's Changes card. */
export type TurnChange =
  | {
      kind: "model";
      key: string;
      modelId: string;
      name: string;
      /** The turn created it; removed when an undo took it out. */
      added: boolean;
      /** Version numbers before and after, when the selection changed. */
      versions?: [number | undefined, number | undefined];
      /** Statuses before and after, when it changed (or after alone for a new model). */
      status?: [PackModel["status"] | undefined, PackModel["status"]];
      /** Other fields it changed: "brief", "tags", … */
      fields: string[];
      /** The file of the revision the turn left selected, for its thumbnail. */
      path?: string;
    }
  | { kind: "scene"; key: string; sceneId: string; name: string; added: boolean; detail: string }
  | { kind: "item"; key: string; name: string; detail: string };

const modelFields = [
  "name",
  "brief",
  "tags",
  "folder",
  "role",
  "collision",
  "provenance",
  "triangleBudget",
  "acceptance",
  "references",
] as const;
const fieldNames: Record<(typeof modelFields)[number], string> = {
  name: "renamed",
  brief: "brief",
  tags: "tags",
  folder: "folder",
  role: "role",
  collision: "collision",
  provenance: "provenance",
  triangleBudget: "triangle budget",
  acceptance: "acceptance criteria",
  references: "references",
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What changed in a scene, briefly: "6 objects moved · 2 added · camera". */
export function sceneDetail(before: PlaygroundScene, after: PlaygroundScene): string {
  const parts: string[] = [];
  const old = new Map(before.objects.map((object) => [object.id, object]));
  const kept = new Set(after.objects.map((object) => object.id));
  let moved = 0;
  let restyled = 0;
  let added = 0;
  for (const object of after.objects) {
    const was = old.get(object.id);
    if (!was) added += 1;
    else if (
      !same(was.position, object.position) ||
      !same(was.rotation, object.rotation) ||
      was.scale !== object.scale
    )
      moved += 1;
    else if (!same(was, object)) restyled += 1;
  }
  const removed = before.objects.filter((object) => !kept.has(object.id)).length;
  if (moved) parts.push(`${count(moved, "object")} moved`);
  if (added) parts.push(`${added} added`);
  if (removed) parts.push(`${removed} removed`);
  if (restyled) parts.push(`${restyled} changed`);
  const settings: [string, (scene: PlaygroundScene) => unknown][] = [
    [
      "camera",
      (s) => [s.camera, s.cameraTarget, s.cameraProjection, s.cameraFov, s.cameraViewHeight],
    ],
    ["lighting", (s) => [s.lighting, s.lights, s.environment]],
    ["terrain", (s) => [s.terrain, s.water, s.ground, s.background]],
    ["effects", (s) => [s.effects, s.particles, s.postprocessing]],
    ["groups", (s) => s.groups],
    ["renamed", (s) => s.name],
  ];
  for (const [label, read] of settings) if (!same(read(before), read(after))) parts.push(label);
  return parts.join(" · ") || "changed";
}

/** The version number of a revision, 1-based, or undefined when unknown. */
function versionOf(model: PackModel | undefined, revisionId: string | null | undefined) {
  const index = model?.revisions.findIndex((item) => item.id === revisionId) ?? -1;
  return index < 0 ? undefined : index + 1;
}

/** A closed turn's changes, for its card; models first, then scenes, then the rest. */
export function turnChanges(record: TurnRecord, pack: Pack): TurnChange[] {
  const before = record.before;
  const after = record.after ?? {};
  const changes: TurnChange[] = [];
  for (const key of recordKeys(record)) {
    const was = before[key];
    const now = after[key];
    const id = key.slice(key.indexOf(":") + 1);
    if (key.startsWith("model:")) {
      const a = was as ModelState | undefined;
      const b = now as ModelState | undefined;
      if (!b) continue;
      const model =
        pack.models.find((item) => item.id === id) ??
        record.undo?.removed?.find((item) => item.id === id);
      const versions: [number | undefined, number | undefined] | undefined =
        a?.selectedRevisionId !== b.selectedRevisionId
          ? [versionOf(model, a?.selectedRevisionId), versionOf(model, b.selectedRevisionId)]
          : undefined;
      // The model as the turn left it.
      const path = model?.revisions.find((item) => item.id === b.selectedRevisionId)?.path;
      changes.push({
        kind: "model",
        key,
        modelId: id,
        name: b.name,
        added: !a,
        ...(path && { path }),
        ...(versions && { versions }),
        ...((!a || a.status !== b.status) && { status: [a?.status, b.status] as const }),
        fields: a
          ? modelFields
              .filter((field) => !same(a[field], b[field]))
              .map((field) => fieldNames[field])
          : [],
      } as TurnChange);
    } else if (key.startsWith("scene:")) {
      const a = was as PlaygroundScene | undefined;
      const b = now as PlaygroundScene | undefined;
      if (!b) continue;
      changes.push({
        kind: "scene",
        key,
        sceneId: id,
        name: b.name,
        added: !a,
        detail: a ? sceneDetail(a, b) : count(b.objects.length, "object"),
      });
    } else {
      const name = itemName(key, after, before);
      const kind = key === "style" ? "" : key.slice(0, key.indexOf(":"));
      const label =
        kind === "note"
          ? `Note: ${name}`
          : kind === "palette"
            ? `Palette ${name}`
            : kind === "reference"
              ? `Reference ${name}`
              : name;
      changes.push({
        kind: "item",
        key,
        name: label.charAt(0).toUpperCase() + label.slice(1),
        detail: was === undefined ? "added" : now === undefined ? "removed" : "updated",
      });
    }
  }
  const order = { model: 0, scene: 1, item: 2 };
  return changes.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
}

/** A closed turn as its Changes card shows it, worked out where the record is kept. */
export type TurnSummary = {
  id: string;
  startedAt: string;
  outcome?: TurnOutcome;
  undone: boolean;
  /** What the latest undo or redo left alone. */
  skipped: TurnSkip[];
  changes: TurnChange[];
};

export function turnSummary(record: TurnRecord, pack: Pack): TurnSummary {
  return {
    id: record.id,
    startedAt: record.startedAt,
    ...(record.outcome && { outcome: record.outcome }),
    undone: Boolean(record.undo),
    skipped: record.undo?.skipped ?? record.redoSkipped ?? [],
    changes: turnChanges(record, pack),
  };
}

/** A model's version change, "v3 → v5", or just "v5" when the earlier one is unknown. */
export function versionText([before, after]: [number | undefined, number | undefined]): string {
  const now = `v${after ?? "?"}`;
  return before === undefined ? now : `v${before} → ${now}`;
}

/** One change as plain words: "Golem v3 → v5, in progress", "Crystal (new)". */
export function changeText(change: TurnChange): string {
  if (change.kind === "scene")
    return `Scene ${change.name}: ${change.added ? `new, ${change.detail}` : change.detail}`;
  if (change.kind === "item") return `${change.name} ${change.detail}`;
  const parts: string[] = [];
  if (change.added) parts.push("new");
  if (change.versions && !change.added) parts.push(versionText(change.versions));
  if (change.status) parts.push(statusText(change.status[1]));
  parts.push(...change.fields);
  return `${change.name}${parts.length ? ` (${parts.join(", ")})` : ""}`;
}

export const statusText = (status: PackModel["status"]) =>
  status === "in-progress" ? "in progress" : status;

/**
 * The note the agent reads on its next turn after the user undid or redid one of its
 * turns: what went back, and what stayed because it changed since.
 */
export function restoreNote(
  record: TurnRecord,
  direction: "undo" | "redo",
  applied: readonly string[],
  skipped: readonly TurnSkip[],
  pack: Pack,
): string {
  const changes = turnChanges(record, pack);
  const names = (keys: readonly string[]) =>
    keys
      .map((key) => {
        const change = changes.find((item) => item.key === key);
        return change ? changeText(change) : itemName(key, record.after ?? {}, record.before);
      })
      .join("; ");
  const when = record.startedAt.slice(0, 16).replace("T", " ");
  const lines = [
    direction === "undo"
      ? `(Note from CatKit) The user undid your turn from ${when} UTC. That turn's changes to these items were taken back, so each is as it was before the turn: ${names(applied) || "nothing"}.`
      : `(Note from CatKit) The user redid your turn from ${when} UTC after undoing it. That turn's changes to these items are back: ${names(applied) || "nothing"}.`,
  ];
  if (skipped.length)
    lines.push(
      `Left as they are: ${skipped.map((item) => `${item.name} (${item.reason})`).join("; ")}.`,
    );
  lines.push("Check pack_context before building on that turn's work.");
  return lines.join(" ");
}

/**
 * What a turn's model steps cost, from the thread's recent usage: billed dollars, or
 * for plan-billed models the same use at API prices (`estimate`). Undefined when the
 * usage is no longer kept or can't be priced.
 */
export function turnSpend(
  turnId: string,
  usageByTurn: readonly ThreadTurnUsage[] | undefined,
): { usd: number; estimate: boolean } | undefined {
  const steps = (usageByTurn ?? [])
    .filter((item) => item.catkitTurnId === turnId)
    .flatMap((item) => item.steps);
  if (!steps.length) return undefined;
  let usd = 0;
  let estimate = false;
  for (const step of steps) {
    const billed = step.costUsd ?? stepCostUsd(step.modelId, step);
    const cost = billed ?? apiCostUsd(step.modelId, step);
    if (cost === undefined) return undefined;
    if (billed === undefined) estimate = true;
    usd += cost;
  }
  return { usd, estimate };
}
