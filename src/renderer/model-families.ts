/**
 * Groups things named after models into families, such as the six colourways of a
 * chess set: "White Rook" is the White family's Rook. The review board, the tray
 * and the scene's object list share these rules.
 */

export type FamilyRow<T> = {
  /** Shared name part, such as "White" for "White Rook"; null for an ungrouped list. */
  family: string | null;
  items: { item: T; label: string }[];
};

export type FamilyGrid<T> = {
  /** Column labels, such as Pawn, Rook, Knight, in the order they first appear. */
  kinds: string[];
  /** One row per family; a family without a kind has a null cell there. */
  rows: { family: string; cells: Array<T | null> }[];
};

type Split = { family: string; label: string };

// "Chess Pawn - Neon": the variant after a spaced dash is the family, or "Chess Set - Neon":
// the shared base is, with the variants as labels.
const dashed = (name: string) => /^(.+?)\s+[-–—]\s+(.+)$/.exec(name.trim());
const splits: ((name: string) => Split | undefined)[] = [
  (name) => {
    const match = dashed(name);
    return match ? { family: match[2]!, label: match[1]! } : undefined;
  },
  (name) => {
    const match = dashed(name);
    return match ? { family: match[1]!, label: match[2]! } : undefined;
  },
  // "Pastel Pink Pawn": everything before the last word names the family.
  (name) => {
    const words = name.trim().split(/\s+/);
    return words.length > 1
      ? { family: words.slice(0, -1).join(" "), label: words.at(-1)! }
      : undefined;
  },
];

/**
 * Rows by family when every name splits the same way into one shared family, or
 * into several averaging two or more items each; otherwise one ungrouped row.
 */
export function familyRows<T>(items: readonly T[], name: (item: T) => string): FamilyRow<T>[] {
  for (const split of splits) {
    const parts = items.map((item) => split(name(item)));
    if (parts.some((part) => !part)) continue;
    const rows = new Map<string, FamilyRow<T>>();
    for (const [index, part] of parts.entries()) {
      const key = part!.family.toLocaleLowerCase();
      const row = rows.get(key) ?? { family: part!.family, items: [] };
      row.items.push({ item: items[index]!, label: part!.label });
      rows.set(key, row);
    }
    if (rows.size * 2 <= items.length) return [...rows.values()];
  }
  return [{ family: null, items: items.map((item) => ({ item, label: name(item) })) }];
}

/**
 * A family × kind table when the families share a small set of kinds, each at most
 * once per family, and most families have most kinds; otherwise null.
 */
export function familyGrid<T>(rows: readonly FamilyRow<T>[], maxKinds = 8): FamilyGrid<T> | null {
  if (rows.length < 2 || rows.some((row) => row.family === null)) return null;
  const kinds: string[] = [];
  const keyOf = (label: string) => label.toLocaleLowerCase();
  for (const row of rows) {
    const seen = new Set<string>();
    for (const { label } of row.items) {
      const key = keyOf(label);
      if (seen.has(key)) return null;
      seen.add(key);
      if (!kinds.some((kind) => keyOf(kind) === key)) kinds.push(label);
    }
  }
  if (kinds.length > maxKinds) return null;
  const filled = rows.reduce((sum, row) => sum + row.items.length, 0);
  if (filled * 4 < rows.length * kinds.length * 3) return null;
  return {
    kinds,
    rows: rows.map((row) => ({
      family: row.family!,
      cells: kinds.map(
        (kind) => row.items.find(({ label }) => keyOf(label) === keyOf(kind))?.item ?? null,
      ),
    })),
  };
}
