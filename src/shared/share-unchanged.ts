const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const idOf = (value: unknown): unknown => (isObject(value) ? value.id : undefined);

function shareArray(previous: unknown[], next: unknown[]): unknown[] {
  // Items with ids are matched by id, so removing a model keeps the ones after it.
  let byId: Map<unknown, unknown> | undefined;
  const counterpart = (item: unknown, index: number) => {
    const id = idOf(item);
    if (id === undefined || idOf(previous[index]) === id) return previous[index];
    byId ??= new Map(previous.map((entry) => [idOf(entry), entry]));
    return byId.get(id);
  };
  let same = previous.length === next.length;
  const result = next.map((item, index) => {
    const before = counterpart(item, index);
    const shared = shareUnchanged(before, item);
    if (shared !== previous[index]) same = false;
    return shared;
  });
  return same ? previous : result;
}

/**
 * `next`, reusing every part of `previous` that is equal to it, and `previous` itself when
 * nothing differs. A read of a pack is all new objects; with this, what didn't change
 * keeps its identity, so memoised work on it stays valid and an unchanged read renders
 * nothing. For JSON-like data; neither argument is changed.
 */
export function shareUnchanged<T>(previous: T, next: T): T;
export function shareUnchanged(previous: unknown, next: unknown): unknown {
  if (previous === next || !isObject(previous) || !isObject(next)) return next;
  if (Array.isArray(previous) || Array.isArray(next))
    return Array.isArray(previous) && Array.isArray(next) ? shareArray(previous, next) : next;
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(previous).length;
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const shared = shareUnchanged(previous[key], next[key]);
    // A key missing from `previous` differs even when its value is undefined.
    if (shared !== previous[key] || !(key in previous)) same = false;
    result[key] = shared;
  }
  return same ? previous : result;
}
