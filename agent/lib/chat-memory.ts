import { defineState, type SessionContext } from "eve/context";
import fs from "node:fs";
import path from "node:path";
import type { MessageContent } from "eve/channels";
import type { HookEvent, HookContext } from "eve/hooks";
import { defineMemoryProvider, type MemoryScopeContext } from "eve/memory";
import {
  changeFilesIn,
  chatMemoryDirectory,
  getPack,
  recordThreadBackgroundCall,
} from "../../src/main/store.ts";
import { writeWhole } from "../../src/main/whole-file.ts";
import { withoutCompactionSummary } from "../../src/shared/compaction-summary.ts";
import { messageContext } from "../../src/shared/chat-message.ts";
import { modelFromMessageText, type ConductorModelId } from "../../src/shared/models.ts";
import { rememberPackAccess } from "./pack-access.ts";
import { selectedConductorModel } from "./model-selection.ts";
import { memoryInstructions, memorySummarizer } from "./chat-memory-summary.ts";
import { withChatMemory, type ChatMemoryStore, type MemoryImage } from "./chat-memory-store.ts";
import { readMemoryView } from "./chat-memory-view.ts";
import { deliveredText } from "./delivered-text.ts";
import { summarizeChatMemory } from "./chat-memory-worker.ts";

const turnView = defineState<{ turn: string; text: string } | null>(
  "catkit.chat-memory-view",
  () => null,
);

function summarizer(
  ctx: Pick<MemoryScopeContext, "session">,
  signal?: AbortSignal,
  model?: ConductorModelId,
) {
  const attributes = ctx.session.auth.current!.attributes;
  return memorySummarizer(model ?? selectedConductorModel(), signal, (call) => {
    recordThreadBackgroundCall(attributes.packId as string, attributes.threadId as string, {
      ...call,
      source: "memory",
    });
  });
}

/** Stage exact incoming pixels before Eve turns uploads into private artifact references. */
export async function stageChatImages(
  attributes: Record<string, unknown>,
  message: MessageContent,
): Promise<void> {
  if (
    !attributes.threadId ||
    typeof message === "string" ||
    !message.some((part) => part.type === "file" && part.mediaType.startsWith("image/"))
  )
    return;
  const text = message.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const id = messageContext(text)?.catkitMessageId;
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) return;
  const directory = chatMemoryDirectory(String(attributes.packId), String(attributes.threadId));
  await withChatMemory(directory, (store) => {
    const { images } = store.archiveValue(message);
    if (!images.length) return;
    changeFilesIn(directory, () =>
      writeWhole(path.join(directory, "incoming", `${id}.json`), JSON.stringify(images), {
        flush: true,
      }),
    );
  });
}

export function chatMemoryScope(ctx: Pick<MemoryScopeContext, "session">): string | null {
  const attributes = ctx.session.auth.current?.attributes;
  const pack = attributes?.packId;
  const thread = attributes?.threadId;
  if (typeof thread !== "string") return null; // Existing API clients keep Eve's session history.
  if (typeof pack !== "string" || !/^[a-f0-9-]{36}$/.test(pack) || !/^[a-f0-9-]{36}$/.test(thread))
    throw new Error("Invalid chat memory scope.");
  const original = ctx.session.auth.initiator?.attributes;
  if (original?.threadId && (original.threadId !== thread || original.packId !== pack))
    throw new Error("This session belongs to another chat thread.");
  return chatMemoryDirectory(pack, thread);
}

export function requestChatMemory(ctx: SessionContext): string {
  const directory = chatMemoryScope(ctx);
  if (!directory) throw new Error("Chat memory is available in a CatKit chat thread.");
  return directory;
}

function importEarlierChat(
  store: ChatMemoryStore,
  ctx: Pick<MemoryScopeContext, "session">,
  before = Infinity,
): void {
  if (store.entries.length) return;
  const attributes = ctx.session.auth.current!.attributes;
  const thread = getPack(attributes.packId as string).threads!.find(
    (item) => item.id === attributes.threadId,
  )!;
  for (const entry of thread.chat) {
    if (Date.parse(entry.createdAt) >= before) continue;
    store.append({
      kind: entry.role,
      text: entry.text,
      date: entry.createdAt,
      key: `import:${entry.id}`,
      turn: "import",
    });
  }
}

export const chatMemory = defineMemoryProvider({
  recall: {
    "turn.started": async (ctx) => {
      const directory = chatMemoryScope(ctx);
      if (!directory) return null;
      const turn = `${ctx.session.id}:${ctx.turn.id}`;
      const cached = turnView.get();
      if (cached?.turn === turn) return { messages: [{ id: "chat-memory", content: cached.text }] };
      // Eve recalls memory before message.received updates the model-selection state.
      const inputText =
        ctx.turn.input
          .flatMap((message) =>
            typeof message.content === "string"
              ? [message.content]
              : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
          )
          .at(-1) ?? "";
      const incomingModel = modelFromMessageText(inputText) ?? undefined;
      const text = await withChatMemory(directory, (store) => {
        importEarlierChat(store, ctx);
        // Grants come only from original authenticated user messages, never summaries.
        for (const message of new Set(store.grants.values()))
          rememberPackAccess(message, { grantOnly: true });
        const count = store.turnStarts.get(turn) ?? store.entries.length;
        const view = readMemoryView(store, count);
        return `${memoryInstructions}\n${view}`;
      });
      void summarizeChatMemory(directory, summarizer(ctx, undefined, incomingModel));
      turnView.update(() => ({ turn, text }));
      return { messages: [{ id: "chat-memory", content: text }] };
    },
  },
});

const archivedEvents = new Set([
  "delivery.consumed",
  "content.completed",
  "call.requested",
  "call.settled",
  "turn.settled",
]);

/** Hooks fire after Eve durably accepts an event. Keys make workflow replay idempotent. */
export async function archiveChatEvent(event: HookEvent, ctx: HookContext): Promise<string | null> {
  if (!archivedEvents.has(event.type)) return null;
  const directory = chatMemoryScope(ctx);
  if (!directory) return null;
  const date = ctx.now.toISOString();
  const key = `${ctx.session.id}:${ctx.position.line}.${ctx.position.index}`;
  const turnId = event.scope?.turnId ?? ("turnId" in event.data ? String(event.data.turnId) : "");
  const turn = `${ctx.session.id}:${turnId}`;
  await withChatMemory(directory, (store) => {
    importEarlierChat(store, ctx, Date.parse(date));
    switch (event.type) {
      case "delivery.consumed": {
        // The event names files without their bytes; onMessage staged the images.
        let images: MemoryImage[] = [];
        const text = deliveredText(event);
        const id = messageContext(text)?.catkitMessageId;
        const staged =
          typeof id === "string" && /^[a-f0-9-]{36}$/.test(id)
            ? path.join(directory, "incoming", `${id}.json`)
            : null;
        if (staged && fs.existsSync(staged))
          images = JSON.parse(fs.readFileSync(staged, "utf8")) as MemoryImage[];
        store.append({ key, date, turn, kind: "user", text, images });
        if (staged) fs.rmSync(staged, { force: true });
        break;
      }
      case "content.completed": {
        // The answer and the text between tool calls, not reasoning or a compaction's summary.
        const { kind, value, interrupted } = event.data;
        if (kind !== "text" || interrupted || typeof value !== "string" || event.scope?.changeId)
          break;
        const text = withoutCompactionSummary(value).text;
        if (text) store.append({ key, date, turn, kind: "assistant", text });
        break;
      }
      case "call.requested": {
        const { callId, capability, input } = event.data;
        store.append({
          key: `${turn}:tool:${callId}`,
          date,
          turn,
          kind: "tool",
          ...store.archiveValue({ callId, toolName: capability.name, input }),
        });
        break;
      }
      case "call.settled":
        store.append({
          key: `${turn}:echo:${event.data.callId}`,
          date,
          turn,
          kind: "echo",
          ...store.archiveValue(event.data),
        });
        break;
    }
  });
  return directory;
}

export async function captureChatMemory(event: HookEvent, ctx: HookContext): Promise<void> {
  const directory = await archiveChatEvent(event, ctx);
  // Kick off work as messages arrive, not as a barrier after the final answer.
  if (directory) void summarizeChatMemory(directory, summarizer(ctx));
}
