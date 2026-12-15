import { isCodexModel, isCurrentClaude } from "./models.ts";
import type { ChatEntry, Pack } from "./pack.ts";
import type { StepTiming } from "./run-timing.ts";
import type { WorkCheckpoint } from "./work-checkpoint.ts";

export type ChatScope =
  | { kind: "pack" }
  | { kind: "model"; itemId: string }
  | { kind: "scene"; itemId: string };

/** The title a new pack conversation starts with, until one is generated or chosen. */
export const defaultThreadTitle = "New chat";

export interface ChatThread {
  id: string;
  title: string;
  /**
   * Who wrote the title: CatKit's title model, or the user renaming it. Absent while the
   * thread keeps the title it was created with.
   */
  titleSource?: "auto" | "user";
  scope: ChatScope;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  sessionId: string | null;
  chat: ChatEntry[];
  usageByTurn?: ThreadTurnUsage[];
  spend?: ThreadSpend;
  /**
   * How far into each recent Eve session's stream its spend has been recorded. Opening a
   * conversation replays its whole stream, and anything at or below the mark was already
   * counted, however old: the per-turn and per-call records are capped and forget.
   */
  recordedStreams?: RecordedStream[];
  /**
   * The conversation's durable working notes. Each conversation keeps its own, so
   * two running in one pack don't overwrite each other's.
   */
  workCheckpoint?: WorkCheckpoint;
}

/** Usage of one model across a thread. `usd` is absent for plan-billed models. */
export type ModelSpend = {
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** What was billed; absent for plan-billed models. */
  usd?: number;
  /** The same usage at API prices, plan-billed or not. */
  apiUsd?: number;
};

/**
 * Tokens of a model call CatKit makes outside Eve's loop, such as a review or
 * web research. Neither Eve traces nor step usage see those calls, so their
 * tool results carry this.
 */
export type CallUsage = {
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
};

/**
 * Model calls CatKit makes in the background, outside Eve's loop and any tool
 * call: chat memory summaries, composer predictions and conversation titles.
 */
export const backgroundCallSources = ["memory", "prediction", "title"] as const;
export type BackgroundCallSource = (typeof backgroundCallSources)[number];

/** One background call, as the thread's call log keeps it for run reports. */
export type BackgroundCall = CallUsage & {
  source: BackgroundCallSource;
  startedAt: string;
  ms: number;
};

/** Running totals for the whole thread; usageByTurn keeps only recent turns. */
export type ThreadSpend = {
  /** Keyed by the provider model ID each step reported. */
  models: Record<string, ModelSpend>;
  images: { count: number; usd: number; callIds: string[] };
  /** Tripo generations and processing, billed in credits at $0.01. Absent until one is recorded. */
  models3d?: { count: number; usd: number; credits: number; callIds: string[] };
  /** Review and research calls already counted, so replayed results don't double count. */
  callIds?: string[];
  /** The part of `models` spent on background calls, by source. Absent before it was recorded. */
  background?: Partial<Record<BackgroundCallSource, ModelSpend>>;
};

/** What a thread cost: billed dollars, and plan-billed model usage at API prices. */
export type ThreadCost = {
  /** Billed models, images and 3D models; absent when nothing billed has run. */
  usd?: number;
  /** Plan-billed usage (Codex, OpenCode Go) at API prices; absent when there is none. */
  planUsd?: number;
};

export function threadCost(spend: ThreadSpend | undefined): ThreadCost {
  const models = Object.values(spend?.models ?? {});
  const metered =
    models.some((model) => model.usd !== undefined) ||
    Boolean(spend?.images.count) ||
    Boolean(spend?.models3d?.count);
  const usd =
    models.reduce((sum, model) => sum + (model.usd ?? 0), 0) +
    (spend?.images.usd ?? 0) +
    (spend?.models3d?.usd ?? 0);
  const planUsd = models.reduce(
    (sum, model) => sum + (model.usd === undefined ? (model.apiUsd ?? 0) : 0),
    0,
  );
  return { ...(metered && { usd }), ...(planUsd > 0 && { planUsd }) };
}

/**
 * Each model's real context window (Eve gets `eveWindowTokens`). Claude gets its
 * real 1M window: Anthropic's server-side context editing keeps the
 * prompt small instead (agent/lib/anthropic.ts), and Eve's own trimming would
 * edit history that Claude's preserved thinking rejects. GPT-6 models get the
 * 872K the Codex plan serves (`max_context_window` in Codex's model catalog,
 * 2026-10-09); the API's 1.05M window isn't available on the plan. Models CatKit
 * doesn't know get 200K.
 */
export function contextWindowTokens(providerModelId: string | undefined): number {
  if (isCurrentClaude(providerModelId)) return 1_000_000;
  if (isCodexModel(providerModelId)) return 872_000;
  return 200_000;
}

/**
 * Where Anthropic's server-side compaction summarizes a Claude conversation's older
 * turns. Haiku 5.5 bills every prompt token past 100K at 5x, so it compacts below
 * that. Sonnet, Opus and Fable are priced flat across their 1M window, so they keep
 * 400K, well past the API's 150K default: summaries lose the exact scripts, results
 * and reasoning a long build leans on, and cached rereads of a bigger prompt cost
 * less than working from a summary. Still under half the window, where quality holds.
 */
export function claudeCompactionTokens(providerModelId: string): number {
  return providerModelId.includes("haiku") ? 80_000 : 400_000;
}

/** Eve compacts a session once its prompt passes this share of the window it's given. */
export const eveCompactionShare = 0.75;

/**
 * Where a conversation's older turns get summarized. GPT-6 compacts at 250K, well
 * inside its window: every step rereads the whole prompt. In one Astra conversation
 * (2026-11-01), the median step took 25 s at 200–300K and 78 s at 400–500K, almost
 * all of it reading context. Others compact at Eve's share of their window.
 */
export function compactionTokens(providerModelId: string | undefined): number {
  if (isCurrentClaude(providerModelId)) return claudeCompactionTokens(providerModelId!);
  if (isCodexModel(providerModelId)) return 250_000;
  return contextWindowTokens(providerModelId) * eveCompactionShare;
}

/**
 * The window CatKit gives Eve. Eve reads it only to place its compaction point, so
 * models other than Claude get the window that puts that point at `compactionTokens`.
 * Claude keeps its real window: Anthropic compacts it first, server-side.
 */
export function eveWindowTokens(providerModelId: string | undefined): number {
  if (isCurrentClaude(providerModelId)) return contextWindowTokens(providerModelId);
  return Math.ceil(compactionTokens(providerModelId) / eveCompactionShare);
}

export type StepUsage = {
  turnId: string;
  stepIndex: number;
  /** From the run's model.started event; absent on usage saved before spend tracking. */
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  timing?: StepTiming;
  /** The CatKit turn the step ran in, which its Changes card totals. */
  catkitTurnId?: string;
};

/** An event's place in an Eve session's stream, as `streamMarkIndex` numbers it. */
export type StreamMark = { sessionId: string; index: number };
export type RecordedStream = { sessionId: string; through: number };

export type ThreadTurnUsage = {
  /** Absent on usage saved before session-aware grouping. */
  sessionId?: string | null;
  turnId: string;
  /** The CatKit turn these steps ran in; absent on usage saved before turns were recorded. */
  catkitTurnId?: string;
  steps: StepUsage[];
  /** The highest step recorded. Steps past the cap are counted in the spend but not kept. */
  lastStepIndex?: number;
  partial?: boolean;
};

/** A step's usage, from its model run's usage.recorded event, checked before it is saved. */
export function stepUsageFromEvent(data: Record<string, unknown> | undefined): StepUsage | null {
  const turnId = data?.turnId;
  const stepIndex = data?.stepIndex;
  const raw = data?.usage;
  if (
    typeof turnId !== "string" ||
    !turnId ||
    turnId.length > 120 ||
    !Number.isInteger(stepIndex) ||
    (stepIndex as number) < 0 ||
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw)
  )
    return null;
  const usage = raw as Record<string, unknown>;
  const values: Partial<Omit<StepUsage, "turnId" | "stepIndex">> = {};
  for (const key of [
    "inputTokens",
    "outputTokens",
    "cacheReadTokens",
    "cacheWriteTokens",
    "costUsd",
  ] as const) {
    const value = usage[key];
    if (
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      (key === "costUsd" || Number.isInteger(value))
    )
      values[key] = value;
  }
  if (Object.keys(values).length === 0) return null;
  return { turnId, stepIndex: stepIndex as number, ...values };
}

/**
 * Whether CatKit may title this thread on its own: a pack conversation still called
 * "New chat". Model and scene conversations are named after their item, and a title the
 * user chose is never replaced.
 */
export function autoTitleAllowed(thread: Pick<ChatThread, "title" | "titleSource" | "scope">) {
  return !thread.titleSource && thread.scope.kind === "pack" && thread.title === defaultThreadTitle;
}

/**
 * When a conversation last had something said in it: its last message, else when it
 * began. Opening one replays its usage and bumps `updatedAt`, so that can't order them.
 */
export function lastActivityAt(thread: Pick<ChatThread, "chat" | "createdAt">): number {
  const last = thread.chat.at(-1);
  return Date.parse(last?.createdAt ?? "") || Date.parse(thread.createdAt) || 0;
}

/** Conversations, the one with the latest message first. Equal times keep the newer one first. */
export function byRecentActivity<T extends Pick<ChatThread, "chat" | "createdAt">>(
  threads: readonly T[],
): T[] {
  return threads
    .map((thread, index) => ({ thread, index, time: lastActivityAt(thread) }))
    .sort((a, b) => b.time - a.time || b.index - a.index)
    .map((item) => item.thread);
}

export function sameScope(a: ChatScope, b: ChatScope): boolean {
  return a.kind === b.kind && (a.kind === "pack" || a.itemId === (b as typeof a).itemId);
}

/**
 * Whether `thread` is a conversation New can reuse instead of stacking another beside
 * it: nothing said and no agent session started (the first message is saved only when
 * Eve echoes it, after the session exists), still the title a new one starts with, and
 * the same scope.
 */
export function isUnusedThread(
  thread: Pick<ChatThread, "chat" | "title" | "titleSource" | "scope" | "archivedAt" | "sessionId">,
  scope: ChatScope,
  startingTitle: string,
): boolean {
  return (
    !thread.chat.length &&
    !thread.sessionId &&
    !thread.archivedAt &&
    !thread.titleSource &&
    thread.title === startingTitle &&
    sameScope(thread.scope, scope)
  );
}

/** A pack always has a conversation, and one that is open. The first has the pack's own ID. */
export function ensureChatThreads(pack: Pack): ChatThread[] {
  if (!pack.threads?.length) {
    pack.threads = [
      {
        id: pack.id,
        title: defaultThreadTitle,
        scope: { kind: "pack" },
        createdAt: pack.createdAt,
        updatedAt: pack.updatedAt,
        sessionId: null,
        chat: [],
      },
    ];
  }
  if (!pack.threads.some((thread) => thread.id === pack.activeThreadId && !thread.archivedAt))
    pack.activeThreadId = pack.threads.find((thread) => !thread.archivedAt)?.id ?? pack.id;
  return pack.threads;
}

export function activeChatThread(pack: Pack): ChatThread {
  return ensureChatThreads(pack).find((thread) => thread.id === pack.activeThreadId)!;
}

/** Small per-turn context; full project state stays in pack_context on demand. */
export function chatThreadContext(pack: Pack, thread: ChatThread, tagged: string[]) {
  const scope = thread.scope;
  const item =
    scope.kind === "model"
      ? pack.models.find((model) => model.id === scope.itemId)
      : scope.kind === "scene"
        ? pack.scenes.find((scene) => scene.id === scope.itemId)
        : undefined;
  if (scope.kind !== "pack" && !item)
    throw new Error(`This thread's ${scope.kind} was removed. Restore it or start another thread.`);
  return {
    catkitPackId: pack.id,
    catkitThreadId: thread.id,
    threadTitle: thread.title.slice(0, 120),
    threadScope: scope,
    scopeName: (item?.name ?? pack.name).slice(0, 120),
    packName: pack.name.slice(0, 120),
    styleNotes: pack.styleNotes.slice(0, 1200),
    modelCount: pack.models.length,
    sceneCount: pack.scenes.length,
    palettes: (pack.palettes ?? []).map(({ id, name }) => ({ id, name })).slice(0, 24),
    tagged: tagged.slice(0, 20).map((name) => name.slice(0, 120)),
  };
}
