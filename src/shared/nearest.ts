/** Edits that turn one text into the other, for "did you mean". */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1)
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length]!;
}

/** The names closest to what was asked for, at most five. */
export function nearest<T>(wanted: string, items: T[], name: (item: T) => string): T[] {
  const text = wanted.toLocaleLowerCase();
  const score = (item: T) => {
    const candidate = name(item).toLocaleLowerCase();
    const contained = candidate.includes(text) || text.includes(candidate);
    return (
      distance(text, candidate) / Math.max(text.length, candidate.length) - (contained ? 1 : 0)
    );
  };
  return items
    .map((item) => ({ item, score: score(item) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, 5)
    .map(({ item }) => item);
}
