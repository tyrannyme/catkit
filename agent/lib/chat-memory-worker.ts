import { memoryEntryText, tryChatSummaryLock, withChatMemory } from "./chat-memory-store.ts";
import { summarizeWithinBudget, type Summarize } from "./chat-memory-summary.ts";
import { renderView, requiredNode, type MemoryRef } from "./chat-memory-tree.ts";
import { advanceMemoryView } from "./chat-memory-view.ts";

const running = new Map<string, Promise<void>>();

/** Model calls run outside the archive mutex. Concurrent turns can append and zoom. */
async function drain(directory: string, summarize: Summarize): Promise<void> {
  const release = tryChatSummaryLock(directory);
  if (!release) return; // Another process is already draining this archive.
  try {
    while (true) {
      const batch = await withChatMemory(directory, (store) => {
        advanceMemoryView(store);
        const jobs: { ref: MemoryRef; input: string; context: string }[] = [];
        for (const ref of store.work()) {
          const [l, i] = ref;
          if (l === 0 && i >= store.view.count + 8) continue;
          const end = (i + 1) * 2 ** l;
          const context = store.summaryView.view.filter(
            ([level, index]) => (index + 1) * 2 ** level <= (l === 0 ? i : end),
          );
          const input =
            l === 0
              ? memoryEntryText(store.entries[i]!)
              : `${requiredNode(store.nodes, [l - 1, i * 2]).text}\n${requiredNode(store.nodes, [l - 1, i * 2 + 1]).text}`;
          jobs.push({ ref, input, context: renderView(context, store.nodes) });
          if (jobs.length === 8) break;
        }
        return jobs;
      });
      if (!batch.length) return;
      const results = await Promise.allSettled(
        batch.map(async ({ ref, input, context }) => {
          const text = await summarizeWithinBudget(input, context, summarize);
          await withChatMemory(directory, (store) => {
            store.saveNode(ref, text);
            advanceMemoryView(store);
          });
        }),
      );
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    }
  } finally {
    release();
  }
}

/** Start once per thread, retry unfinished journal work on the next event or turn. */
export function summarizeChatMemory(
  directory: string,
  summarize: Summarize,
  onError: (cause: unknown) => void = (cause) =>
    console.warn(
      "[catkit] Background chat summaries will retry; originals remain available:",
      cause,
    ),
): Promise<void> {
  const active = running.get(directory);
  if (active) return active;
  const task = drain(directory, summarize);
  running.set(directory, task);
  void task.then(
    () => {
      running.delete(directory);
    },
    (cause) => {
      running.delete(directory);
      onError(cause);
    },
  );
  return task;
}
