/**
 * Folds a problem that repeats across models into one group, so twelve copies of the
 * same warning show once with the twelve models it applies to.
 */

export type IssueGroup<I> = {
  key: string;
  /** Every issue in the group, one or more per owner. */
  issues: I[];
  /** The models it applies to, in first-seen order. */
  owners: string[];
};

/**
 * Groups issues that share a key across at least `minOwners` owners, largest first.
 * Issues without a key, or whose key only one owner has, stay in `rest` in order.
 */
export function groupIssues<I>(
  issues: readonly I[],
  keyOf: (issue: I) => string | null,
  ownerOf: (issue: I) => string,
  minOwners = 2,
): { shared: IssueGroup<I>[]; rest: I[] } {
  const groups = new Map<string, IssueGroup<I>>();
  for (const issue of issues) {
    const key = keyOf(issue);
    if (key === null) continue;
    const group = groups.get(key) ?? { key, issues: [], owners: [] };
    group.issues.push(issue);
    const owner = ownerOf(issue);
    if (!group.owners.includes(owner)) group.owners.push(owner);
    groups.set(key, group);
  }
  const shared = [...groups.values()]
    .filter((group) => group.owners.length >= minOwners)
    .sort((a, b) => b.owners.length - a.owners.length);
  const grouped = new Set(shared.flatMap((group) => group.issues));
  return { shared, rest: issues.filter((issue) => !grouped.has(issue)) };
}
