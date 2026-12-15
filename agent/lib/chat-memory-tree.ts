/** UniiChat's age-weighted binary tree. All limits include UTF-8 framing bytes. */
export type MemoryRef = [level: number, index: number];
export type MemoryNode = { l: number; i: number; text: string; size: number };
export const summaryBytes = 512;
export const viewLimits = { high: 128_000, low: 64_000 };
export const nodeKey = ([l, i]: MemoryRef) => `${l}:${i}`;
export const bytes = (text: string) => Buffer.byteLength(text, "utf8");
export const nodeLine = (node: MemoryNode) =>
  `${node.i * 2 ** node.l}+${2 ** node.l}|${node.text.replace(/\s*\n\s*/g, " ")}\n`;

export function utf8Pages(text: string, limit: number): string[] {
  const pages: string[] = [];
  let page = "";
  let size = 0;
  for (const char of text) {
    const next = bytes(char);
    if (size + next > limit) {
      pages.push(page);
      page = "";
      size = 0;
    }
    page += char;
    size += next;
  }
  if (page || !pages.length) pages.push(page);
  return pages;
}

export function renderView(view: MemoryRef[], nodes: ReadonlyMap<string, MemoryNode>): string {
  return `<chat>\n${view.map((ref) => nodeLine(requiredNode(nodes, ref))).join("")}</chat>`;
}

export function requiredNode(nodes: ReadonlyMap<string, MemoryNode>, ref: MemoryRef): MemoryNode {
  const node = nodes.get(nodeKey(ref));
  if (!node) throw new Error(`Chat memory is missing summary ${nodeKey(ref)}.`);
  return node;
}

/** Keep a batch active across restarts when some parents have not been built yet. */
export function shrinkView(
  source: MemoryRef[],
  nodes: ReadonlyMap<string, MemoryNode>,
  total: number,
  batching = false,
  limits = viewLimits,
): { view: MemoryRef[]; batching: boolean } {
  const view = [...source];
  let size = bytes(renderView(view, nodes));
  batching ||= size > limits.high;
  while (batching && size > limits.low) {
    let best = -1;
    let due = -Infinity;
    for (let p = 0; p + 1 < view.length; p++) {
      const [l, i] = view[p]!;
      const next = view[p + 1]!;
      if (i % 2 || next[0] !== l || next[1] !== i + 1) continue;
      const parent = nodes.get(nodeKey([l + 1, i / 2]));
      if (!parent) continue;
      // Age from the pair's LAST message, never its first.
      const age = (total - ((i + 2) * 2 ** l - 1)) / 2 ** l;
      if (age > due) {
        best = p;
        due = age;
      }
    }
    if (best < 0) break;
    const [l, i] = view[best]!;
    const parent: MemoryRef = [l + 1, i / 2];
    size +=
      bytes(nodeLine(requiredNode(nodes, parent))) -
      bytes(nodeLine(requiredNode(nodes, view[best]!))) -
      bytes(nodeLine(requiredNode(nodes, view[best + 1]!)));
    view.splice(best, 2, parent);
  }
  return { view, batching: batching && size > limits.low };
}

export function checkRange(id: number, n: number): MemoryRef {
  if (
    !Number.isSafeInteger(id) ||
    id < 0 ||
    !Number.isSafeInteger(n) ||
    n < 1 ||
    !Number.isInteger(Math.log2(n)) ||
    id % n !== 0 ||
    !Number.isSafeInteger(id + n)
  )
    throw new Error("Use an aligned chat range: n is a power of two and id is a multiple of n.");
  return [Math.log2(n), id / n];
}
