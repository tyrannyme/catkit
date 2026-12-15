import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { afterEach, beforeEach, test } from "node:test";
import {
  ChatMemoryStore,
  storeCache,
  sweepChatLocks,
  withChatMemory,
} from "../agent/lib/chat-memory-store.ts";
import { summarizeWithinBudget } from "../agent/lib/chat-memory-summary.ts";
import {
  bytes,
  checkRange,
  nodeKey,
  renderView,
  shrinkView,
  utf8Pages,
  type MemoryNode,
  type MemoryRef,
} from "../agent/lib/chat-memory-tree.ts";
import { chatMemoryScope, archiveChatEvent, stageChatImages } from "../agent/lib/chat-memory.ts";
import {
  createPack,
  createThread,
  chatMemoryDirectory,
  appendThreadChat,
  exportBackup,
  restoreBackup,
} from "../src/main/store.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import { freshChatSession } from "../src/shared/chat-memory.ts";
import { memoryCacheBlocks } from "../agent/lib/chat-memory-cache.ts";

import { readMemoryView } from "../agent/lib/chat-memory-view.ts";
import { summarizeChatMemory } from "../agent/lib/chat-memory-worker.ts";

let directory: string;
let previous: string | undefined;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-memory-"));
  previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

function append(store: ChatMemoryStore, i: number, text = `Decision ${i}`) {
  store.append({
    key: `event-${i}`,
    kind: "user",
    text,
    date: "2026-10-13T12:00:00.000Z",
    turn: `turn-${i}`,
  });
}
const summarize = async (input: string) => `Summary: ${input.slice(0, 300)}`;
const compact = (target = directory, summarizeNode = summarize) =>
  summarizeChatMemory(target, summarizeNode, () => {});
const read = (target = directory) => withChatMemory(target, (store) => readMemoryView(store));

test("UTF-8 limits preserve non-ASCII text and pagination is lossless", () => {
  const text = "🦊日本語 café".repeat(8000);
  const pages = utf8Pages(text, 512);
  assert.equal(pages.join(""), text);
  assert.ok(pages.every((page) => bytes(page) <= 512 && !page.includes("�")));
  assert.deepEqual(checkRange(40, 8), [3, 5]);
  for (const [id, n] of [
    [1, 2],
    [-1, 1],
    [0, 3],
    [0, 0],
    [NaN, 2],
    [0, Infinity],
  ])
    assert.throws(() => checkRange(id!, n!));
});

test("Anthropic sees stable four-line blocks with only one view breakpoint", () => {
  const view = (count: number) =>
    `Instructions\n<chat>\n${Array.from({ length: count }, (_, i) => `${i}+1|user: Choice ${i}\n`).join("")}</chat>`;
  for (let count = 0; count < 20; count++) {
    const blocks = memoryCacheBlocks(view(count));
    assert.equal(blocks.map((part) => part.text).join(""), view(count));
    const marked = blocks.filter((part) => "providerOptions" in part && part.providerOptions);
    assert.equal(marked.length, count >= 4 ? 1 : 0);
    if (count >= 4) {
      const last = Math.floor(count / 4) * 4 - 1;
      assert.match(marked[0]!.text, new RegExp(`${last}\\+1\\|user: Choice ${last}\\n$`));
    }
    const next = memoryCacheBlocks(view(count + 1));
    for (let block = 1; block <= Math.floor(count / 4); block++)
      assert.equal(blocks[block]!.text, next[block]!.text);
  }
});

test("merge age uses the last message: T=10 merges 8+1 and 9+1 before 0+4 and 4+4", () => {
  const nodes = new Map<string, MemoryNode>();
  const view: MemoryRef[] = [
    [2, 0],
    [2, 1],
    [0, 8],
    [0, 9],
  ];
  for (const [l, i] of [...view, [3, 0], [1, 4]] as MemoryRef[])
    nodes.set(nodeKey([l, i]), { l, i, text: "x".repeat(40), size: 40 });
  const size = bytes(renderView(view, nodes));
  assert.deepEqual(shrinkView(view, nodes, 10, true, { high: size, low: size - 1 }).view, [
    [2, 0],
    [2, 1],
    [1, 4],
  ]);
  assert.deepEqual(shrinkView(view, nodes, 10, false, { high: size, low: 0 }).view, view);
  const partial = shrinkView(view, new Map([...nodes].filter(([key]) => key !== "3:0")), 10, true, {
    high: 1,
    low: 1,
  });
  assert.equal(partial.batching, true);
});

test("summary retries count bytes, preserve the shortest answer, and never clip a raw message", async () => {
  const calls: (string | undefined)[] = [];
  const result = await summarizeWithinBudget(
    "x".repeat(1000),
    "<chat></chat>",
    async (_input, _context, correction) => {
      calls.push(correction);
      return calls.length === 1 ? "🦊".repeat(150) : "a".repeat(513 + calls.length);
    },
  );
  assert.equal(calls.length, 5);
  assert.equal(bytes(result), 515);
  assert.match(calls[1]!, /600 bytes/);
  assert.equal(
    await summarizeWithinBudget("user: Keep blue", "", async () => {
      throw new Error("unnecessary call");
    }),
    "user: Keep blue",
  );
  await assert.rejects(
    summarizeWithinBudget("x".repeat(900), "", async () => ""),
    /empty summary/,
  );
});

test("parsed stores are kept least recently used first, within a count and a byte budget", async () => {
  const limits = { ...storeCache };
  const dirs = Array.from({ length: 12 }, (_, index) => path.join(directory, `chat-${index}`));
  const open = (target: string) => withChatMemory(target, (store) => store);
  for (const [index, target] of dirs.entries())
    await withChatMemory(target, (store) => append(store, 0, `Thread ${index}`));
  try {
    // A dozen conversations taking turns stay parsed: eight first-in first-out
    // slots re-read every one of them.
    const first = await Promise.all(dirs.map(open));
    for (let round = 0; round < 2; round++)
      for (const [index, target] of dirs.entries()) assert.equal(await open(target), first[index]);

    storeCache.stores = 3;
    const [a, b, c, d] = dirs as [string, string, string, string];
    for (const target of [a, b, c, a, d]) await open(target);
    const kept = [await open(a), await open(c), await open(d)];
    assert.notEqual(await open(b), first[1], "the least recently used store was dropped");
    assert.equal(await open(c), kept[1]);

    // Past the byte budget only the store in use stays.
    storeCache.bytes = 1;
    const current = await open(a);
    assert.equal(await open(a), current);
    assert.notEqual(await open(c), kept[1]);
    assert.notEqual(await open(a), current);
  } finally {
    Object.assign(storeCache, limits);
  }
});

test("journal deduplicates replay, splits long prose, clips tool results, and restores exact images", async () => {
  await withChatMemory(directory, (store) => {
    append(store, 0, "🦊".repeat(16000));
    append(store, 0, "🦊".repeat(16000));
    assert.equal(store.entries.length, 3);
    assert.equal(store.entries.map((entry) => entry.text).join(""), "🦊".repeat(16000));
    store.append({
      key: "output",
      kind: "echo",
      text: `HEAD${"x".repeat(50000)}TAIL`,
      date: "date",
      turn: "turn",
    });
    assert.match(store.entries.at(-1)!.text, /HEAD[\s\S]+clipped[\s\S]+TAIL/);
    const pixels = Buffer.from("pixel fixture").toString("base64");
    const archived = store.archiveValue({ type: "file", mediaType: "image/webp", data: pixels });
    assert.equal(archived.text.includes(pixels), false);
    store.append({ key: "image", date: "date", turn: "turn", kind: "user", ...archived });
    const result = store.zoom(4, 1);
    assert.deepEqual(result.images, [{ mediaType: "image/webp", base64: pixels }]);
    assert.throws(() => store.zoom(10, 1), /does not exist/);
    assert.throws(() => store.zoom(0, 1, 3), /page does not exist/);
  });
  const loaded = new ChatMemoryStore(directory);
  loaded.refresh();
  assert.equal(loaded.entries.length, 5);
  assert.equal(loaded.zoom(0, 1).pages, 3);
});

test("restart preserves the view byte for byte; a journal suffix is recovered without rebuilding it", async () => {
  await withChatMemory(directory, (store) => {
    for (let i = 0; i < 40; i++) append(store, i);
  });
  await compact();
  const saved = fs.readFileSync(path.join(directory, "view.json"), "utf8");
  const loaded = new ChatMemoryStore(directory);
  loaded.refresh();
  const view = readMemoryView(loaded);
  await compact(directory, async () => {
    throw new Error("rebuilt a saved node");
  });
  assert.equal(fs.readFileSync(path.join(directory, "view.json"), "utf8"), saved);
  append(loaded, 40, "The correction is turquoise."); // crash before saving the view
  const recovered = new ChatMemoryStore(directory);
  recovered.refresh();
  assert.equal(renderView(recovered.view.view, recovered.nodes), view);
  assert.match(readMemoryView(recovered), /turquoise/);
  await compact();
  const next = await read();
  assert.ok(next.startsWith(view.slice(0, -"</chat>".length)));
  assert.match(next, /turquoise/);
  recovered.refresh();
  assert.equal(recovered.ready.size, 0);
});

test("a failed summary leaves originals readable and retries only missing nodes", async () => {
  await withChatMemory(directory, (store) => {
    append(store, 0, "Short correction");
    append(store, 1, "Long instruction ".repeat(100));
  });
  await assert.rejects(
    compact(directory, async () => {
      throw new Error("offline");
    }),
    /offline/,
  );
  await withChatMemory(directory, (store) => {
    assert.equal(store.view.count, 1);
    assert.match(readMemoryView(store), /Long instruction/);
    assert.equal(store.nodes.has(nodeKey([0, 1])), false);
  });
  await compact();
  const result = await read();
  assert.match(result, /Short correction/);
  assert.match(result, /Long instruction/);
  assert.doesNotMatch(result, /pending|placeholder/);
});

test("large histories shrink in a batch, cover every message exactly once, and retain zoom", async () => {
  await withChatMemory(directory, (store) => {
    for (let i = 0; i < 320; i++) append(store, i, `decision-${i} ${"a".repeat(475)}`);
  });
  let active = 0;
  let maximum = 0;
  await compact(directory, async () => {
    active++;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return "Preserved decision ".repeat(20);
  });
  await withChatMemory(directory, (store) => {
    const view = readMemoryView(store);
    assert.ok(bytes(view) <= 128000);
    assert.ok(store.view.view.length < 320);
    assert.ok(maximum <= 8);
    let next = 0;
    for (const [l, i] of store.view.view) {
      assert.equal(i * 2 ** l, next);
      next += 2 ** l;
    }
    assert.equal(next, 320);
    assert.match(store.zoom(0, 1).text!, /^decision-0 /);
    assert.equal(store.zoom(0, 256).lines?.length, 2);
  });
});

test("concurrent writers refresh each other's append-only journals", async () => {
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      withChatMemory(directory, async (store) => {
        append(store, i);
        await new Promise((resolve) => setImmediate(resolve));
      }),
    ),
  );
  const external = new ChatMemoryStore(directory);
  external.refresh();
  append(external, 20);
  await withChatMemory(directory, (store) => {
    assert.equal(store.entries.length, 21);
    append(store, 21);
  });
  external.refresh();
  assert.equal(external.entries.length, 22);
  assert.equal(new Set(external.entries.map((entry) => entry.key)).size, 22);
});

test("separate processes serialize writes and recover a crashed writer without losing its append", async () => {
  const moduleUrl = new URL("../agent/lib/chat-memory-store.ts", import.meta.url).href;
  const child = (prefix: string, crash = false) =>
    new Promise<void>((resolve, reject) => {
      const code = `import {withChatMemory} from ${JSON.stringify(moduleUrl)};
      for(let i=0;i<10;i++) await withChatMemory(${JSON.stringify(directory)}, async store => {
        store.append({key:${JSON.stringify(prefix)}+i,kind:'user',text:'Preserved '+i,date:'2026-10-13',turn:'turn'});
        ${crash ? "process.exit(0);" : "await new Promise(resolve=>setTimeout(resolve,2));"}
      });`;
      const process = spawn(globalThis.process.execPath, ["--input-type=module", "-e", code]);
      let error = "";
      process.stderr.on("data", (chunk) => {
        error += chunk;
      });
      process.on("error", reject);
      process.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(error))));
    });
  await Promise.all([child("first"), child("second")]);
  await child("crashed", true);
  await withChatMemory(directory, (store) => {
    assert.equal(store.entries.length, 21);
    assert.equal(store.entries.at(-1)!.key, "crashed0:0");
    append(store, 99);
  });
  const loaded = new ChatMemoryStore(directory);
  loaded.refresh();
  assert.equal(loaded.entries.length, 22);
});

test("thread scopes are validated and new turns rotate without rotating steering", () => {
  const pack = createPack("Memory fixture");
  const other = createThread(pack.id, { kind: "pack" }, "Other");
  const scope = (threadId: string) =>
    ({ session: { auth: { current: { attributes: { packId: pack.id, threadId } } } } }) as never;
  assert.notEqual(chatMemoryScope(scope(pack.id)), chatMemoryScope(scope(other.activeThreadId!)));
  assert.throws(() => chatMemoryScope(scope("../other")), /Invalid/);
  assert.throws(() => chatMemoryScope(scope(crypto.randomUUID())), /not found/);
  assert.equal(chatMemoryScope({ session: { auth: { current: null } } } as never), null);
  assert.equal(freshChatSession(true, false), true);
  assert.equal(freshChatSession(true, true), false);
  assert.equal(freshChatSession(false, false), false);
});

test("a restored backup retains the exact view and original messages", async () => {
  const pack = createPack("Memory backup fixture");
  await withChatMemory(chatMemoryDirectory(pack.id, pack.id), (store) => {
    append(store, 0, "Retain this correction across a backup.");
  });
  await compact(chatMemoryDirectory(pack.id, pack.id));
  const archive = path.join(directory, "backup.zip");
  await exportBackup(pack.id, archive);
  const restored = await restoreBackup(archive);
  const restoredThread = restored.threads![0]!;
  await withChatMemory(chatMemoryDirectory(restored.id, restoredThread.id), (store) => {
    assert.equal(store.entries[0]!.text, "Retain this correction across a backup.");
    assert.equal(store.view.count, 1);
    assert.match(renderView(store.view.view, store.nodes), /Retain this correction/);
  });
});

test("event capture imports legacy chat, preserves incoming pixels, skips thoughts, and deduplicates", async () => {
  const pack = createPack("Archive fixture");
  appendThreadChat(pack.id, pack.id, {
    id: "old",
    role: "user",
    text: "Keep the old brief",
    createdAt: "2020-01-01T00:00:00Z",
  });
  const attributes = { packId: pack.id, threadId: pack.id };
  const at = (index: number) =>
    ({
      session: { id: "wrun_test", auth: { current: { attributes } } },
      position: { line: 3, index },
      now: new Date("2026-10-13T12:00:00Z"),
    }) as never;
  const pixels = Buffer.from("original attachment").toString("base64");
  const body = eveMessageBody(
    "gpt-6-luna",
    "Use this",
    [{ type: "file", mediaType: "image/png", filename: "ref.png", data: pixels }],
    { catkitPackId: pack.id },
  );
  await stageChatImages(attributes, body.message);
  const text = body.message[0]!.type === "text" ? body.message[0]!.text : "";
  // Eve's event names the file without its bytes; the staged copy keeps them.
  const event = {
    type: "delivery.consumed",
    data: {
      deliveryId: "delivery_0",
      turnId: "turn_0",
      parts: [
        { kind: "text", text },
        { kind: "file", mediaType: "image/png", filename: "ref.png" },
      ],
    },
  } as never;
  await archiveChatEvent(event, at(0));
  await archiveChatEvent(event, at(0));
  const thought = { kind: "reasoning", partId: "part_1", phase: "narration", value: "Hmm" };
  await archiveChatEvent(
    { type: "content.completed", scope: { turnId: "turn_0" }, data: thought } as never,
    at(1),
  );
  await withChatMemory(chatMemoryDirectory(pack.id, pack.id), (store) => {
    assert.equal(store.entries.length, 2);
    assert.equal(store.entries[0]!.text, "Keep the old brief");
    assert.equal(store.zoom(1, 1).images?.[0]?.base64, pixels);
  });
});

test(
  "a stalled summarizer cannot block new messages, exact zoom, image staging, or recall",
  { timeout: 5000 },
  async () => {
    const pack = createPack("Slow summarizer");
    const target = chatMemoryDirectory(pack.id, pack.id);
    const original = `Use overlapping cutters. ${"Details ".repeat(400)}Keep the rim blue.`;
    await withChatMemory(target, (store) => append(store, 0, original));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let calls = 0;
    const worker = compact(target, async () => {
      calls++;
      entered();
      await gate;
      return "user: Use overlapping cutters. Keep the rim blue.";
    });
    try {
      await started;
      assert.equal(
        compact(target, async () => {
          throw new Error("duplicate worker");
        }),
        worker,
      );
      await withChatMemory(target, (store) => {
        append(store, 1, "Correction: the rim should be turquoise.");
        const view = readMemoryView(store);
        assert.ok(view.indexOf("Keep the rim blue") < view.indexOf("Correction:"));
        assert.equal(store.zoom(0, 1).text, original);
        assert.equal(store.view.count, 0);
      });
      const body = eveMessageBody(
        "gpt-6-luna",
        "Use these pixels",
        [
          {
            type: "file",
            mediaType: "image/png",
            filename: "ref.png",
            data: Buffer.from("pixels").toString("base64"),
          },
        ],
        { catkitPackId: pack.id },
      );
      await stageChatImages({ packId: pack.id, threadId: pack.id }, body.message);
      assert.equal(fs.readdirSync(path.join(target, "incoming")).length, 1);
      assert.equal(calls, 1);
    } finally {
      release();
      await worker;
    }
    await withChatMemory(target, (store) => {
      assert.equal(store.view.count, 2);
      assert.equal(store.ready.size, 0);
      // Replay is bounded even if the worker has already summarized a later turn.
      assert.doesNotMatch(readMemoryView(store, 1), /turquoise/);
    });
  },
);

test("text-only sends do not acquire an image-staging lock", { timeout: 3000 }, async () => {
  const pack = createPack("Text only");
  const target = chatMemoryDirectory(pack.id, pack.id);
  const body = eveMessageBody("gpt-6-luna", "Continue", [], { catkitPackId: pack.id });
  // This would deadlock if image staging tried to acquire the same lock.
  await withChatMemory(target, async () => {
    await stageChatImages({ packId: pack.id, threadId: pack.id }, body.message);
  });
});

test("an unsummarized backlog stays bounded, covers every original, and can be zoomed during an outage", async () => {
  const store = new ChatMemoryStore(directory);
  store.refresh();
  for (let i = 0; i < 600; i++) {
    append(store, i, `Original decision ${i}: ${"🦊details ".repeat(120)} exact-tail-${i}`);
  }
  const view = readMemoryView(store);
  assert.ok(bytes(view) <= 128000);
  assert.match(view, /Summary pending/);
  assert.match(view, /Excerpt/);
  assert.equal(store.nodes.size, 0, "retrieval hints must not be saved as summaries");
  assert.equal(store.view.count, 0);
  let next = 0;
  for (const match of view.matchAll(/^(\d+)\+(\d+)\|/gm)) {
    const id = Number(match[1]);
    const n = Number(match[2]);
    assert.equal(id, next);
    next += n;
    if (n > 1) assert.equal(store.zoom(id, n).lines?.length, 2);
  }
  assert.equal(next, 600);
  assert.match(store.zoom(0, 1).text!, /exact-tail-0$/);
  assert.match(store.zoom(599, 1).text!, /exact-tail-599$/);
  assert.ok(!view.includes("�"));
});

test("oversized tool payloads are excerpted before pending user instructions", () => {
  const store = new ChatMemoryStore(directory);
  store.refresh();
  for (let i = 0; i < 8; i++)
    store.append({
      key: `tool-${i}`,
      kind: "tool",
      text: "code ".repeat(5000),
      date: "date",
      turn: "turn",
    });
  const instruction = `Full instruction: ${"keep this detail ".repeat(1400)}END OF ORDER`;
  append(store, 8, instruction);
  const view = readMemoryView(store);
  assert.ok(bytes(view) <= 128000);
  assert.ok(view.includes(instruction));
  assert.match(view, /Excerpt/);
});

test("replaying an old boundary splits later merged summaries without leaking newer messages", async () => {
  await withChatMemory(directory, (store) => {
    for (let i = 0; i < 320; i++) append(store, i, `decision-${i}: ${"x".repeat(470)}`);
  });
  await compact();
  await withChatMemory(directory, (store) => {
    const view = readMemoryView(store, 3);
    assert.match(view, /0\+/);
    assert.doesNotMatch(view, /decision-3:/);
    let covered = 0;
    for (const match of view.matchAll(/^(\d+)\+(\d+)\|/gm)) covered += Number(match[2]);
    assert.equal(covered, 3);
  });
});

test(
  "a separate summary process does not block writes; its crashed lease is recoverable",
  { timeout: 10000 },
  async () => {
    await withChatMemory(directory, (store) =>
      append(store, 0, "Important instruction ".repeat(100)),
    );
    const moduleUrl = new URL("../agent/lib/chat-memory-worker.ts", import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import {summarizeChatMemory} from ${JSON.stringify(moduleUrl)};
    await summarizeChatMemory(${JSON.stringify(directory)}, async () => {
      process.send('summarizing');
      // Something must be pending, or Node ends the process.
      await new Promise(() => setInterval(() => {}, 1000));
      return 'unreachable';
    });
  `,
      ],
      { stdio: ["ignore", "ignore", "pipe", "ipc"] },
    );
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("message", () => resolve());
        child.once("error", reject);
        child.once("exit", () => reject(new Error("summary child exited before starting")));
      });
      await withChatMemory(directory, (store) => {
        append(store, 1, "A second turn while the provider is stalled.");
        assert.match(readMemoryView(store), /second turn/);
      });
      await compact(directory, async () => {
        throw new Error("another process already owns this work");
      });
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    await compact();
    await withChatMemory(directory, (store) => {
      assert.equal(store.view.count, 2);
      assert.equal(store.zoom(1, 1).text, "A second turn while the provider is stalled.");
    });
  },
);

test("the next start removes the chat locks of killed processes only", () => {
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const lock = (digit: string, pid: number) => {
    const file = path.join(os.tmpdir(), `catkit-chat-${digit.repeat(64)}-summaries.lock`);
    fs.writeFileSync(file, String(pid));
    return file;
  };
  const [left, held] = [lock("a", dead), lock("b", process.pid)];
  sweepChatLocks();
  assert.equal(fs.existsSync(left), false);
  assert.equal(fs.existsSync(held), true);
  fs.rmSync(held);
});
