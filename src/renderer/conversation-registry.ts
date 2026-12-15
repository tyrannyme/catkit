import { threadCost, type ThreadCost, type ThreadSpend } from "../shared/chat-threads.ts";
import { formatUsd } from "../shared/model-pricing.ts";
import {
  conductorModelLabel,
  reportedConductorModel,
  type ConductorProvider,
} from "../shared/models.ts";
import type { ChatEntry, Pack } from "../shared/pack.ts";
import type { BlenderWait } from "./chat-failure.ts";
import { reasoningLabels, recommendedReasoning, type ReasoningLevel } from "../shared/reasoning.ts";

/**
 * Every conversation that is visible or still working has a runner mounted at the
 * App level (conversation-runner.tsx), so switching the visible conversation or
 * pack never stops one. The registry decides which runners exist, carries each
 * runner's API to the chat panel showing it, and keeps the status the picker, pack
 * switcher and status bar show. See docs/parallel-conversations.md.
 */

export type ConversationKey = string;
export const conversationKey = (packId: string, threadId: string): ConversationKey =>
  `${packId}:${threadId}`;

/** What a conversation is doing, as the pickers and status bar show it. */
export type ConversationState = "running" | "approval" | "finished" | "failed" | "idle";

/** The model a conversation builds with, its reasoning effort and what it has cost. */
export type ConversationDetail = {
  model: string;
  /** Null for the provider's default; absent when it isn't known. */
  reasoning?: ReasoningLevel | null;
  cost: ThreadCost;
};

/**
 * A conversation's detail as the pickers show it, in the composer's and usage ring's
 * terms: the provider (for its logo), the model, the effort and the spend. OpenCode
 * Go models keep their own effort, so theirs isn't shown; plan-billed use shows at
 * API prices.
 */
export function conversationDetailParts({ model, reasoning, cost }: ConversationDetail): {
  provider?: ConductorProvider;
  model: string;
  effort?: ReasoningLevel;
  cost?: string;
} {
  const provider = reportedConductorModel(model)?.provider;
  const effort =
    reasoning !== undefined && provider && recommendedReasoning[provider] && (reasoning ?? "high");
  const plan = cost.planUsd !== undefined && formatUsd(cost.planUsd);
  const spent =
    cost.usd !== undefined
      ? formatUsd(cost.usd)
      : plan && `${plan.startsWith("<") ? plan : `≈ ${plan}`} on plan`;
  return {
    ...(provider && { provider }),
    model: conductorModelLabel(model),
    ...(effort && { effort }),
    ...(spent && { cost: spent }),
  };
}

/** The same as text: "GPT-6.1 Terra · High effort · $0.35". */
export function conversationDetail(detail: ConversationDetail): string {
  const { model, effort, cost } = conversationDetailParts(detail);
  return [model, effort && `${reasoningLabels[effort]} effort`, cost].filter(Boolean).join(" · ");
}

export type ConversationStatus = {
  packId: string;
  threadId: string;
  packName: string;
  title: string;
  state: ConversationState;
  /** Approvals or questions waiting for the user. */
  approvals: number;
  detail?: ConversationDetail;
  /** Set while its Blender job waits behind another conversation's. */
  blenderWait?: BlenderWait;
};

/** The thread as it was saved when its runner started. */
export type RunnerSnapshot = {
  packId: string;
  threadId: string;
  packName: string;
  title: string;
  sessionId: string | null;
  chat: ChatEntry[];
  spend?: ThreadSpend;
};

/** What a runner reports after each render. */
export type RunnerReport = {
  state: Exclude<ConversationState, "finished">;
  approvals: number;
  /** Working, waiting for approval or with queued messages to send. */
  keepAlive: boolean;
  /** Replaying its session after a restart: running, but not a turn that is live. */
  resuming?: boolean;
  title: string;
  detail?: ConversationDetail;
  blenderWait?: BlenderWait;
};

const sameDetail = (a: ConversationDetail | undefined, b: ConversationDetail | undefined) =>
  a?.model === b?.model &&
  a?.reasoning === b?.reasoning &&
  a?.cost.usd === b?.cost.usd &&
  a?.cost.planUsd === b?.cost.planUsd;

type Entry = { snapshot: RunnerSnapshot; api: unknown; report?: RunnerReport };

export type AttentionEvent = {
  kind: "approval" | "finished" | "failed";
  status: ConversationStatus;
};

const storageKey = "catkit.running-conversations";

export type RegistryIo = {
  getPack(packId: string): Promise<Pack>;
  /** Whether the user is looking at CatKit: its window is focused and shown. Absent means yes. */
  seen?(): boolean;
  storage(): Pick<Storage, "getItem" | "setItem" | "removeItem">;
};

export function createRegistry(io: RegistryIo) {
  const live = new Map<ConversationKey, Entry>();
  // Conversations that ended while the user looked elsewhere, until they open them.
  const flagged = new Map<ConversationKey, ConversationStatus>();
  const loading = new Set<ConversationKey>();
  let visible: ConversationKey | null = null;
  let liveList: RunnerSnapshot[] = [];
  let statuses: ConversationStatus[] = [];
  const listeners = { live: new Set<() => void>(), status: new Set<() => void>() };
  const apiListeners = new Map<ConversationKey, Set<() => void>>();
  const attention = new Set<(event: AttentionEvent) => void>();
  const changed = new Set<(packId: string, tool?: string, turn?: string) => void>();
  // Each conversation's running turn, for scene changes made outside its tool results.
  const turns = new Map<ConversationKey, string>();

  const notify = (set: Set<() => void>) => {
    for (const listener of set) listener();
  };
  // A runner publishes after every render, from a layout effect. Telling its listeners
  // there re-rendered them inside the same commit, and with a dozen runners streaming that
  // nesting went past React's update limit and blanked the window. They hear once a tick.
  const pendingApi = new Set<ConversationKey>();
  const notifyApiSoon = (key: ConversationKey) => {
    if (!pendingApi.size)
      queueMicrotask(() => {
        const keys = [...pendingApi];
        pendingApi.clear();
        for (const pending of keys) {
          const set = apiListeners.get(pending);
          if (set) notify(set);
        }
      });
    pendingApi.add(key);
  };
  const refreshLive = () => {
    liveList = [...live.values()].map((entry) => entry.snapshot);
    notify(listeners.live);
  };
  const statusOf = (
    { packId, threadId, packName }: RunnerSnapshot,
    report: RunnerReport,
    state: ConversationState = report.state,
  ): ConversationStatus => ({
    packId,
    threadId,
    packName,
    title: report.title,
    state,
    approvals: report.approvals,
    ...(report.detail && { detail: report.detail }),
    ...(report.blenderWait && { blenderWait: report.blenderWait }),
  });
  const refreshStatus = () => {
    const next: ConversationStatus[] = [];
    for (const [key, entry] of live) {
      const report = entry.report;
      if (!report || flagged.has(key)) continue;
      next.push(statusOf(entry.snapshot, report));
    }
    next.push(...flagged.values());
    statuses = next;
    notify(listeners.status);
  };
  const persist = () => {
    const running = [...live.values()]
      .filter((entry) => entry.report?.keepAlive)
      .map(({ snapshot }) => ({ packId: snapshot.packId, threadId: snapshot.threadId }));
    try {
      if (running.length) io.storage().setItem(storageKey, JSON.stringify(running));
      else io.storage().removeItem(storageKey);
    } catch {
      // Without storage, a restart resumes only the conversation that opens.
    }
  };
  const release = (key: ConversationKey) => {
    if (key === visible) return;
    const entry = live.get(key);
    if (!entry || entry.report?.keepAlive !== false) return;
    live.delete(key);
    refreshLive();
    refreshStatus();
    persist();
  };

  /** The user left a conversation that is waiting for them: it asks again, from the background. */
  const remind = (key: ConversationKey) => {
    const entry = live.get(key);
    const report = entry?.report;
    if (!entry || !report?.approvals) return;
    const status = statusOf(entry.snapshot, report, "approval");
    for (const listener of attention) listener({ kind: "approval", status });
  };

  async function start(packId: string, threadId: string): Promise<void> {
    const key = conversationKey(packId, threadId);
    if (live.has(key) || loading.has(key)) return;
    loading.add(key);
    try {
      // A fresh read, so the runner resumes the session the thread has now.
      const pack = await io.getPack(packId);
      const thread = pack.threads?.find((item) => item.id === threadId);
      if (!thread || thread.archivedAt || live.has(key)) return;
      live.set(key, {
        snapshot: {
          packId,
          threadId,
          packName: pack.name,
          title: thread.title,
          sessionId: thread.sessionId,
          chat: thread.chat,
          ...(thread.spend && { spend: thread.spend }),
        },
        api: null,
      });
      refreshLive();
    } finally {
      loading.delete(key);
    }
  }

  return {
    subscribeLive(listener: () => void) {
      listeners.live.add(listener);
      return () => void listeners.live.delete(listener);
    },
    live: () => liveList,
    subscribeStatus(listener: () => void) {
      listeners.status.add(listener);
      return () => void listeners.status.delete(listener);
    },
    statuses: () => statuses,
    subscribeApi(key: ConversationKey, listener: () => void) {
      let set = apiListeners.get(key);
      if (!set) apiListeners.set(key, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
        if (!set.size) apiListeners.delete(key);
      };
    },
    api: (key: ConversationKey) => live.get(key)?.api ?? null,
    get visible() {
      return visible;
    },

    /** The chat panel shows this conversation; it gets a runner if it has none. */
    show(packId: string, threadId: string): () => void {
      const key = conversationKey(packId, threadId);
      if (visible && visible !== key) remind(visible);
      visible = key;
      flagged.delete(key);
      // Status listeners also follow which conversation is visible, such as toasts.
      refreshStatus();
      void start(packId, threadId).catch(() => {});
      return () => {
        if (visible !== key) return;
        visible = null;
        remind(key);
        release(key);
        refreshStatus();
      };
    },

    /** Runners for the conversations that were working when CatKit last closed. */
    restore(): Promise<void> {
      let saved: unknown;
      try {
        saved = JSON.parse(io.storage().getItem(storageKey) ?? "[]");
      } catch {
        saved = [];
      }
      if (!Array.isArray(saved)) return Promise.resolve();
      return Promise.all(
        saved.map((item) => {
          const { packId, threadId } = (item ?? {}) as Record<string, unknown>;
          return typeof packId === "string" && typeof threadId === "string"
            ? start(packId, threadId).catch(() => {})
            : undefined;
        }),
      ).then(() => {});
    },

    publish(key: ConversationKey, api: unknown, report: RunnerReport): void {
      const entry = live.get(key);
      if (!entry) return;
      entry.api = api;
      const before = entry.report;
      entry.report = report;
      notifyApiSoon(key);
      if (
        before?.state === report.state &&
        before.approvals === report.approvals &&
        before.keepAlive === report.keepAlive &&
        before.resuming === report.resuming &&
        before.title === report.title &&
        sameDetail(before.detail, report.detail) &&
        before.blenderWait?.ahead === report.blenderWait?.ahead &&
        before.blenderWait?.label === report.blenderWait?.label
      )
        return;
      const status = (state: ConversationState) => statusOf(entry.snapshot, report, state);
      // Out of sight: another conversation is shown, or CatKit is behind another window.
      const hidden = key !== visible || !(io.seen?.() ?? true);
      if (hidden && report.approvals > (before?.approvals ?? 0))
        for (const listener of attention)
          listener({ kind: "approval", status: status("approval") });
      // Replaying a session isn't work: it ending is not a conversation finishing or failing.
      const wasWorking =
        (before?.state === "running" && !before.resuming) || before?.state === "approval";
      if (hidden && wasWorking && !report.keepAlive) {
        const kind = report.state === "failed" ? "failed" : "finished";
        flagged.set(key, status(kind));
        for (const listener of attention) listener({ kind, status: status(kind) });
      }
      refreshStatus();
      if (before?.keepAlive !== report.keepAlive) persist();
      if (!report.keepAlive) queueMicrotask(() => release(key));
    },

    /** CatKit's window came to the front: what ended in the visible conversation is seen. */
    windowFocused(): void {
      if (visible && flagged.delete(visible)) refreshStatus();
    },

    /** The user dismissed the finished mark without opening the conversation. */
    unflag(key: ConversationKey): void {
      if (flagged.delete(key)) refreshStatus();
    },

    onAttention(listener: (event: AttentionEvent) => void) {
      attention.add(listener);
      return () => void attention.delete(listener);
    },

    /**
     * A runner's tool changed its pack; the open pack and the pack list reload. `tool`
     * names it, and `turn` the agent turn it ran in, for the undo step its scene change
     * becomes: one step per turn.
     */
    packChanged(packId: string, tool?: string, turn?: string): void {
      for (const listener of changed) listener(packId, tool, turn);
    },
    /** A conversation's turn started (`turn`) or ended (none). */
    noteTurn(packId: string, threadId: string, turn: string | undefined): void {
      if (turn) turns.set(conversationKey(packId, threadId), turn);
      else turns.delete(conversationKey(packId, threadId));
    },
    turnOf(packId: string, threadId: string): string | undefined {
      return turns.get(conversationKey(packId, threadId));
    },
    onPackChanged(listener: (packId: string, tool?: string, turn?: string) => void) {
      changed.add(listener);
      return () => void changed.delete(listener);
    },
  };
}

export type ConversationRegistry = ReturnType<typeof createRegistry>;

/** Most urgent first, for the badge a pack shows in the pack switcher. */
const urgency: ConversationState[] = ["approval", "failed", "running", "finished"];
export function mostUrgent(states: ConversationState[]): ConversationState | null {
  return urgency.find((state) => states.includes(state)) ?? null;
}

/** How the pickers and status bar should show a runner, and whether it must stay mounted. */
export function runnerReport(runner: {
  title: string;
  /** `blenderWait` is set while its Blender job waits behind another conversation's. */
  agent: { status: string; pending: unknown[]; blenderWait?: BlenderWait | null };
  working: boolean;
  failed: boolean;
  queue: { queued: unknown[]; held: boolean };
  /** The builder's model and effort, and the thread's spend as last saved. */
  model?: string;
  reasoning?: ReasoningLevel | null;
  spend?: ThreadSpend | undefined;
}): RunnerReport {
  const approvals = runner.agent.pending.length;
  const draining = runner.queue.queued.length > 0 && !runner.queue.held && !runner.failed;
  const state = approvals
    ? "approval"
    : runner.working || draining
      ? "running"
      : runner.failed
        ? "failed"
        : "idle";
  return {
    state,
    approvals,
    keepAlive: approvals > 0 || runner.working || draining,
    ...(runner.agent.status === "resuming" && !approvals && { resuming: true }),
    title: runner.title,
    ...(runner.agent.blenderWait && { blenderWait: runner.agent.blenderWait }),
    ...(runner.model && {
      detail: {
        model: runner.model,
        reasoning: runner.reasoning ?? null,
        cost: threadCost(runner.spend),
      },
    }),
  };
}

/**
 * Which viewport serves a viewport request. The user's serves the conversation they are
 * looking at in the open pack, and Claude Code, which has no conversation; any
 * other conversation renders offscreen, so their view never jumps to its work. A shot
 * always does: it looks through a camera of its own, at a size the person's view hasn't.
 */
export function playgroundRoute(
  request: { packId: string; threadId?: string | undefined; command?: { type: string } },
  openPackId: string | null,
  visible: ConversationKey | null,
): "studio" | "offscreen" {
  if (request.packId !== openPackId || request.command?.type === "shot") return "offscreen";
  if (!request.threadId) return "studio";
  return conversationKey(request.packId, request.threadId) === visible ? "studio" : "offscreen";
}
