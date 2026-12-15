import type { ChatMemoryStore } from "./chat-memory-store.ts";
import {
  bytes,
  nodeKey,
  nodeLine,
  renderView,
  shrinkView,
  summaryBytes,
  viewLimits,
  type MemoryRef,
} from "./chat-memory-tree.ts";

/** Only durable summaries advance the saved view. Pending archive previews never do. */
export function advanceMemoryView(store: ChatMemoryStore): void {
  while (store.nodes.has(nodeKey([0, store.view.count]))) {
    store.summaryView.view.push([0, store.view.count]);
    store.view.view.push([0, store.view.count++]);
    store.summaryView.count = store.view.count;
  }
  const shrunk = shrinkView(store.view.view, store.nodes, store.view.count, store.view.batching);
  const merged = shrunk.view.length < store.view.view.length;
  store.view = { ...store.view, ...shrunk };
  store.summaryView = {
    ...store.summaryView,
    ...shrinkView(
      store.summaryView.view,
      store.nodes,
      store.summaryView.count,
      store.summaryView.batching || merged,
      { high: 32_000, low: 16_000 },
    ),
  };
  store.saveView();
}

/** Read immediately, including the unsummarized tail, without calling a model. */
export function readMemoryView(store: ChatMemoryStore, count = store.entries.length): string {
  if (!Number.isSafeInteger(count) || count < 0 || count > store.entries.length)
    throw new Error("Invalid chat memory boundary.");
  let view: MemoryRef[] = [];
  const prefix = (ref: MemoryRef) => {
    const [l, i] = ref;
    if (i * 2 ** l >= count) return;
    if ((i + 1) * 2 ** l <= count) view.push(ref);
    else {
      prefix([l - 1, i * 2]);
      prefix([l - 1, i * 2 + 1]);
    }
  };
  // A background worker may have advanced beyond a replayed turn's boundary.
  for (const ref of store.view.view) prefix(ref);
  for (let i = store.view.count; i < count; i++) view.push([0, i]);
  const nodes = new Map(store.nodes);
  for (const ref of view) nodes.set(nodeKey(ref), store.node(ref));
  view = shrinkView(view, nodes, count, store.view.batching).view;
  let size = bytes(renderView(view, nodes));

  // Prefer full originals. If necessary, shorten tool payloads before user orders.
  // These are explicitly labelled excerpts, not fabricated or saved summaries.
  const pending = view.filter(([l, i]) => l === 0 && !store.nodes.has(nodeKey([l, i])));
  pending.sort((a, b) => {
    const priority = ([, i]: MemoryRef) =>
      ["tool", "echo"].includes(store.entries[i]!.kind) ? 0 : 1;
    return priority(a) - priority(b);
  });
  for (const ref of pending) {
    if (size <= viewLimits.high) break;
    const before = nodes.get(nodeKey(ref))!;
    const after = store.node(ref, summaryBytes);
    nodes.set(nodeKey(ref), after);
    size += bytes(nodeLine(after)) - bytes(nodeLine(before));
  }
  if (size > viewLimits.high) {
    // Even a provider outage must not block chat. Large unsummarized ranges remain
    // reachable through zoom; the journal still holds every original and image.
    const stack: MemoryRef[] = [];
    for (const ref of view) {
      stack.push(ref);
      while (stack.length > 1) {
        const [l, i] = stack.at(-2)!;
        const [nextLevel, nextIndex] = stack.at(-1)!;
        if (i % 2 || nextLevel !== l || nextIndex !== i + 1) break;
        const parent: MemoryRef = [l + 1, i / 2];
        nodes.set(nodeKey(parent), store.node(parent));
        stack.splice(-2, 2, parent);
      }
    }
    view = shrinkView(view, nodes, count).view;
  }
  const text = renderView(view, nodes);
  if (bytes(text) > viewLimits.high) throw new Error("Chat memory exceeded its view budget.");
  return text;
}
