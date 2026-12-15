/**
 * Speed, cost and outcome of one agent run, computed from Eve's session events.
 * Shared by scripts/run-report.ts, the eval reporter and tests.
 */
import {
  apiCostUsd,
  costAt,
  isPlanBilled,
  stepCostUsd,
  stepRates,
  type MeteredUsage,
} from "../src/shared/model-pricing.ts";
import type { StreamEvent } from "../src/shared/eve-stream.ts";
import { modelOutputEvents, type StepTiming } from "../src/shared/run-timing.ts";
import type {
  BackgroundCall,
  BackgroundCallSource,
  ThreadTurnUsage,
} from "../src/shared/chat-threads.ts";

/** One event of Eve's session stream (version 27), as readStreamLine gives it. */
export type ReportEvent = {
  type: string;
  scope?: StreamEvent["scope"];
  meta?: StreamEvent["meta"];
  data?: any;
};
/** An Eve trace span: execute_tool by call ID, or a step's chat (model) call. */
export type TraceSpan = {
  kind: "tool" | "model";
  start: number;
  end: number;
  callId?: string;
  turnId?: string;
  stepIndex?: number;
};
export type PackModel = {
  id: string;
  name: string;
  status: string;
  /** `threadId` names the conversation that saved it, when one did. */
  revisions: Array<{ createdAt: string; threadId?: string }>;
};
export type ReportContext = {
  run?: Record<string, unknown>;
  spans?: TraceSpan[];
  /** Pack models, to count revisions and fill statuses the events never showed. */
  models?: PackModel[];
  /** Image spend recorded by the app, by call ID, for outputs without costUsd. */
  imageSpend?: Record<string, number>;
  /** API-equivalent price per judged review that recorded no usage, measured separately. */
  reviewUsdEach?: number;
  timingSource?: string;
  /** The thread's chat memory summaries, composer predictions and titles during the run. */
  backgroundCalls?: BackgroundCall[];
};

export const categories = {
  blender: "Blender builds",
  render: "Previews and renders",
  reviewRender: "Review renders",
  reviewJudge: "Review judge calls",
  images: "Image generation",
  research: "Web research",
  playground: "Playground",
  other: "Other tools",
} as const;
export type Category = keyof typeof categories;

type Interval = [number, number];
type ToolRow = { calls: number; failed: number; ms: number };
type BackgroundRow = {
  calls: number;
  /** Summed call time; calls overlap each other and the run. */
  ms: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  /** At API prices, whether billed or plan-billed. */
  usd: number;
};
type ModelSpendRow = {
  /** Conductor steps, or calls for usage reported by tools such as reviews. */
  steps: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  /** API price; for plan-billed models what the same tokens would cost on the API. Absent without published rates. */
  usd?: number;
  planBilled?: true;
};

export type RunReport = {
  version: 1;
  run: Record<string, unknown> & {
    from: string;
    to: string;
    turns: string[];
    timingSource: string;
  };
  time: {
    /** First step start to last step end. */
    wallMs: number;
    /** Model calls, from their start to their last streamed output. */
    modelMs: number;
    /** Model call start to the end of its reasoning, including time to first token. */
    thinkingMs: number;
    /** Wall time with at least one tool running. */
    toolMs: number;
    compactionMs: number;
    /** Waiting for the user's approval or answer. */
    waitMs: number;
    /** Wall time in none of the above: event delivery, persistence, scheduling. */
    idleMs: number;
    /** Wall time per category while at least one of its calls ran. */
    tools: Record<Category, ToolRow>;
  };
  steps: number;
  toolCalls: number;
  failedToolCalls: number;
  compactions: {
    count: number;
    /** Compactions that took over a second, which means a summary model call. */
    summarized: number;
    ms: number;
    /** History size that triggered each summary; the summary call's usage is kept out of step usage. */
    summarizedInputTokens: number;
    /** Those tokens as uncached input at the model's rate: billed, but missing from step usage and cost. */
    estimatedUsd: number;
  };
  tokens: {
    input: number;
    uncachedInput: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    /** Visible reasoning text; Claude returns summarized thinking, so this undercounts it. */
    reasoningChars: number;
    /** Output tokens minus visible text and tool input at about 4 characters a token. */
    estimatedThinkingTokens: number;
    /** The largest single prompt, which context editing and compaction bound. */
    maxPrompt: number;
    /**
     * The smallest prompt: instructions, tool schemas, chat memory and the user's
     * message before any tool results. Absent in older reports.
     */
    minPrompt?: number;
    /** Input tokens per step. Absent in older reports. */
    meanPrompt?: number;
  };
  cost: {
    /** What the run was billed: metered model tokens, metered tool model calls and images. */
    totalUsd: number;
    /** Metered conductor steps. */
    modelUsd: number;
    /** Metered model calls tools reported, such as a Claude reviewer. */
    toolModelUsd: number;
    /** Metered background calls: chat memory summaries, composer predictions and titles. Absent in older reports. */
    backgroundUsd?: number;
    imageUsd: number;
    /** Plan-billed usage (Codex) at API prices: not billed per token, shown for comparison. */
    planBilledUsd: number;
    /** Judged reviews without recorded usage, at ReportContext.reviewUsdEach. */
    estimatedReviewUsd: number;
    /** totalUsd plus plan-billed and estimated usage at API prices. */
    apiEquivalentUsd: number;
    images: number;
    /** Steps whose prompt paid a long-prompt tier, such as Haiku 5.5 over 100K tokens. */
    longPromptSteps: number;
    /** The same tokens at each model's standard rates. */
    modelUsdAtStandardRates: number;
    /** Keyed by model ID, with " · <source>" for usage tools reported. */
    byModel: Record<string, ModelSpendRow>;
    planBilledModels: string[];
  };
  /**
   * Background calls by source, from the thread's call log. Absent in older
   * reports and for runs without a log: their spend was not recorded.
   */
  background?: Partial<Record<BackgroundCallSource, BackgroundRow>>;
  reviews: {
    total: number;
    byVerdict: Record<string, number>;
    byKind: Record<string, number>;
    /** The judge model's label when the review recorded it. */
    byReviewer: Record<string, number>;
    /** Reviews that recorded their judge's usage. */
    withUsage: number;
    byAsset: Record<string, number>;
    /** Models and references reviewers opened on their own; absent in older reports. */
    consulted?: number;
    /** Reviewer model calls: one per judged edit_model review or review call; absent in older reports. */
    judgeCalls?: number;
    /** Verdicts returned from an unchanged earlier review without a judge call; absent in older reports. */
    carriedOver?: number;
  };
  models: {
    total: number;
    ready: number;
    inProgress: number;
    revisions: number;
    list: Array<{ id: string; name: string; status: string; revisions: number }>;
  };
  script: {
    /** blender_create_model and blender_refine_model calls. */
    calls: number;
    codeCalls: number;
    editCalls: number;
    codeChars: number;
    editChars: number;
    chars: number;
    estimatedTokens: number;
  };
};

const charsPerToken = 4;
const time = (event: ReportEvent) => Date.parse(event.meta?.at ?? "");

export function unionMs(intervals: Interval[]): number {
  let total = 0;
  let end = -Infinity;
  for (const [start, stop] of [...intervals].sort((a, b) => a[0] - b[0])) {
    if (stop <= end) continue;
    total += stop - Math.max(start, end);
    end = stop;
  }
  return total;
}

export function toolCategory(name: string): Category {
  if (name === "blender_create_model" || name === "blender_refine_model") return "blender";
  if (name === "blender_inspect_model") return "render";
  if (name === "generate_reference_image") return "images";
  if (name === "web_search") return "research";
  if (/playground|play_model_clips|read_capture/.test(name)) return "playground";
  return "other";
}

/** Tool phases (output.timingMs) mapped to categories, in the order they run. */
const phaseCategory: Record<string, Category> = {
  blender: "blender",
  render: "render",
  reviewRender: "reviewRender",
  playback: "reviewRender",
  review: "reviewJudge",
  image: "images",
};

/** Lays a call's reported phases end to end from its start; the rest is the tool's own category. */
export function toolIntervals(
  name: string,
  start: number,
  end: number,
  phases: Record<string, number> = {},
): Array<[Category, Interval]> {
  const result: Array<[Category, Interval]> = [];
  let at = start;
  for (const [phase, ms] of Object.entries(phases)) {
    const category = phaseCategory[phase];
    if (!category || typeof ms !== "number") continue;
    const stop = Math.min(end, at + ms);
    if (stop > at) result.push([category, [at, stop]]);
    at = stop;
  }
  if (end > at) result.push([toolCategory(name), [at, end]]);
  return result;
}

/** One model run of a turn and the calls it requested, until the turn's next run or its end. */
type Step = {
  turnId: string;
  /** The run's place among its turn's model runs, from 0. */
  stepIndex: number;
  runId: string;
  modelId?: string;
  start: number;
  end?: number;
  modelStart: number;
  firstOutput?: number;
  lastOutput?: number;
  reasoningEnd?: number;
  usage?: Record<string, number>;
};
type Call = {
  name: string;
  input: any;
  ready: number;
  /** When Eve started it (`call.started`). */
  started?: number;
  start?: number;
  end?: number;
  /** The call's outcome: completed, failed, rejected, interrupted or abandoned. */
  status?: string;
  output?: any;
};

const string = (value: unknown) => (typeof value === "string" ? value : undefined);

/**
 * The turn each event belongs to. Most events name it in their scope; one that names
 * only its model run, context change or call gets the turn an earlier event gave that.
 */
function turnsOf(events: readonly ReportEvent[]): Array<string | undefined> {
  const owners = new Map<string, string>();
  const keys = (event: ReportEvent) => {
    const { scope, data } = event;
    return [
      ["run", scope?.runId ?? string(data?.runId) ?? string(data?.owner?.runId)],
      ["change", scope?.changeId ?? string(data?.changeId) ?? string(data?.owner?.changeId)],
      ["call", string(data?.callId) ?? string(data?.owner?.callId)],
    ].flatMap(([kind, id]) => (id ? [`${kind}:${id}`] : []));
  };
  return events.map((event) => {
    const turnId =
      event.scope?.turnId ?? string(event.data?.turnId) ?? string(event.data?.owner?.turnId);
    if (turnId) {
      for (const key of keys(event)) owners.set(key, turnId);
      return turnId;
    }
    for (const key of keys(event)) if (owners.has(key)) return owners.get(key);
    return undefined;
  });
}

/** Keeps events of the chosen turns and time range. */
export function selectEvents(
  events: ReportEvent[],
  options: { turns?: string[]; from?: string; to?: string },
): ReportEvent[] {
  const from = options.from ? Date.parse(options.from) : -Infinity;
  const to = options.to ? Date.parse(options.to) : Infinity;
  const turns = options.turns && new Set(options.turns);
  const owners = turns && turnsOf(events);
  return events.filter((event, index) => {
    const at = time(event);
    if (!(at >= from && at <= to)) return false;
    return !turns || turns.has(owners![index] ?? "");
  });
}

/** How long after a run's last event its summaries may still be draining. */
export const backgroundTailMs = 10 * 60_000;

/**
 * Background calls that started in the run, from its first selected event until
 * the thread's next turn starts. Summaries of a turn finish after it ends, and a
 * prediction follows it, so the window runs on to the next turn, or for
 * backgroundTailMs after a thread's last turn. An explicit end time replaces both.
 */
export function selectBackgroundCalls(
  calls: BackgroundCall[],
  selected: ReportEvent[],
  /** When each of the thread's turns started, in any session. */
  turnStarts: number[],
  to?: string,
): BackgroundCall[] {
  const times = selected.map(time).filter(Number.isFinite);
  if (!times.length) return [];
  const from = Math.min(...times);
  const last = Math.max(...times);
  const next = Math.min(...turnStarts.filter((at) => at > last));
  const until = to ? Date.parse(to) : Number.isFinite(next) ? next : last + backgroundTailMs;
  return calls.filter((call) => {
    const at = Date.parse(call.startedAt);
    return at >= from && at < until;
  });
}

/** Start times of turns in events and in usage the app recorded. */
export function turnStarts(events: ReportEvent[], turns: ThreadTurnUsage[] = []): number[] {
  return [
    ...events.filter((event) => event.type === "turn.started").map(time),
    ...turns.flatMap((turn) => {
      const first = turn.steps.find((step) => step.timing)?.timing;
      return first ? [Date.parse(first.startedAt)] : [];
    }),
  ].filter(Number.isFinite);
}

/** The IDs a session numbers from 0 (turn_0, run_0, …), which repeat across sessions. */
const sessionKeys = ["turnId", "runId", "changeId"] as const;

function prefixed<T extends Record<string, unknown> | undefined>(value: T, prefix: string): T {
  if (!value || typeof value !== "object") return value;
  const next: Record<string, unknown> = { ...value };
  for (const key of sessionKeys)
    if (typeof next[key] === "string") next[key] = `${prefix}${next[key] as string}`;
  return next as T;
}

/**
 * The events of several sessions in time order. Sessions each count turns from
 * turn_0 and model runs from run_0, so those IDs get a "<session>:" prefix; an
 * attached session can repeat events, which share their stream position.
 */
export function mergeSessions(
  sessions: ReadonlyArray<{ sessionId?: string | undefined; events: readonly unknown[] }>,
): ReportEvent[] {
  const seen = new Set<string>();
  return sessions
    .flatMap((session) =>
      (session.events as ReportEvent[]).flatMap((event): ReportEvent[] => {
        const position = event.meta?.position;
        const id = position && `${session.sessionId ?? ""}:${position.line}.${position.index}`;
        if (id && seen.has(id)) return [];
        if (id) seen.add(id);
        const prefix = `${session.sessionId ?? ""}:`;
        const data = event.data as Record<string, unknown> | undefined;
        return [
          {
            ...event,
            ...(event.scope && { scope: prefixed(event.scope, prefix) }),
            data:
              data && typeof data === "object"
                ? {
                    ...prefixed(data, prefix),
                    ...(data.owner && typeof data.owner === "object"
                      ? { owner: prefixed(data.owner as Record<string, unknown>, prefix) }
                      : {}),
                  }
                : data,
          },
        ];
      }),
    )
    .sort((a, b) => time(a) - time(b));
}

/** Turn IDs such as turn_0 from "0-2", "0,3" or "turn_1". */
export function parseTurns(value: string): string[] {
  return value.split(",").flatMap((part) => {
    const range = part.trim().match(/^(?:turn_)?(\d+)-(?:turn_)?(\d+)$/);
    if (range) {
      const [first, last] = [Number(range[1]), Number(range[2])];
      return Array.from({ length: last - first + 1 }, (_, index) => `turn_${first + index}`);
    }
    const one = part.trim();
    return one ? [/^\d+$/.test(one) ? `turn_${one}` : one] : [];
  });
}

/**
 * Per-model verdicts: edit_model's readyReview or blockoutReview, or each model of
 * a review call, which judges them all in one reviewer call.
 */
function reviewsIn(output: any): Array<{ kind: string; review: any }> {
  if (!output || typeof output !== "object") return [];
  if (Array.isArray(output.reviews))
    return output.reviews.flatMap((review: any) =>
      review && typeof review.verdict === "string"
        ? [{ kind: output.mode === "blockout" ? "blockout" : "ready", review }]
        : [],
    );
  return Object.entries(output).flatMap(([key, value]: [string, any]) =>
    key.endsWith("Review") &&
    value &&
    typeof value === "object" &&
    typeof value.verdict === "string"
      ? [{ kind: key.replace(/Review$/, ""), review: value }]
      : [],
  );
}

/**
 * Reviewer model calls a result made, with the usage they reported: one per review
 * call, or per edit_model review the automatic checks or an earlier verdict did not settle.
 */
function judgeCallsIn(output: any): Array<{ kind: string; usage?: any }> {
  if (Array.isArray(output?.reviews)) {
    const kind = output.mode === "blockout" ? "blockout" : "ready";
    return output.usage || typeof output.judgeMs === "number"
      ? [{ kind, ...(output.usage ? { usage: output.usage } : {}) }]
      : [];
  }
  return reviewsIn(output).flatMap(({ kind, review }) =>
    review.usage ||
    (review.verdict !== "unavailable" &&
      review.reviewer !== "CatKit checks" &&
      review.carriedOver !== true)
      ? [{ kind, ...(review.usage ? { usage: review.usage } : {}) }]
      : [],
  );
}

/**
 * Every per-model review the run's tools returned, in order, from edit_model and
 * review calls alike: what the builder was told.
 */
export function runReviews(events: ReportEvent[]) {
  return events.flatMap((event) =>
    event.type === "call.settled"
      ? reviewsIn(event.data?.output).map(({ kind, review }) => ({
          at: event.meta?.at ?? "",
          kind,
          ...(typeof review.name === "string" ? { model: review.name } : {}),
          verdict: String(review.verdict),
          reviewer: typeof review.reviewer === "string" ? review.reviewer : "unrecorded",
          // A verdict for an unchanged revision, returned without a judge call.
          ...(review.carriedOver === true ? { carriedOver: true } : {}),
          defects: Array.isArray(review.defects) ? review.defects.map(String) : [],
          ...(typeof review.reason === "string" ? { reason: review.reason } : {}),
        }))
      : [],
  );
}

export function buildRunReport(events: ReportEvent[], context: ReportContext = {}): RunReport {
  const sorted = events.filter((event) => Number.isFinite(time(event)));
  const steps: Step[] = [];
  const runs = new Map<string, Step>();
  const runsPerTurn = new Map<string, number>();
  // Compaction summarizes with a model run of its own, owned by the context change.
  const summaryRuns = new Map<string, string>();
  const calls = new Map<string, Call>();
  const compactions: Array<{ start: number; end: number; tokens: number; modelId?: string }> = [];
  const waits: Interval[] = [];
  let current: Step | undefined;
  let last: Step | undefined;
  let compacting:
    | { changeId?: string; start: number; tokens: number; modelId?: string }
    | undefined;
  let waitingSince: number | undefined;
  let reasoningChars = 0;
  let visibleChars = 0;
  const end = (at: number) => {
    if (current) current.end = at;
    current = undefined;
  };

  for (const event of sorted) {
    const at = time(event);
    const data = event.data ?? {};
    switch (event.type) {
      // A step is one model run of a turn; it ends when the turn asks for the next or ends.
      case "model.requested": {
        const turnId = string(data.owner?.turnId);
        const runId = string(data.runId);
        if (!runId) break;
        if (!turnId) {
          if (typeof data.owner?.changeId === "string") summaryRuns.set(runId, data.owner.changeId);
          break;
        }
        end(at);
        const stepIndex = runsPerTurn.get(turnId) ?? 0;
        runsPerTurn.set(turnId, stepIndex + 1);
        current = {
          turnId,
          stepIndex,
          runId,
          start: at,
          modelStart: at,
        };
        steps.push(current);
        runs.set(runId, current);
        last = current;
        break;
      }
      case "model.started": {
        const modelId = string(data.modelId);
        const step = runs.get(data.runId);
        if (step && modelId) step.modelId = modelId;
        if (compacting && modelId && summaryRuns.get(data.runId) === compacting.changeId)
          compacting.modelId = modelId;
        break;
      }
      case "usage.recorded": {
        // Only a step's own run counts as its usage; compaction's summary is estimated below.
        const step = runs.get(data.owner?.runId);
        if (step && data.usage && typeof data.usage === "object") step.usage = data.usage;
        break;
      }
      case "context.started":
        if (data.kind !== "compaction") break;
        compacting = {
          ...(typeof data.changeId === "string" ? { changeId: data.changeId } : {}),
          start: at,
          tokens: typeof data.trigger?.inputTokens === "number" ? data.trigger.inputTokens : 0,
          ...((current ?? last)?.modelId ? { modelId: (current ?? last)!.modelId } : {}),
        };
        break;
      case "context.settled":
        if (data.kind !== "compaction") break;
        if (compacting && data.outcome === "completed")
          compactions.push({ ...compacting, end: at });
        compacting = undefined;
        // A compaction before the step's model call delays it.
        if (current && current.firstOutput === undefined)
          current.modelStart = Math.max(current.modelStart, at);
        break;
      case "interaction.opened":
        waitingSince ??= at;
        break;
      case "interaction.settled":
        if (waitingSince !== undefined) waits.push([waitingSince, at]);
        waitingSince = undefined;
        // Approved or answered calls run from now.
        for (const call of calls.values()) if (call.end === undefined) call.ready = at;
        break;
      case "call.requested": {
        const callId = string(data.callId);
        const name = string(data.capability?.name);
        if (!callId || !name) break;
        calls.set(callId, {
          name: data.capability.kind === "skill" ? "load_skill" : name,
          input: data.input,
          ready: at,
        });
        visibleChars += JSON.stringify(data.input ?? {}).length;
        break;
      }
      case "call.started": {
        const call = calls.get(data.callId);
        if (call && call.end === undefined) call.started = at;
        break;
      }
      case "call.settled": {
        const call = calls.get(data.callId);
        if (!call || call.end !== undefined) break;
        // Eve starts a step's calls once the model's output ends (see createStepClock),
        // and says so with call.started.
        const step = current ?? last;
        call.start =
          call.started ?? Math.max(call.ready, step?.lastOutput ?? step?.start ?? call.ready);
        call.end = at;
        call.status = typeof data.outcome === "string" ? data.outcome : "completed";
        call.output = data.output;
        // A call approved in an earlier step runs before this step's model call.
        if (current && current.firstOutput === undefined)
          current.modelStart = Math.max(current.modelStart, at);
        break;
      }
      case "turn.settled":
        end(at);
        break;
    }
    if (current && modelOutputEvents.has(event.type)) {
      current.firstOutput ??= at;
      current.lastOutput = at;
      if (event.type === "content.completed" && data.kind === "reasoning") {
        current.reasoningEnd = at;
        reasoningChars += String(data.value ?? "").length;
      }
      if (event.type === "content.completed" && data.kind === "text")
        visibleChars += String(data.value ?? "").length;
    }
  }

  // Trace spans, when present, replace stream-derived call and model timings.
  for (const span of context.spans ?? []) {
    if (span.kind === "tool" && span.callId) {
      const call = calls.get(span.callId);
      if (call?.end !== undefined) Object.assign(call, { start: span.start, end: span.end });
    }
    if (span.kind === "model") {
      const step = steps.find(
        (item) => item.turnId === span.turnId && item.stepIndex === span.stepIndex,
      );
      if (step) Object.assign(step, { modelStart: span.start, lastOutput: span.end });
    }
  }

  const done = steps.filter((step) => step.end !== undefined);
  const finished = [...calls.values()].filter((call) => call.end !== undefined);
  const first = Math.min(...done.map((step) => step.start));
  const lastEnd = Math.max(...done.map((step) => step.end!));
  const wallMs = done.length ? lastEnd - first : 0;

  const model: Interval[] = [];
  const thinking: Interval[] = [];
  for (const step of done) {
    const end = step.lastOutput ?? step.end!;
    if (end > step.modelStart) model.push([step.modelStart, end]);
    if (step.reasoningEnd !== undefined && step.reasoningEnd > step.modelStart)
      thinking.push([step.modelStart, Math.min(step.reasoningEnd, end)]);
  }

  const byCategory = Object.fromEntries(
    Object.keys(categories).map((key) => [
      key,
      { calls: 0, failed: 0, intervals: [] as Interval[] },
    ]),
  ) as Record<Category, { calls: number; failed: number; intervals: Interval[] }>;
  const toolSpans: Interval[] = [];
  for (const call of finished) {
    toolSpans.push([call.start!, call.end!]);
    const parts = toolIntervals(
      call.name,
      call.start!,
      call.end!,
      call.output?.timingMs ?? reviewsIn(call.output)[0]?.review.timingMs,
    );
    for (const [category, interval] of parts) byCategory[category].intervals.push(interval);
    // A call counts in every category it spent time in, and always in its own.
    for (const category of new Set([toolCategory(call.name), ...parts.map(([key]) => key)])) {
      byCategory[category].calls += 1;
      if (call.status === "failed") byCategory[category].failed += 1;
    }
  }
  const summaries = compactions.filter((item) => item.end - item.start > 1000);
  const compactionSpans = compactions.map(({ start, end }): Interval => [start, end]);
  const busy = unionMs([...model, ...toolSpans, ...compactionSpans, ...waits]);

  // Tokens and cost.
  const byModel: Record<string, ModelSpendRow> = {};
  const planBilled = new Set<string>();
  const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, maxPrompt: 0 };
  const spend = {
    model: 0,
    toolModel: 0,
    background: 0,
    planBilled: 0,
    standard: 0,
    longPromptSteps: 0,
  };
  const addUsage = (
    modelId: string | undefined,
    raw: Record<string, unknown>,
    source?: string,
    bucket: "toolModel" | "background" = "toolModel",
  ) => {
    const number = (key: string) => (typeof raw[key] === "number" ? (raw[key] as number) : 0);
    const usage: Required<MeteredUsage> = {
      inputTokens: number("inputTokens"),
      outputTokens: number("outputTokens"),
      cacheReadTokens: number("cacheReadTokens"),
      cacheWriteTokens: number("cacheWriteTokens"),
    };
    const id = modelId ?? "unknown";
    const row = (byModel[source ? `${id} · ${source}` : id] ??= {
      steps: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    });
    row.steps += 1;
    row.inputTokens += usage.inputTokens;
    row.cacheReadTokens += usage.cacheReadTokens;
    row.cacheWriteTokens += usage.cacheWriteTokens;
    row.outputTokens += usage.outputTokens;
    const api = apiCostUsd(modelId, usage);
    if (api !== undefined) row.usd = (row.usd ?? 0) + api;
    if (isPlanBilled(modelId)) {
      planBilled.add(id);
      row.planBilled = true;
      spend.planBilled += api ?? 0;
      return usage;
    }
    // A model CatKit has no rates for.
    if (api === undefined) return usage;
    if (source) spend[bucket] += api;
    else {
      spend.model += stepCostUsd(modelId, usage) ?? 0;
      const standard = stepRates(modelId, 0)!;
      if (stepRates(modelId, usage.inputTokens) !== standard) spend.longPromptSteps += 1;
      spend.standard += costAt(standard, usage);
    }
    return usage;
  };
  let minPrompt = Infinity;
  let meteredSteps = 0;
  for (const step of done) {
    if (!step.usage) continue;
    const usage = addUsage(step.modelId, step.usage);
    meteredSteps += 1;
    minPrompt = Math.min(minPrompt, usage.inputTokens);
    tokens.input += usage.inputTokens;
    tokens.maxPrompt = Math.max(tokens.maxPrompt, usage.inputTokens);
    tokens.output += usage.outputTokens;
    tokens.cacheRead += usage.cacheReadTokens;
    tokens.cacheWrite += usage.cacheWriteTokens;
  }
  // Tools that call a model themselves (reviews, research) report its usage.
  let reviewsWithUsage = 0;
  let unpricedReviews = 0;
  let judgeCalls = 0;
  for (const call of finished) {
    const judged = judgeCallsIn(call.output);
    // A review call's own usage is its judge call's.
    const reported: Array<[unknown, string]> = Array.isArray(call.output?.reviews)
      ? []
      : [[call.output?.usage, call.name]];
    for (const { kind, usage } of judged) {
      judgeCalls += 1;
      reported.push([usage, `${kind} reviews`]);
      if (usage) reviewsWithUsage += 1;
      else unpricedReviews += 1;
    }
    for (const [usage, source] of reported)
      if (usage && typeof usage === "object" && typeof (usage as any).modelId === "string")
        addUsage((usage as any).modelId, usage as Record<string, unknown>, source);
  }
  const estimatedReviewUsd = unpricedReviews * (context.reviewUsdEach ?? 0);
  const backgroundLabels: Record<BackgroundCallSource, string> = {
    memory: "chat memory",
    prediction: "composer prediction",
    title: "conversation title",
  };
  let background: RunReport["background"];
  for (const call of context.backgroundCalls ?? []) {
    const usage = addUsage(
      call.modelId,
      call,
      backgroundLabels[call.source] ?? call.source,
      "background",
    );
    const row = ((background ??= {})[call.source] ??= {
      calls: 0,
      ms: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      usd: 0,
    });
    row.calls += 1;
    row.ms += call.ms;
    row.inputTokens += usage.inputTokens;
    row.cacheReadTokens += usage.cacheReadTokens;
    row.cacheWriteTokens += usage.cacheWriteTokens;
    row.outputTokens += usage.outputTokens;
    row.usd += apiCostUsd(call.modelId, usage) ?? 0;
  }
  let imageUsd = 0;
  let images = 0;
  for (const [callId, call] of calls) {
    if (call.name !== "generate_reference_image" || call.status !== "completed") continue;
    images += 1;
    const usd = call.output?.costUsd;
    imageUsd += typeof usd === "number" ? usd : (context.imageSpend?.[callId] ?? 0);
  }

  // Reviews and model status at the end of the run.
  const reviews: RunReport["reviews"] = {
    total: 0,
    byVerdict: {},
    byKind: {},
    byReviewer: {},
    withUsage: reviewsWithUsage,
    byAsset: {},
    consulted: 0,
    judgeCalls,
    carriedOver: 0,
  };
  const statuses = new Map<string, { name: string; status: string }>();
  for (const call of finished) {
    const output = call.output;
    // Model records (plan_model, edit_model) and build results (modelId) carry the status.
    const id = Array.isArray(output?.revisions) ? output.id : output?.modelId;
    if (typeof id === "string" && typeof output.status === "string")
      statuses.set(id, {
        name: String(output.name ?? statuses.get(id)?.name ?? id),
        status: output.status,
      });
    for (const { kind, review } of reviewsIn(output)) {
      const count = (record: Record<string, number>, key: string) =>
        (record[key] = (record[key] ?? 0) + 1);
      // A review call's models carry their own status.
      if (typeof review.modelId === "string" && typeof review.status === "string")
        statuses.set(review.modelId, {
          name: String(review.name ?? review.modelId),
          status: review.status,
        });
      if (review.carriedOver === true) reviews.carriedOver = (reviews.carriedOver ?? 0) + 1;
      reviews.total += 1;
      count(reviews.byVerdict, review.verdict);
      count(reviews.byKind, kind);
      count(
        reviews.byReviewer,
        typeof review.reviewer === "string" ? review.reviewer : "unrecorded",
      );
      count(
        reviews.byAsset,
        String(review.name ?? output.name ?? call.input?.modelId ?? "unknown"),
      );
      if (Array.isArray(review.consulted))
        reviews.consulted = (reviews.consulted ?? 0) + review.consulted.length;
    }
    if (Array.isArray(output?.reviews) && Array.isArray(output.consulted))
      reviews.consulted = (reviews.consulted ?? 0) + output.consulted.length;
  }
  const to = done.length ? lastEnd : Date.now();
  const from = done.length ? first : to;
  const inRange = (at: string) => Date.parse(at) >= from && Date.parse(at) <= to;
  // Another conversation may revise models in the pack during the run; a revision
  // that names its conversation counts only for that one.
  const threadId = typeof context.run?.threadId === "string" ? context.run.threadId : undefined;
  const ours = (rev: PackModel["revisions"][number]) =>
    inRange(rev.createdAt) && (!rev.threadId || !threadId || rev.threadId === threadId);
  const list = (context.models ?? [])
    .filter((item) => statuses.has(item.id) || item.revisions.some(ours))
    .map((item) => ({
      id: item.id,
      name: item.name,
      status: statuses.get(item.id)?.status ?? item.status,
      revisions: item.revisions.filter(ours).length,
    }));
  if (!context.models)
    for (const [id, { name, status }] of statuses) list.push({ id, name, status, revisions: 0 });

  // Script volume sent to Blender builds.
  const script = { calls: 0, codeCalls: 0, editCalls: 0, codeChars: 0, editChars: 0 };
  for (const call of calls.values()) {
    if (toolCategory(call.name) !== "blender") continue;
    script.calls += 1;
    if (typeof call.input?.code === "string") {
      script.codeCalls += 1;
      script.codeChars += call.input.code.length;
    }
    if (Array.isArray(call.input?.edits)) {
      script.editCalls += 1;
      for (const edit of call.input.edits)
        script.editChars += String(edit?.oldText ?? "").length + String(edit?.newText ?? "").length;
    }
  }
  const scriptChars = script.codeChars + script.editChars;

  return {
    version: 1,
    run: {
      ...context.run,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      turns: [...new Set(done.map((step) => step.turnId))],
      timingSource: context.timingSource ?? (context.spans?.length ? "eve-traces" : "eve-events"),
    },
    time: {
      wallMs,
      modelMs: unionMs(model),
      thinkingMs: unionMs(thinking),
      toolMs: unionMs(toolSpans),
      compactionMs: unionMs(compactionSpans),
      waitMs: unionMs(waits),
      idleMs: Math.max(0, wallMs - busy),
      tools: Object.fromEntries(
        Object.entries(byCategory).map(([key, row]) => [
          key,
          { calls: row.calls, failed: row.failed, ms: unionMs(row.intervals) },
        ]),
      ) as Record<Category, ToolRow>,
    },
    steps: done.length,
    toolCalls: finished.length,
    failedToolCalls: finished.filter((call) => call.status === "failed").length,
    compactions: {
      count: compactions.length,
      summarized: summaries.length,
      ms: unionMs(compactionSpans),
      summarizedInputTokens: Math.round(summaries.reduce((sum, item) => sum + item.tokens, 0)),
      estimatedUsd: summaries.reduce(
        (sum, item) =>
          sum + (item.tokens * (stepRates(item.modelId, item.tokens)?.input ?? 0)) / 1e6,
        0,
      ),
    },
    tokens: {
      ...tokens,
      uncachedInput: Math.max(0, tokens.input - tokens.cacheRead - tokens.cacheWrite),
      minPrompt: meteredSteps ? minPrompt : 0,
      meanPrompt: meteredSteps ? Math.round(tokens.input / meteredSteps) : 0,
      reasoningChars,
      estimatedThinkingTokens: Math.max(
        0,
        Math.round(tokens.output - visibleChars / charsPerToken),
      ),
    },
    cost: {
      totalUsd: spend.model + spend.toolModel + spend.background + imageUsd,
      modelUsd: spend.model,
      toolModelUsd: spend.toolModel,
      backgroundUsd: spend.background,
      imageUsd,
      planBilledUsd: spend.planBilled,
      estimatedReviewUsd,
      apiEquivalentUsd:
        spend.model +
        spend.toolModel +
        spend.background +
        imageUsd +
        spend.planBilled +
        estimatedReviewUsd,
      images,
      longPromptSteps: spend.longPromptSteps,
      modelUsdAtStandardRates: spend.standard,
      byModel,
      planBilledModels: [...planBilled],
    },
    ...(background ? { background } : {}),
    reviews,
    models: {
      total: list.length,
      ready: list.filter((item) => item.status === "ready").length,
      inProgress: list.filter((item) => item.status !== "ready").length,
      revisions: list.reduce((sum, item) => sum + item.revisions, 0),
      list,
    },
    script: {
      ...script,
      chars: scriptChars,
      estimatedTokens: Math.round(scriptChars / charsPerToken),
    },
  };
}

/**
 * Stream events rebuilt from usage the app recorded, for runs whose Eve events
 * are gone. Timing saved before the step-clock fix counted each tool from its
 * announcement, so model time there is too low and tool time too high.
 */
export function eventsFromUsage(turns: ThreadTurnUsage[]): ReportEvent[] {
  const events: ReportEvent[] = [];
  const event = (
    type: string,
    at: number,
    data: Record<string, unknown>,
    scope: ReportEvent["scope"],
  ) => events.push({ type, scope, meta: { at: new Date(at).toISOString() }, data });
  let previousEnd = 0;
  for (const turn of turns) {
    const { turnId } = turn;
    for (const step of turn.steps) {
      const timing: StepTiming | undefined = step.timing;
      const start = timing ? Date.parse(timing.startedAt) : previousEnd;
      const end = timing ? start + timing.ms : start;
      const runId = `${turnId}:run_${step.stepIndex}`;
      const scope = { turnId, runId };
      event("model.requested", start, { runId, owner: { turnId } }, scope);
      if (step.modelId) event("model.started", start, { runId, modelId: step.modelId }, scope);
      if (timing?.compactionMs) {
        const changeId = `${runId}:compaction`;
        event("context.started", start, { changeId, kind: "compaction", turnId }, { turnId });
        event(
          "context.settled",
          start + timing.compactionMs,
          { changeId, kind: "compaction", outcome: "completed" },
          { turnId },
        );
      }
      const tools = timing?.tools ?? [];
      const modelEnd = end - Math.max(0, ...tools.map((tool) => tool.ms));
      event(
        "content.completed",
        modelEnd,
        { partId: `${runId}:text`, runId, kind: "text", phase: "reply", value: "" },
        scope,
      );
      event(
        "usage.recorded",
        modelEnd,
        {
          owner: { runId },
          kind: "model",
          usage: {
            inputTokens: step.inputTokens,
            outputTokens: step.outputTokens,
            cacheReadTokens: step.cacheReadTokens,
            cacheWriteTokens: step.cacheWriteTokens,
          },
        },
        scope,
      );
      tools.forEach((tool, index) => {
        const callId = `${runId}:${index}`;
        event(
          "call.requested",
          modelEnd,
          { callId, owner: { runId }, capability: { kind: "tool", name: tool.name }, input: {} },
          scope,
        );
        event("call.started", modelEnd, { callId }, scope);
        event(
          "call.settled",
          modelEnd + tool.ms,
          { callId, outcome: "completed", output: { timingMs: tool.phases ?? {} } },
          scope,
        );
      });
      previousEnd = end;
    }
    // The turn ends with its last step; a later step's start ends an earlier one.
    event("turn.settled", previousEnd, { turnId, outcome: "completed" }, { turnId });
  }
  return events.sort((a, b) => time(a) - time(b));
}

// Formatting.

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const minutes = (ms: number) => `${(ms / 60_000).toFixed(1)} min`;
const usd = (value: number) => `$${value.toFixed(value < 1 ? 4 : 3)}`;
const count = (value: number) => Math.round(value).toLocaleString("en-US");
const share = (ms: number, wall: number) => (wall ? `${((ms / wall) * 100).toFixed(1)}%` : "-");

function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, index) => Math.max(...rows.map((row) => row[index]!.length)));
  return rows
    .map((row) =>
      row
        .map((cell, index) => (index ? cell.padStart(widths[index]!) : cell.padEnd(widths[index]!)))
        .join("  "),
    )
    .join("\n");
}

export function formatReport(report: RunReport): string {
  const { time: t, tokens, cost } = report;
  const lines = [
    `${String(report.run.pack ?? report.run.sessionId ?? "Run")}${report.run.thread ? ` · ${String(report.run.thread)}` : ""}`,
    `${report.run.from} to ${report.run.to} · turns ${report.run.turns.join(", ")} · timing from ${report.run.timingSource}`,
    "",
    table([
      ["Time", "", "of wall"],
      ["Wall clock", `${seconds(t.wallMs)} (${minutes(t.wallMs)})`, "100%"],
      ["Model calls", seconds(t.modelMs), share(t.modelMs, t.wallMs)],
      ["  thinking", seconds(t.thinkingMs), share(t.thinkingMs, t.wallMs)],
      ["Tools", seconds(t.toolMs), share(t.toolMs, t.wallMs)],
      ...Object.entries(categories)
        .filter(([key]) => t.tools[key as Category].calls)
        .map(([key, label]) => {
          const row = t.tools[key as Category];
          return [`  ${label} (${row.calls} calls)`, seconds(row.ms), share(row.ms, t.wallMs)];
        }),
      [
        `Compaction (${report.compactions.count})`,
        seconds(t.compactionMs),
        share(t.compactionMs, t.wallMs),
      ],
      ["Waiting for user", seconds(t.waitMs), share(t.waitMs, t.wallMs)],
      ["Idle and overhead", seconds(t.idleMs), share(t.idleMs, t.wallMs)],
    ]),
    "",
    `Steps ${report.steps} · tool calls ${report.toolCalls} (${report.failedToolCalls} failed) · compactions ${report.compactions.count} (${report.compactions.summarized} summarized)`,
    `Tokens: ${count(tokens.input)} input (${count(tokens.cacheRead)} cache read, ${count(tokens.cacheWrite)} cache write, ${count(tokens.uncachedInput)} uncached) · ${count(tokens.output)} output (~${count(tokens.estimatedThinkingTokens)} thinking)`,
    `Prompt per step: largest ${count(tokens.maxPrompt)}` +
      (tokens.meanPrompt !== undefined
        ? `, mean ${count(tokens.meanPrompt)}, smallest ${count(tokens.minPrompt ?? 0)}`
        : ""),
    `Cost billed: ${usd(cost.totalUsd)} = model steps ${usd(cost.modelUsd)}` +
      (cost.toolModelUsd ? ` + tool model calls ${usd(cost.toolModelUsd)}` : "") +
      (cost.backgroundUsd ? ` + background calls ${usd(cost.backgroundUsd)}` : "") +
      ` + ${cost.images} image${cost.images === 1 ? "" : "s"} ${usd(cost.imageUsd)}` +
      (cost.longPromptSteps
        ? ` · ${cost.longPromptSteps} long-prompt steps; ${usd(cost.modelUsdAtStandardRates)} at standard rates`
        : ""),
    `API-equivalent: ${usd(cost.apiEquivalentUsd)}` +
      (cost.planBilledUsd || cost.planBilledModels.length
        ? ` · plan-billed ${cost.planBilledModels.join(", ")} at API prices ${usd(cost.planBilledUsd)}`
        : "") +
      (cost.estimatedReviewUsd
        ? ` · unrecorded reviews (est.) ${usd(cost.estimatedReviewUsd)}`
        : ""),
    report.background
      ? `Background calls: ${Object.entries(report.background)
          .map(
            ([source, row]) =>
              `${source} ${count(row.calls)} calls, ${count(row.inputTokens)} input (${count(row.cacheReadTokens)} cache read), ${count(row.outputTokens)} output, ${usd(row.usd)} at API prices, ${seconds(row.ms)} summed`,
          )
          .join(" · ")}`
      : "Background calls: none recorded (runs before the call log, or no thread log)",
    ...(report.compactions.summarized
      ? [
          `Compaction summaries: ~${count(report.compactions.summarizedInputTokens)} input tokens, ~${usd(report.compactions.estimatedUsd)}, not in the cost above`,
        ]
      : []),
    `Reviews: ${report.reviews.total}` +
      (report.reviews.total
        ? ` (${Object.entries(report.reviews.byVerdict)
            .map(([verdict, n]) => `${n} ${verdict}`)
            .join(", ")}) · by ${Object.entries(report.reviews.byReviewer)
            .map(([reviewer, n]) => `${reviewer} ${n}`)
            .join(", ")}` +
          (report.reviews.judgeCalls !== undefined
            ? ` · ${report.reviews.judgeCalls} judge calls`
            : "") +
          (report.reviews.carriedOver ? ` · ${report.reviews.carriedOver} carried over` : "") +
          (report.reviews.consulted
            ? ` · opened ${report.reviews.consulted} other models or references`
            : "")
        : ""),
    `Models: ${report.models.ready} ready, ${report.models.inProgress} in progress of ${report.models.total} · ${report.models.revisions} revisions`,
    `Script sent: ${report.script.calls} builds (${report.script.codeCalls} code, ${report.script.editCalls} edits) · ${count(report.script.chars)} chars (~${count(report.script.estimatedTokens)} tokens)`,
  ];
  return lines.join("\n");
}

/** Metrics compared side by side; `ms` rows print seconds. */
function metrics(report: RunReport): Array<[string, number, "ms" | "usd" | "n"]> {
  const t = report.time;
  return [
    ["Wall clock", t.wallMs, "ms"],
    ["Model calls", t.modelMs, "ms"],
    ["  thinking", t.thinkingMs, "ms"],
    ["Tools", t.toolMs, "ms"],
    ...Object.entries(categories).map(([key, label]): [string, number, "ms"] => [
      `  ${label}`,
      t.tools[key as Category].ms,
      "ms",
    ]),
    ["Compaction", t.compactionMs, "ms"],
    ["  summary calls cost (est.)", report.compactions.estimatedUsd, "usd"],
    ["Waiting for user", t.waitMs, "ms"],
    ["Cost billed", report.cost.totalUsd, "usd"],
    ["  model steps", report.cost.modelUsd, "usd"],
    ["  tool model calls", report.cost.toolModelUsd, "usd"],
    ["  background calls", report.cost.backgroundUsd ?? 0, "usd"],
    ["  images", report.cost.imageUsd, "usd"],
    ["API-equivalent cost", report.cost.apiEquivalentUsd, "usd"],
    ["  plan-billed at API prices", report.cost.planBilledUsd, "usd"],
    ["  unrecorded reviews (est.)", report.cost.estimatedReviewUsd, "usd"],
    ["Long-prompt steps", report.cost.longPromptSteps, "n"],
    ["Largest prompt", report.tokens.maxPrompt, "n"],
    ["Mean prompt", report.tokens.meanPrompt ?? 0, "n"],
    ["Smallest prompt", report.tokens.minPrompt ?? 0, "n"],
    ["Input tokens", report.tokens.input, "n"],
    ["  cache read", report.tokens.cacheRead, "n"],
    ["  cache write", report.tokens.cacheWrite, "n"],
    ["Output tokens", report.tokens.output, "n"],
    ["  thinking (est.)", report.tokens.estimatedThinkingTokens, "n"],
    ["Memory summary calls", report.background?.memory?.calls ?? 0, "n"],
    ["  memory input tokens", report.background?.memory?.inputTokens ?? 0, "n"],
    ["Prediction calls", report.background?.prediction?.calls ?? 0, "n"],
    ["  prediction input tokens", report.background?.prediction?.inputTokens ?? 0, "n"],
    ["Title calls", report.background?.title?.calls ?? 0, "n"],
    ["Steps", report.steps, "n"],
    ["Tool calls", report.toolCalls, "n"],
    ["  failed", report.failedToolCalls, "n"],
    ["Compactions", report.compactions.count, "n"],
    ["Reviews", report.reviews.total, "n"],
    ...["ready", "revise", "unavailable"].map((verdict): [string, number, "n"] => [
      `  ${verdict}`,
      report.reviews.byVerdict[verdict] ?? 0,
      "n",
    ]),
    ["  judge calls", report.reviews.judgeCalls ?? 0, "n"],
    ["  carried over", report.reviews.carriedOver ?? 0, "n"],
    ["  opened by reviewer", report.reviews.consulted ?? 0, "n"],
    ["Models ready", report.models.ready, "n"],
    ["Models in progress", report.models.inProgress, "n"],
    ["Revisions", report.models.revisions, "n"],
    ["Script builds", report.script.calls, "n"],
    ["  whole code", report.script.codeCalls, "n"],
    ["  edits", report.script.editCalls, "n"],
    ["Script chars", report.script.chars, "n"],
  ];
}

export function formatComparison(before: RunReport, after: RunReport): string {
  const value = (n: number, unit: string) =>
    unit === "ms" ? seconds(n) : unit === "usd" ? usd(n) : count(n);
  const afterRows = new Map(metrics(after).map(([label, n]) => [label, n]));
  const labels = [...new Map([...metrics(before), ...metrics(after)].map((row) => [row[0], row]))];
  const beforeRows = new Map(metrics(before).map(([label, n]) => [label, n]));
  return table([
    ["", "before", "after", "change", ""],
    ...labels.map(([label, [, , unit]]) => {
      const a = beforeRows.get(label) ?? 0;
      const b = afterRows.get(label) ?? 0;
      const delta = b - a;
      return [
        label,
        value(a, unit),
        value(b, unit),
        `${delta > 0 ? "+" : delta < 0 ? "-" : ""}${value(Math.abs(delta), unit)}`,
        a ? `${delta > 0 ? "+" : ""}${((delta / a) * 100).toFixed(0)}%` : "",
      ];
    }),
  ]);
}
