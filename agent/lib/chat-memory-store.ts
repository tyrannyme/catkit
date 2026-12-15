import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { changeFilesIn } from "../../src/main/store.ts";
import { holds, writeWhole } from "../../src/main/whole-file.ts";
import { contextPacks, messageContext, visibleChatText } from "../../src/shared/chat-message.ts";
import {
  bytes,
  checkRange,
  nodeKey,
  utf8Pages,
  type MemoryNode,
  type MemoryRef,
} from "./chat-memory-tree.ts";

export type MemoryImage = { file: string; mediaType: string };
export type MemoryEntry = {
  i: number;
  kind: "user" | "assistant" | "tool" | "echo" | "note";
  text: string;
  size: number;
  date: string;
  key: string;
  turn: string;
  images?: MemoryImage[];
};
export type MemoryView = { count: number; view: MemoryRef[]; batching: boolean };
/** Exact archive text used by the compactor and temporary recall views. */
export function memoryEntryText(entry: MemoryEntry): string {
  return `${entry.kind}: ${entry.kind === "user" ? visibleChatText(entry.text) : entry.text}${entry.images?.length ? " [images attached; zoom to view]" : ""}`;
}

const emptyView = (): MemoryView => ({ count: 0, view: [], batching: false });

/** A cache of journal offsets, not the source of truth. Refreshed under the disk lock. */
export class ChatMemoryStore {
  readonly directory: string;
  readonly entries: MemoryEntry[] = [];
  readonly nodes = new Map<string, MemoryNode>();
  readonly ready = new Map<string, MemoryRef>();
  readonly parents = new Map<string, MemoryRef>();
  readonly turnStarts = new Map<string, number>();
  readonly grants = new Map<string, string>();
  readonly keys = new Set<string>();
  readonly offsets = new Map<string, number>();
  view = emptyView();
  summaryView = emptyView();

  constructor(directory: string) {
    this.directory = directory;
  }

  /** Journal bytes read into memory, which the store cache budgets. */
  get journalBytes(): number {
    let total = 0;
    for (const size of this.offsets.values()) total += size;
    return total;
  }

  refresh(): void {
    for (const kind of ["main", "tree"] as const) {
      const directory = path.join(this.directory, kind);
      if (!fs.existsSync(directory)) continue;
      for (const file of fs
        .readdirSync(directory)
        .filter((file) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file))
        .sort()) {
        const target = path.join(directory, file);
        const offset = this.offsets.get(target) ?? 0;
        const size = fs.statSync(target).size;
        if (size < offset) throw new Error("Chat memory journal was replaced while in use.");
        if (size === offset) continue;
        const buffer = Buffer.alloc(size - offset);
        const fd = fs.openSync(target, "r");
        try {
          fs.readSync(fd, buffer, 0, buffer.length, offset);
        } finally {
          fs.closeSync(fd);
        }
        if (buffer.at(-1) !== 10)
          throw new Error(
            `Incomplete chat memory write in ${target}. Restore this file from backup before continuing.`,
          );
        for (const line of buffer.toString("utf8").trimEnd().split("\n")) {
          if (kind === "main") this.acceptEntry(JSON.parse(line) as MemoryEntry);
          else this.acceptNode(JSON.parse(line) as MemoryNode);
        }
        this.offsets.set(target, size);
      }
    }
    const target = path.join(this.directory, "view.json");
    const saved: MemoryView & { summary?: MemoryView } = fs.existsSync(target)
      ? JSON.parse(fs.readFileSync(target, "utf8"))
      : emptyView();
    this.view = { count: saved.count, view: saved.view, batching: saved.batching };
    this.summaryView = saved.summary ?? { ...this.view, view: [...this.view.view] };
    let count = 0;
    for (const ref of this.view.view) {
      const [l, i] = ref;
      if (i * 2 ** l !== count) throw new Error("Chat memory view has a gap or overlap.");
      if (!this.nodes.has(nodeKey(ref))) throw new Error("Chat memory view is missing a summary.");
      count += 2 ** l;
    }
    if (count !== this.view.count || count > this.entries.length)
      throw new Error("Invalid chat memory view checkpoint.");
  }

  private journal(kind: "main" | "tree", record: MemoryEntry | MemoryNode): void {
    const directory = path.join(this.directory, kind);
    const target = path.join(directory, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    const line = `${JSON.stringify(record)}\n`;
    changeFilesIn(directory, () => {
      fs.mkdirSync(directory, { recursive: true });
      const size = fs.statSync(target, { throwIfNoEntry: false })?.size ?? 0;
      try {
        fs.appendFileSync(target, line, { flush: true });
      } catch (cause) {
        // Half a line, as on a full disk, would end the conversation's memory.
        if (fs.existsSync(target)) fs.truncateSync(target, size);
        throw cause;
      }
    });
    this.offsets.set(target, (this.offsets.get(target) ?? 0) + bytes(line));
  }

  private acceptEntry(entry: MemoryEntry): void {
    if (entry.i !== this.entries.length || this.keys.has(entry.key))
      throw new Error("Invalid chat memory message sequence.");
    this.entries.push(entry);
    this.keys.add(entry.key);
    if (!this.turnStarts.has(entry.turn)) this.turnStarts.set(entry.turn, entry.i);
    if (entry.kind === "user") {
      for (const pack of contextPacks(messageContext(entry.text))) {
        this.grants.delete(pack.packId);
        this.grants.set(pack.packId, entry.text);
      }
      while (this.grants.size > 24) this.grants.delete(this.grants.keys().next().value!);
    }
    const ref: MemoryRef = [0, entry.i];
    if (!this.nodes.has(nodeKey(ref))) this.ready.set(nodeKey(ref), ref);
  }

  private acceptNode(node: MemoryNode): void {
    const key = nodeKey([node.l, node.i]);
    this.nodes.set(key, node);
    this.ready.delete(key);
    this.parents.delete(key);
    const sibling = node.i % 2 ? node.i - 1 : node.i + 1;
    const parent: MemoryRef = [node.l + 1, Math.floor(node.i / 2)];
    if (this.nodes.has(nodeKey([node.l, sibling])) && !this.nodes.has(nodeKey(parent)))
      this.parents.set(nodeKey(parent), parent);
  }

  *work(): Iterable<MemoryRef> {
    // Build parents promptly so compactor context cannot grow behind a backlog of leaves.
    yield* this.parents.values();
    yield* this.ready.values();
  }

  append(input: Omit<MemoryEntry, "i" | "size">): void {
    // Tool text follows the recipe's head/tail cap. Other text is split losslessly.
    const text =
      input.kind === "echo" && input.text.length > 30_000
        ? `${input.text.slice(0, 14_980)}\n[…tool output clipped…]\n${input.text.slice(-14_980)}`
        : input.text;
    for (const [page, part] of utf8Pages(text, 30_000).entries()) {
      const key = `${input.key}:${page}`;
      if (this.keys.has(key)) continue;
      const entry: MemoryEntry = {
        ...input,
        key,
        text: part,
        i: this.entries.length,
        size: bytes(part),
      };
      if (page > 0) delete entry.images;
      this.journal("main", entry);
      this.acceptEntry(entry);
    }
  }

  saveNode(ref: MemoryRef, text: string): void {
    if (this.nodes.has(nodeKey(ref))) return;
    const node = { l: ref[0], i: ref[1], text, size: bytes(text) };
    this.journal("tree", node);
    this.acceptNode(node);
  }

  saveView(): void {
    const view = JSON.stringify({ ...this.view, summary: this.summaryView });
    changeFilesIn(this.directory, () =>
      writeWhole(path.join(this.directory, "view.json"), view, { flush: true }),
    );
  }

  /** Keep pixels out of JSON text and summaries; zoom returns them as vision input. */
  archiveValue(value: unknown): { text: string; images: MemoryImage[] } {
    const images: MemoryImage[] = [];
    const directory = this.directory;
    const text =
      JSON.stringify(value, function (key, item: unknown) {
        if (typeof item !== "string") return item;
        const data = /^data:(image\/[\w.+-]+);base64,([\s\S]+)$/.exec(item);
        const base64 =
          data?.[2] ??
          (key === "base64" ||
          ((key === "data" || key === "image") && this.mediaType?.startsWith("image/"))
            ? item
            : undefined);
        if (!base64 || !/^[A-Za-z0-9+/=\s]+$/.test(base64)) return item;
        const mediaType = data?.[1] ?? this.mediaType ?? "image/png";
        const buffer = Buffer.from(base64, "base64");
        const hash = createHash("sha256").update(buffer).digest("hex");
        const file = `${hash}.bin`;
        const target = path.join(directory, "images", file);
        if (!holds(target, buffer))
          changeFilesIn(directory, () => writeWhole(target, buffer, { flush: true }));
        if (!images.some((image) => image.file === file)) images.push({ file, mediaType });
        return `[image ${file}]`;
      }) ?? "null";
    return { text, images };
  }

  /** Missing summaries are navigable archive references, never persisted as summaries. */
  node(ref: MemoryRef, excerptBytes = Infinity): MemoryNode {
    const saved = this.nodes.get(nodeKey(ref));
    if (saved) return saved;
    const [l, i] = ref;
    const id = i * 2 ** l;
    if (id + 2 ** l > this.entries.length) throw new Error("That chat range does not exist.");
    let text =
      l === 0
        ? memoryEntryText(this.entries[id]!)
        : `[Summary pending for archived messages ${id}–${id + 2 ** l - 1}; zoom this range to read its children.]`;
    if (l === 0 && bytes(text) > excerptBytes) {
      const marker = " [Excerpt; summary pending. Zoom for the complete original.]";
      text = utf8Pages(text, Math.max(1, excerptBytes - bytes(marker)))[0] + marker;
    }
    return { l, i, text, size: bytes(text) };
  }

  zoom(id: number, n: number, page = 0) {
    const [l, i] = checkRange(id, n);
    if (id + n > this.entries.length) throw new Error("That chat range does not exist.");
    if (n > 1)
      return {
        lines: [this.node([l - 1, i * 2], 512), this.node([l - 1, i * 2 + 1], 512)],
      };
    const entry = this.entries[id]!;
    const pages = utf8Pages(entry.text, 12_000);
    if (!Number.isInteger(page) || page < 0 || page >= pages.length)
      throw new Error("That message page does not exist.");
    const images =
      page === 0
        ? (entry.images ?? []).map((image) => {
            if (!/^[a-f0-9]{64}\.bin$/.test(image.file))
              throw new Error("Invalid chat image reference.");
            return {
              mediaType: image.mediaType,
              base64: fs
                .readFileSync(path.join(this.directory, "images", image.file))
                .toString("base64"),
            };
          })
        : [];
    return { id, kind: entry.kind, text: pages[page], page, pages: pages.length, images };
  }
}

/**
 * The newest user entry whose text `accept` takes. It reads the journal without the writer
 * lock, which is safe because the journal only appends and a partial last line is skipped.
 */
export function latestUserMessage(
  directory: string,
  accept: (entry: MemoryEntry) => boolean,
): MemoryEntry | undefined {
  const main = path.join(directory, "main");
  let files: string[];
  try {
    files = fs
      .readdirSync(main)
      .filter((file) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file))
      .sort()
      .reverse();
  } catch {
    return undefined;
  }
  for (const file of files) {
    const lines = fs.readFileSync(path.join(main, file), "utf8").split("\n");
    for (let index = lines.length - 1; index >= 0; index--) {
      let entry: MemoryEntry;
      try {
        entry = JSON.parse(lines[index]!) as MemoryEntry;
      } catch {
        continue;
      }
      if (entry.kind === "user" && entry.key.endsWith(":0") && accept(entry)) return entry;
    }
  }
  return undefined;
}

/** Least recently used last; see withChatMemory. */
const stores = new Map<string, ChatMemoryStore>();
/**
 * Stores kept parsed between calls. Every tool call and message of a conversation
 * refreshes its store, so a dozen conversations cycling through eight first-in
 * first-out slots re-read whole archives (53 ms a call at 12 MB each). Bytes bound
 * it too: 32 such archives parsed would hold over a gigabyte.
 */
export const storeCache = { stores: 32, bytes: 192 * 1024 * 1024 };
const writers = new Map<string, Promise<unknown>>();

function recoverDeadWriter(lock: string): void {
  const dead = () => {
    const pid = Number(fs.readFileSync(lock, "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 0)
      return Date.now() - fs.statSync(lock).mtimeMs > 300_000;
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  };
  try {
    if (!dead()) return;
    // Only one reclaimer may inspect/delete a dead writer. Otherwise a second
    // reclaimer could unlink the first one's newly acquired live lock.
    const guard = `${lock}.reclaim`;
    try {
      fs.writeFileSync(guard, String(process.pid), { flag: "wx" });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "EEXIST") return;
      throw cause;
    }
    try {
      if (dead()) fs.unlinkSync(lock);
    } finally {
      fs.unlinkSync(guard);
    }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
  }
}

/** Removes the locks of processes that were killed. One is else only cleared when its chat is used again. */
export function sweepChatLocks(): void {
  for (const name of fs.readdirSync(os.tmpdir()))
    if (/^catkit-chat-[0-9a-f]{64}(-summaries)?\.lock$/.test(name))
      try {
        recoverDeadWriter(path.join(os.tmpdir(), name));
      } catch {
        // Another user's, or cleared by another process just now.
      }
}

/** One summary worker per archive, independent of the short disk-write lock. */
export function tryChatSummaryLock(directory: string): (() => void) | null {
  const hash = createHash("sha256").update(directory).digest("hex");
  const lock = path.join(os.tmpdir(), `catkit-chat-${hash}-summaries.lock`);
  recoverDeadWriter(lock);
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: "wx", flush: true });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw cause;
  }
  return () => fs.unlinkSync(lock);
}

/** Serialize workers as well as callbacks; a dead process's lock can be reclaimed. */
export async function withChatMemory<T>(
  directory: string,
  work: (store: ChatMemoryStore) => T | Promise<T>,
): Promise<T> {
  const previous = writers.get(directory) ?? Promise.resolve();
  const operation = previous
    .catch(() => {})
    .then(async () => {
      const hash = createHash("sha256").update(directory).digest("hex");
      const lock = path.join(os.tmpdir(), `catkit-chat-${hash}.lock`);
      const start = Date.now();
      while (true) {
        try {
          fs.writeFileSync(lock, String(process.pid), { flag: "wx", flush: true });
          break;
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
          recoverDeadWriter(lock);
          if (Date.now() - start > 300_000)
            throw new Error(
              "Chat memory is still being saved by another worker. Try again shortly.",
            );
          await delay(100);
        }
      }
      try {
        const store = stores.get(directory) ?? new ChatMemoryStore(directory);
        // Moved to the back: the most recently used.
        stores.delete(directory);
        stores.set(directory, store);
        store.refresh();
        let total = 0;
        for (const cached of stores.values()) total += cached.journalBytes;
        for (const [key, cached] of stores) {
          if (key === directory || (stores.size <= storeCache.stores && total <= storeCache.bytes))
            break;
          total -= cached.journalBytes;
          stores.delete(key);
        }
        return await work(store);
      } catch (cause) {
        stores.delete(directory);
        throw cause;
      } finally {
        fs.unlinkSync(lock);
      }
    });
  writers.set(directory, operation);
  try {
    return await operation;
  } finally {
    if (writers.get(directory) === operation) writers.delete(directory);
  }
}

/**
 * A note from CatKit in the thread's memory, such as "the user undid your turn". The
 * next turn's session starts from memory, so the agent reads it there.
 */
export function appendChatNote(directory: string, text: string, key: string): Promise<void> {
  const date = new Date().toISOString();
  return withChatMemory(directory, (store) => {
    store.append({ kind: "note", text, date, key: `note:${key}:${date}`, turn: `note:${date}` });
  });
}
