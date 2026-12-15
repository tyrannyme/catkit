import { byRecentActivity, type ChatScope, type ChatThread } from "../shared/chat-threads.ts";
import type { Command } from "./command-index.ts";
import {
  conversationKey,
  type ConversationState,
  type ConversationStatus,
} from "./conversation-registry.ts";

/** Sent to ask the chat panel to open its rename field for the conversation in view. */
export const renameConversationEvent = "catkit:rename-conversation";

/** How many conversations Ctrl K lists before anything is typed. */
export const recentConversations = 5;

export type CommandThread = Pick<
  ChatThread,
  "id" | "title" | "scope" | "chat" | "createdAt" | "archivedAt"
>;

/** Whether New may reuse an empty open conversation: its runner has nothing in flight. */
export function runnerIsIdle(
  runner: {
    working: boolean;
    awaitingAnswer: boolean;
    queue: { queued: readonly unknown[] };
  } | null,
): boolean {
  return !!runner && !runner.working && !runner.awaitingAnswer && !runner.queue.queued.length;
}

/** What Ctrl K needs of the open pack's conversations and what a new one could be about. */
export type ConversationSource = {
  packId: string;
  threads: readonly CommandThread[];
  activeThreadId: string;
  /** Whether the open conversation has anything said in it, which a new title is read from. */
  activeHasMessages: boolean;
  /** Names of the pack's models and scenes, for a conversation's scope. */
  itemNames: ReadonlyMap<string, string>;
  selectedModel?: { id: string; name: string } | undefined;
  selectedScene?: { id: string; name: string } | undefined;
  /** Every conversation running or ended, in any pack. */
  statuses: readonly ConversationStatus[];
  open(packId: string, threadId: string): void;
  /** Brings an archived conversation back, then opens it. */
  restoreAndOpen(threadId: string): void;
  create(scope: ChatScope): void;
  /** False until the open conversation's runner has loaded, which Rename and Regenerate need. */
  canEditActive: boolean;
  rename(): void;
  archive(): void;
  regenerateTitle(): void;
};

const stateLabels: Record<ConversationState, string> = {
  running: "Running",
  approval: "Waiting for approval",
  finished: "Finished",
  failed: "Failed",
  idle: "",
};

/** "Pack", or "Model · Gold Coin": what a conversation is about. */
export function scopeLabel(scope: ChatScope, itemNames: ReadonlyMap<string, string>): string {
  if (scope.kind === "pack") return "Pack";
  const name = itemNames.get(scope.itemId);
  return `${scope.kind === "model" ? "Model" : "Scene"}${name ? ` · ${name}` : ""}`;
}

/**
 * The Conversations group and the conversation actions for Ctrl K. This pack's
 * conversations come newest first, archived ones included so searching finds them; the
 * first few active ones are the recent list. Other packs add only what is running or
 * waiting, which the registry already knows.
 */
export function conversationCommands(source: ConversationSource): Command[] {
  const { packId, statuses } = source;
  const ordered = byRecentActivity(source.threads);
  const recent = new Set(
    ordered
      .filter((thread) => !thread.archivedAt)
      .slice(0, recentConversations)
      .map((thread) => thread.id),
  );
  const own = ordered.map((thread): Command => {
    const status = statuses.find((item) => item.packId === packId && item.threadId === thread.id);
    const state = status && stateLabels[status.state];
    const detail = [
      scopeLabel(thread.scope, source.itemNames),
      thread.id === source.activeThreadId ? "open" : thread.archivedAt ? "archived" : state,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      id: `conversation-${thread.id}`,
      group: "Conversations",
      label: thread.title,
      detail,
      ...(status && status.state !== "idle" ? { status } : {}),
      ...(recent.has(thread.id) ? { recent: true } : {}),
      keywords: ["conversation", "chat", "thread"],
      run: () =>
        thread.archivedAt
          ? source.restoreAndOpen(thread.id)
          : thread.id === source.activeThreadId
            ? undefined
            : source.open(packId, thread.id),
    };
  });
  const elsewhere = statuses
    .filter(
      (item) => item.packId !== packId && (item.state === "running" || item.state === "approval"),
    )
    .map((status): Command => ({
      id: `conversation-${conversationKey(status.packId, status.threadId)}`,
      group: "Conversations",
      label: status.title,
      detail: `${status.packName} · ${stateLabels[status.state]}`,
      status,
      recent: true,
      keywords: ["conversation", "chat", "thread"],
      run: () => source.open(status.packId, status.threadId),
    }));
  const activeState = statuses.find(
    (item) => item.packId === packId && item.threadId === source.activeThreadId,
  )?.state;
  const working = activeState === "running" || activeState === "approval";
  const activeCount = source.threads.filter((thread) => !thread.archivedAt).length;
  const create = (id: string, label: string, scope: ChatScope): Command => ({
    id: `new-conversation-${id}`,
    group: "Actions",
    label: `New conversation · ${label}`,
    keywords: ["chat", "thread", "start"],
    run: () => source.create(scope),
  });
  const actions: Command[] = [
    create("pack", "Whole pack", { kind: "pack" }),
    ...(source.selectedModel
      ? [
          create("model", `Model · ${source.selectedModel.name}`, {
            kind: "model",
            itemId: source.selectedModel.id,
          }),
        ]
      : []),
    ...(source.selectedScene
      ? [
          create("scene", `Scene · ${source.selectedScene.name}`, {
            kind: "scene",
            itemId: source.selectedScene.id,
          }),
        ]
      : []),
    ...(source.canEditActive
      ? [
          {
            id: "rename-conversation",
            group: "Actions",
            label: "Rename conversation…",
            keywords: ["chat", "thread", "title"],
            run: source.rename,
          } satisfies Command,
        ]
      : []),
    ...(source.canEditActive && source.activeHasMessages
      ? [
          {
            id: "regenerate-title",
            group: "Actions",
            label: "Regenerate title",
            keywords: ["conversation", "chat", "thread", "name"],
            run: source.regenerateTitle,
          } satisfies Command,
        ]
      : []),
    // Archiving waits for a turn to end and keeps one conversation, as the chat's menu does.
    ...(!working && activeCount > 1
      ? [
          {
            id: "archive-conversation",
            group: "Actions",
            label: "Archive conversation",
            keywords: ["chat", "thread", "close", "hide"],
            run: source.archive,
          } satisfies Command,
        ]
      : []),
  ];
  return [...actions, ...own, ...elsewhere];
}
