import { getPack, scanPacks } from "../main/store.ts";
import { CatkitError } from "../shared/errors.ts";
import { nearest } from "../shared/nearest.ts";
import type { Pack } from "../shared/pack.ts";

interface Named {
  id: string;
  name: string;
  folder?: string | undefined;
}

/** The collection each input field names an item of. Lists of IDs use the same names. */
const collections: Record<string, { kind: string; items(pack: Pack): Named[] }> = {
  model: { kind: "model", items: (pack) => pack.models },
  scene: { kind: "scene", items: (pack) => pack.scenes },
  palette: { kind: "palette", items: (pack) => pack.palettes ?? [] },
  reference: {
    kind: "reference",
    items: (pack) => [...pack.references, ...pack.models.flatMap((model) => model.references)],
  },
  document: { kind: "document", items: (pack) => pack.documents ?? [] },
};
const fields: Record<string, keyof typeof collections> = {
  model: "model",
  models: "model",
  onto: "model",
  modelId: "model",
  modelIds: "model",
  only: "model",
  sceneId: "scene",
  showcaseSceneId: "scene",
  paletteId: "palette",
  paletteIds: "palette",
  referenceId: "reference",
  referenceIds: "reference",
  documentId: "document",
};

// One letter can be written as one character or as several, depending on where it was typed.
const plain = (name: string) => name.normalize().toLocaleLowerCase();
const same = (a: string, b: string) => plain(a) === plain(b);
const fullName = ({ folder, name }: Named) => (folder ? `${folder}/${name}` : name);

/**
 * One item by ID, name, folder and name, or the first characters of its ID, in that order.
 * A name that is only close is suggested, never used: the caller would change the wrong item
 * and hear that it worked. Exported file names don't count either, as many names share one.
 */
export function findNamed<T extends Named>(wanted: string, items: T[], kind: string): T {
  const slash = wanted.lastIndexOf("/");
  const [folder, leaf] = [wanted.slice(0, Math.max(slash, 0)), wanted.slice(slash + 1)];
  const inFolder = (item: T) =>
    slash > 0 &&
    same(item.name, leaf) &&
    (same(item.folder ?? "", folder) || plain(item.folder ?? "").endsWith(`/${plain(folder)}`));
  const rules: ((item: T) => boolean)[] = [
    (item) => item.id === wanted,
    (item) => same(item.name, wanted),
    inFolder,
    (item) => /^[0-9a-f-]{4,}$/.test(wanted) && item.id.startsWith(wanted),
  ];
  const shown = (item: T) => ({ id: item.id, name: fullName(item) });
  for (const rule of rules) {
    const found = items.filter(rule);
    if (found.length === 1) return found[0]!;
    if (found.length)
      throw new CatkitError(
        "ambiguous",
        `${found.length} ${kind}s are called ${JSON.stringify(wanted)}.`,
        "Use the ID, or for a model its folder and name, such as props/Barrel.",
        { candidates: found.slice(0, 5).map(shown) },
      );
  }
  const candidates = nearest(wanted, items, fullName).map(shown);
  throw new CatkitError(
    "not_found",
    `No ${kind} ${JSON.stringify(wanted)}${candidates.length ? `. Nearest: ${candidates.map((item) => item.name).join(", ")}` : `: there are no ${kind}s yet`}.`,
    candidates.length ? "Use one of the candidates' names or IDs." : undefined,
    { candidates },
  );
}

export function findPack(wanted: string) {
  const { packs, unreadable } = scanPacks();
  try {
    return findNamed(wanted, packs, "pack");
  } catch (error) {
    if (!(error instanceof CatkitError) || error.code !== "not_found" || !unreadable.length)
      throw error;
    const { error: cause } = unreadable.find(({ id }) => id === wanted) ?? {};
    if (cause) throw new CatkitError(cause.code, cause.message, cause.next, cause.details);
    // Its name is in the file that can't be read, so it may be the one that was meant.
    const count = unreadable.length === 1 ? "1 pack" : `${unreadable.length} packs`;
    throw new CatkitError(
      "not_found",
      `${error.message} ${count} in this library can't be read, and may be it.`,
      `${error.next ? `${error.next} ` : ""}list_packs says what is wrong with each unreadable one.`,
      error.details,
    );
  }
}

/**
 * Replaces the names in an operation's input by IDs, in nested lists too, before the
 * tools check for UUIDs. With `fromPackId`, the items named are that pack's.
 */
export function resolveNames(input: Record<string, unknown>): Record<string, unknown> {
  const packs: Record<string, string> = {};
  for (const key of ["packId", "fromPackId"])
    if (typeof input[key] === "string" && input[key]) packs[key] = findPack(input[key]).id;
  const source = packs.fromPackId ?? packs.packId;
  if (!source) return { ...input, ...packs };
  let pack: Pack | undefined;
  const resolve = (value: unknown, field?: keyof typeof collections): unknown => {
    if (typeof value === "string") {
      if (!field || !value) return value;
      pack ??= getPack(source);
      const { kind, items } = collections[field]!;
      return findNamed(value, items(pack), kind).id;
    }
    if (Array.isArray(value)) return value.map((item) => resolve(item, field));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === "legend" && item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).map(([symbol, value]) => [symbol, resolve(value, "model")]),
            )
          : resolve(item, fields[key]),
      ]),
    );
  };
  // Beside the operation's own fields, `model` is a provider's, such as Tripo's.
  const { model, ...rest } = input;
  return {
    ...(resolve(rest) as Record<string, unknown>),
    ...packs,
    ...(model !== undefined && { model }),
  };
}
