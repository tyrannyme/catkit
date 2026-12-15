import type { ThreadTurnUsage } from "./chat-threads.ts";

/**
 * Wall time beside each step's token usage. Eve's event timestamps time model
 * steps and tool calls; slow tools report their inner phases (Blender job,
 * render, review) as `timingMs` in their output.
 */
export type ToolTiming = { name: string; ms: number; phases?: Record<string, number> };
export type StepTiming = {
  startedAt: string;
  /** The whole step, including any compaction and the tools it ran. */
  ms: number;
  /** Time spent waiting for the user's approval or answer. */
  waitMs?: number;
  /** Context compaction before the model call. Absent on timing saved before it was separated. */
  compactionMs?: number;
  tools?: ToolTiming[];
};

type TimedEvent = { type: string; meta?: { at?: string }; data?: Record<string, unknown> };

const duration = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 864e5
    ? Math.round(value)
    : undefined;

function phases(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value)
    .slice(0, 8)
    .flatMap(([key, ms]) =>
      /^[a-zA-Z]{1,40}$/.test(key) && duration(ms) !== undefined ? [[key, duration(ms)!]] : [],
    );
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Stream events the model produces while it generates a step's output. */
export const modelOutputEvents = new Set([
  "content.delta",
  "content.completed",
  "call.input",
  "call.requested",
]);

/** One model run of a turn and the calls it ran: its place, model, tokens and wall time. */
export type CompletedStep = {
  turnId: string;
  /** The run's place among its turn's model runs, from 0. */
  stepIndex: number;
  modelId?: string;
  /** What the run's `usage.recorded` reported. */
  usage?: Record<string, unknown>;
  timing: StepTiming;
};

/**
 * Feed every stream event; returns a step once it ends. A step is one model run of a
 * turn (a `model.requested` the turn owns) with the calls it requested, so it ends when
 * the turn requests its next model run or settles. Compaction summarizes with its own
 * run, which belongs to the context change: it is timed inside the step but its tokens
 * are not the step's, as they weren't before Eve's v27 stream.
 *
 * Eve announces each tool call as soon as the model has streamed it, and starts it
 * (`call.started`) once the model's output ends or its approval is answered. Without a
 * `call.started`, a call starts at the step's last model output or its answer.
 */
export function createStepClock() {
  // Calls waiting to run or running: the earliest time each could start, and its name.
  const calls = new Map<string, { ready: number; started?: number; name: string }>();
  // How many model runs each turn has requested, and the open run's model and usage.
  const runsPerTurn = new Map<string, number>();
  let run: { runId: string; modelId?: string; usage?: Record<string, unknown> } | null = null;
  let waitingSince: number | undefined;
  let step: {
    turnId: string;
    stepIndex: number;
    start: number;
    outputAt?: number;
    waitMs: number;
    compactionMs: number;
    compactingSince?: number;
    tools: ToolTiming[];
  } | null = null;
  const finish = (at: number): CompletedStep | null => {
    if (!step) return null;
    const done: CompletedStep = {
      turnId: step.turnId,
      stepIndex: step.stepIndex,
      ...(run?.modelId && { modelId: run.modelId }),
      ...(run?.usage && { usage: run.usage }),
      timing: {
        startedAt: new Date(step.start).toISOString(),
        ms: Math.max(0, at - step.start),
        ...(step.waitMs ? { waitMs: step.waitMs } : {}),
        ...(step.compactionMs ? { compactionMs: step.compactionMs } : {}),
        ...(step.tools.length ? { tools: step.tools } : {}),
      },
    };
    step = null;
    run = null;
    return done;
  };
  return (event: TimedEvent): CompletedStep | null => {
    const at = Date.parse(event.meta?.at ?? "");
    if (!Number.isFinite(at)) return null;
    const data = event.data;
    const runId = typeof data?.runId === "string" ? data.runId : undefined;
    let ended: CompletedStep | null = null;
    if (event.type === "model.requested") {
      const turnId = record(data?.owner)?.turnId;
      if (runId && typeof turnId === "string") {
        ended = finish(at);
        const stepIndex = runsPerTurn.get(turnId) ?? 0;
        runsPerTurn.set(turnId, stepIndex + 1);
        run = { runId };
        step = { turnId, stepIndex, start: at, waitMs: 0, compactionMs: 0, tools: [] };
      }
    }
    if (event.type === "model.started" && run && runId === run.runId)
      if (typeof data?.modelId === "string") run.modelId = data.modelId;
    if (event.type === "usage.recorded" && run && record(data?.owner)?.runId === run.runId) {
      const usage = record(data?.usage);
      if (usage) run.usage = usage;
    }
    if (event.type === "call.requested" && typeof data?.callId === "string") {
      const capability = record(data.capability);
      // A skill load reads instructions; it is no tool's work.
      if (typeof capability?.name === "string" && capability.kind !== "skill")
        calls.set(data.callId, { ready: at, name: capability.name });
    }
    if (event.type === "call.started" && typeof data?.callId === "string") {
      const call = calls.get(data.callId);
      if (call) call.started = at;
    }
    if (event.type === "interaction.opened") waitingSince ??= at;
    if (event.type === "interaction.settled") {
      if (waitingSince !== undefined && step)
        step.waitMs += at - Math.max(waitingSince, step.start);
      waitingSince = undefined;
      // Approved or answered calls start their work now.
      for (const call of calls.values()) if (call.started === undefined) call.ready = at;
    }
    if (step) {
      if (modelOutputEvents.has(event.type)) step.outputAt = at;
      const compaction = data?.kind === "compaction";
      if (event.type === "context.started" && compaction) step.compactingSince ??= at;
      if (event.type === "context.settled" && compaction && step.compactingSince !== undefined) {
        step.compactionMs += at - step.compactingSince;
        delete step.compactingSince;
      }
    }
    if (event.type === "call.settled" && typeof data?.callId === "string") {
      const call = calls.get(data.callId);
      calls.delete(data.callId);
      if (call && step) {
        const started = call.started ?? Math.max(call.ready, step.outputAt ?? step.start);
        const inner = phases(record(data.output)?.timingMs);
        step.tools.push({
          name: call.name.slice(0, 80),
          ms: Math.max(0, at - started),
          ...(inner ? { phases: inner } : {}),
        });
      }
    }
    if (event.type === "turn.settled") {
      ended = finish(at);
      if (typeof data?.turnId === "string") runsPerTurn.delete(data.turnId);
      calls.clear();
      waitingSince = undefined;
    }
    return ended;
  };
}

/** Validates timing received from the renderer before it is saved. */
export function stepTimingFrom(value: unknown): StepTiming | undefined {
  const raw = value as Partial<StepTiming> | undefined;
  const ms = duration(raw?.ms);
  if (
    typeof raw?.startedAt !== "string" ||
    Number.isNaN(Date.parse(raw.startedAt)) ||
    ms === undefined
  )
    return undefined;
  const waitMs = duration(raw.waitMs);
  const compactionMs = duration(raw.compactionMs);
  const tools = (Array.isArray(raw.tools) ? raw.tools : []).slice(0, 64).flatMap((tool) => {
    const toolMs = duration(tool?.ms);
    if (typeof tool?.name !== "string" || !tool.name || toolMs === undefined) return [];
    const inner = phases(tool.phases);
    return [{ name: tool.name.slice(0, 80), ms: toolMs, ...(inner ? { phases: inner } : {}) }];
  });
  return {
    startedAt: new Date(raw.startedAt).toISOString(),
    ms,
    ...(waitMs ? { waitMs } : {}),
    ...(compactionMs ? { compactionMs } : {}),
    ...(tools.length ? { tools } : {}),
  };
}

export type TurnTimingSummary = {
  turnId: string;
  startedAt: string;
  /** First step start to last step end. */
  wallMs: number;
  /** Step time not spent in tools, compaction or waiting for the user: model reasoning and output. */
  modelMs: number;
  waitMs: number;
  compactionMs: number;
  /** Phases reported by tools, such as blender, render, reviewRender and review. */
  phases: Record<string, number>;
  /** Tool time outside reported phases. */
  otherToolMs: number;
  steps: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
};

export function summarizeTurnTiming(turn: ThreadTurnUsage): TurnTimingSummary | null {
  const steps = turn.steps.filter((step) => step.timing);
  if (!steps.length) return null;
  const summary: TurnTimingSummary = {
    turnId: turn.turnId,
    startedAt: steps[0]!.timing!.startedAt,
    wallMs: 0,
    modelMs: 0,
    waitMs: 0,
    compactionMs: 0,
    phases: {},
    otherToolMs: 0,
    steps: steps.length,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
  };
  let first = Infinity;
  let last = 0;
  for (const step of steps) {
    const timing = step.timing!;
    const start = Date.parse(timing.startedAt);
    first = Math.min(first, start);
    last = Math.max(last, start + timing.ms);
    const tools = timing.tools ?? [];
    // Calls requested in one step run concurrently; the longest bounds their wall time.
    const toolWall = Math.max(0, ...tools.map((tool) => tool.ms));
    const compactionMs = timing.compactionMs ?? 0;
    summary.modelMs += Math.max(0, timing.ms - (timing.waitMs ?? 0) - compactionMs - toolWall);
    summary.waitMs += timing.waitMs ?? 0;
    summary.compactionMs += compactionMs;
    summary.toolCalls += tools.length;
    summary.inputTokens += step.inputTokens ?? 0;
    summary.outputTokens += step.outputTokens ?? 0;
    for (const tool of tools) {
      let inner = 0;
      for (const [phase, ms] of Object.entries(tool.phases ?? {})) {
        summary.phases[phase] = (summary.phases[phase] ?? 0) + ms;
        inner += ms;
      }
      summary.otherToolMs += Math.max(0, tool.ms - inner);
    }
  }
  summary.wallMs = last - first;
  return summary;
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`
    : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}
