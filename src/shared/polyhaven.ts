/** A Poly Haven (polyhaven.com, CC0) asset a revision used: kept as its provenance. */
export interface PolyHavenUse {
  id: string;
  name: string;
  type: "textures" | "hdris" | "models";
  url: string;
  authors: string[];
  license: "CC0-1.0";
  resolution: string;
}

/** The uses of a refinement: the parent's, then the ones the new job reported, by id. */
export function mergePolyHavenUses(
  parent: readonly PolyHavenUse[] | undefined,
  reported: readonly PolyHavenUse[] | undefined,
): PolyHavenUse[] {
  const byId = new Map<string, PolyHavenUse>();
  for (const use of [...(parent ?? []), ...(reported ?? [])])
    byId.set(`${use.type}:${use.id}`, use);
  return [...byId.values()];
}

/** One line for the version panel: "Poly Haven (CC0): Wood Planks by Amal Kumar, …". */
export function polyHavenSummary(uses: readonly PolyHavenUse[]): string {
  return `Poly Haven (CC0): ${uses
    .map((use) => `${use.name}${use.authors.length ? ` by ${use.authors.join(", ")}` : ""}`)
    .join("; ")}`;
}
