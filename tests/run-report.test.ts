import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRunReport,
  eventsFromUsage,
  formatComparison,
  parseTurns,
  selectBackgroundCalls,
  selectEvents,
  turnStarts,
  unionMs,
  type ReportEvent,
} from "../scripts/run-report-lib.ts";

const at = (seconds: number) => ({
  at: new Date(Date.UTC(2026, 9, 8, 14, 0, seconds)).toISOString(),
});
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

/** Events as Eve's v27 stream carries them, one per line for simplicity. */
function stream() {
  let line = 0;
  return (
    type: string,
    seconds: number,
    data: Record<string, unknown>,
    scope?: ReportEvent["scope"],
  ): ReportEvent => ({
    type,
    ...(scope && { scope }),
    meta: { ...at(seconds), position: { line: line++, index: 0 } },
    data,
  });
}

function run(): ReportEvent[] {
  const event = stream();
  const r0 = { turnId: "turn_0", runId: "run_0" };
  const r1 = { turnId: "turn_0", runId: "run_2" };
  const r3 = { turnId: "turn_1", runId: "run_3" };
  const call = (scope: { runId: string }, callId: string, name: string, input: unknown) =>
    event(
      "call.requested",
      0,
      { callId, owner: { runId: scope.runId }, capability: { kind: "tool", name }, input },
      scope as ReportEvent["scope"],
    );
  const timed = (item: ReportEvent, seconds: number) => ({
    ...item,
    meta: { ...item.meta, ...at(seconds) },
  });
  const settled = (
    scope: object,
    seconds: number,
    callId: string,
    outcome: string,
    output: unknown,
  ) => event("call.settled", seconds, { callId, outcome, output }, scope);
  return [
    event("turn.started", 0, { turnId: "turn_0", follows: null, cause: {} }, { turnId: "turn_0" }),
    event("model.requested", 0, { runId: "run_0", owner: { turnId: "turn_0" } }, r0),
    event(
      "model.started",
      0,
      { runId: "run_0", modelId: "anthropic/claude-haiku-5.5", attempt: 1 },
      r0,
    ),
    event(
      "content.completed",
      20,
      {
        partId: "p0",
        runId: "run_0",
        kind: "reasoning",
        phase: "narration",
        value: "x".repeat(400),
      },
      r0,
    ),
    timed(call(r0, "build", "blender_create_model", { code: "y".repeat(800) }), 25),
    timed(call(r0, "image", "generate_reference_image", { prompt: "p" }), 30),
    event("model.settled", 30, { runId: "run_0", outcome: "completed" }, r0),
    event(
      "usage.recorded",
      30,
      {
        owner: { runId: "run_0" },
        kind: "model",
        usage: {
          inputTokens: 150_000,
          outputTokens: 1000,
          cacheReadTokens: 100_000,
          cacheWriteTokens: 50_000,
        },
      },
      r0,
    ),
    // The build ran 30 to 40: 4 s in Blender, 3 s rendering, 3 s overhead.
    event("call.started", 30, { callId: "build" }, r0),
    settled(r0, 40, "build", "completed", {
      modelId: "m1",
      status: "in-progress",
      timingMs: { blender: 4000, render: 3000 },
    }),
    // The image waits 10 s for approval, then runs before the next model call.
    event(
      "interaction.opened",
      40,
      {
        interactionId: "i0",
        subject: { callId: "image" },
        request: { kind: "approval", prompt: "Pay?" },
      },
      { turnId: "turn_0" },
    ),
    event(
      "interaction.settled",
      50,
      { interactionId: "i0", outcome: "accepted" },
      { turnId: "turn_0" },
    ),
    event("call.started", 50, { callId: "image", clearedBy: { interactionId: "i0" } }, r0),
    settled(r0, 62, "image", "completed", { costUsd: 0.0055, timingMs: { image: 11_000 } }),
    event("model.requested", 62, { runId: "run_2", owner: { turnId: "turn_0" } }, r1),
    // Compaction summarizes with a run of its own, which is no step.
    event(
      "context.started",
      62,
      { changeId: "c0", kind: "compaction", turnId: "turn_0", trigger: { inputTokens: 120_000 } },
      { turnId: "turn_0", changeId: "c0" },
    ),
    event(
      "model.requested",
      62,
      { runId: "run_1", owner: { changeId: "c0" } },
      { changeId: "c0", runId: "run_1" },
    ),
    event(
      "model.started",
      62,
      { runId: "run_1", modelId: "anthropic/claude-haiku-5.5", attempt: 1 },
      { changeId: "c0", runId: "run_1" },
    ),
    event(
      "usage.recorded",
      72,
      {
        owner: { changeId: "c0" },
        kind: "model",
        usage: {
          inputTokens: 120_000,
          outputTokens: 2000,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      },
      { changeId: "c0" },
    ),
    event(
      "context.settled",
      72,
      { changeId: "c0", kind: "compaction", outcome: "completed" },
      { turnId: "turn_0", changeId: "c0" },
    ),
    event(
      "model.started",
      72,
      { runId: "run_2", modelId: "anthropic/claude-haiku-5.5", attempt: 1 },
      r1,
    ),
    timed(
      call(r1, "edit", "blender_refine_model", { edits: [{ oldText: "abc", newText: "abcd" }] }),
      80,
    ),
    timed(call(r1, "ready", "edit_model", { modelId: "m1", status: "ready" }), 80),
    event("model.settled", 80, { runId: "run_2", outcome: "completed" }, r1),
    event(
      "usage.recorded",
      80,
      {
        owner: { runId: "run_2" },
        kind: "model",
        usage: {
          inputTokens: 90_000,
          outputTokens: 500,
          cacheReadTokens: 90_000,
          cacheWriteTokens: 0,
        },
      },
      r1,
    ),
    event("call.started", 80, { callId: "edit" }, r1),
    event("call.started", 80, { callId: "ready" }, r1),
    {
      ...settled(r1, 82, "edit", "failed", undefined),
      data: {
        callId: "edit",
        outcome: "failed",
        error: { code: "TOOL_FAILED", message: "Blender failed" },
      },
    },
    settled(r1, 110, "ready", "completed", {
      id: "m1",
      name: "Rook",
      status: "ready",
      revisions: [],
      readyReview: {
        verdict: "ready",
        reviewer: "GPT-6.1 Sol",
        usage: { modelId: "codex:gpt-6.1-sol", inputTokens: 5000, outputTokens: 400 },
        consulted: [{ id: "m2", name: "Bishop", view: "sheet" }],
      },
      timingMs: { reviewRender: 8000, review: 20_000 },
    }),
    event("turn.settled", 110, { turnId: "turn_0", outcome: "completed" }, { turnId: "turn_0" }),
    // A later turn on a plan-billed conductor.
    event(
      "turn.started",
      200,
      { turnId: "turn_1", follows: "turn_0", cause: {} },
      { turnId: "turn_1" },
    ),
    event("model.requested", 200, { runId: "run_3", owner: { turnId: "turn_1" } }, r3),
    event("model.started", 200, { runId: "run_3", modelId: "codex/gpt-6-luna", attempt: 1 }, r3),
    event(
      "content.completed",
      210,
      { partId: "p1", runId: "run_3", kind: "text", phase: "reply", value: "done" },
      r3,
    ),
    event("model.settled", 210, { runId: "run_3", outcome: "completed" }, r3),
    event(
      "usage.recorded",
      210,
      {
        owner: { runId: "run_3" },
        kind: "model",
        usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
      r3,
    ),
    event("turn.settled", 210, { turnId: "turn_1", outcome: "completed" }, { turnId: "turn_1" }),
  ];
}

test("turn and interval helpers", () => {
  assert.deepEqual(parseTurns("0-2,turn_5"), ["turn_0", "turn_1", "turn_2", "turn_5"]);
  assert.equal(
    unionMs([
      [0, 10],
      [5, 20],
      [30, 31],
    ]),
    21,
  );
  assert.equal(selectEvents(run(), { turns: ["turn_1"] }).length, 7);
  // The compaction's usage names only its context change, which belongs to turn_0.
  assert.ok(
    selectEvents(run(), { turns: ["turn_0"] }).some(
      (event) => event.type === "usage.recorded" && event.data.owner.changeId === "c0",
    ),
  );
  assert.equal(selectEvents(run(), { to: at(45).at }).length, 11);
});

test("a run report splits wall time, tokens, cost, reviews and script volume", () => {
  const report = buildRunReport(selectEvents(run(), { turns: ["turn_0"] }), {
    models: [
      { id: "m1", name: "Rook", status: "in-progress", revisions: [{ createdAt: at(39).at }] },
    ],
  });
  const t = report.time;
  assert.equal(t.wallMs, 110_000);
  // Model calls: 0-30 and, after the image and compaction, 72-80.
  assert.equal(t.modelMs, 38_000);
  assert.equal(t.thinkingMs, 20_000);
  assert.equal(t.compactionMs, 10_000);
  assert.equal(t.waitMs, 10_000);
  assert.deepEqual(t.tools.blender, { calls: 2, failed: 1, ms: 9000 });
  assert.deepEqual(t.tools.render, { calls: 1, failed: 0, ms: 3000 });
  assert.deepEqual(t.tools.images, { calls: 1, failed: 0, ms: 12_000 });
  assert.deepEqual(t.tools.reviewRender, { calls: 1, failed: 0, ms: 8000 });
  assert.deepEqual(t.tools.reviewJudge, { calls: 1, failed: 0, ms: 20_000 });
  assert.equal(t.toolMs, 10_000 + 12_000 + 30_000);
  assert.equal(t.idleMs, 0);
  assert.equal(report.steps, 2);
  assert.equal(report.toolCalls, 4);
  assert.equal(report.failedToolCalls, 1);
  assert.deepEqual(report.compactions, {
    count: 1,
    summarized: 1,
    ms: 10_000,
    summarizedInputTokens: 120_000,
    estimatedUsd: 0.06,
  });

  // The first prompt is over Haiku's 100K tier; the second is not.
  const first = (50_000 * 0.625 + 100_000 * 0.05 + 1000 * 2.5) / 1e6;
  const second = (90_000 * 0.01 + 500 * 0.5) / 1e6;
  near(report.cost.modelUsd, first + second);
  near(
    report.cost.modelUsdAtStandardRates,
    (50_000 * 0.125 + 100_000 * 0.01 + 1000 * 0.5) / 1e6 + second,
  );
  assert.equal(report.cost.longPromptSteps, 1);
  near(report.cost.imageUsd, 0.0055);
  near(report.cost.totalUsd, first + second + 0.0055);
  // The Sol review is plan-billed: priced at API rates, not billed.
  near(report.cost.planBilledUsd, (5000 * 2 + 400 * 10) / 1e6);
  near(report.cost.apiEquivalentUsd, report.cost.totalUsd + report.cost.planBilledUsd);
  assert.equal(report.cost.byModel["codex:gpt-6.1-sol · ready reviews"]?.planBilled, true);
  assert.equal(report.tokens.input, 240_000);
  assert.equal(report.tokens.maxPrompt, 150_000);
  assert.equal(report.tokens.reasoningChars, 400);

  assert.deepEqual(report.reviews.byVerdict, { ready: 1 });
  assert.deepEqual(report.reviews.byReviewer, { "GPT-6.1 Sol": 1 });
  assert.equal(report.reviews.withUsage, 1);
  assert.equal(report.reviews.consulted, 1);
  assert.deepEqual(report.models.list, [{ id: "m1", name: "Rook", status: "ready", revisions: 1 }]);
  assert.deepEqual(report.script, {
    calls: 2,
    codeCalls: 1,
    editCalls: 1,
    codeChars: 800,
    editChars: 7,
    chars: 807,
    estimatedTokens: 202,
  });
});

test("plan-billed conductors and unrecorded reviews are priced at API rates", () => {
  const report = buildRunReport(selectEvents(run(), { turns: ["turn_1"] }));
  assert.equal(report.cost.totalUsd, 0);
  // A million-token prompt is past Luna's 272K tier: $0.20 per million.
  near(report.cost.planBilledUsd, 0.2);
  assert.deepEqual(report.cost.planBilledModels, ["codex/gpt-6-luna"]);

  const events = run().map((event) =>
    event.type === "call.settled" && event.data?.callId === "ready"
      ? {
          ...event,
          data: {
            ...event.data,
            output: { ...event.data.output, readyReview: { verdict: "revise" } },
          },
        }
      : event,
  );
  const estimated = buildRunReport(events, { reviewUsdEach: 0.015 });
  near(estimated.cost.estimatedReviewUsd, 0.015);
  assert.equal(estimated.reviews.byReviewer.unrecorded, 1);
});

test("recorded usage stands in when Eve's events are gone, and reports compare", () => {
  const events = eventsFromUsage([
    {
      turnId: "turn_0",
      steps: [
        {
          turnId: "turn_0",
          stepIndex: 0,
          modelId: "anthropic/claude-haiku-5.5",
          inputTokens: 1000,
          outputTokens: 100,
          timing: {
            startedAt: at(0).at,
            ms: 60_000,
            compactionMs: 5000,
            tools: [
              { name: "edit_model", ms: 30_000, phases: { reviewRender: 10_000, review: 18_000 } },
            ],
          },
        },
      ],
    },
  ]);
  const before = buildRunReport(events, { timingSource: "recorded-usage" });
  assert.equal(before.time.wallMs, 60_000);
  assert.equal(before.time.modelMs, 25_000);
  assert.equal(before.time.compactionMs, 5000);
  assert.equal(before.time.tools.reviewJudge.ms, 18_000);
  assert.equal(before.time.tools.other.ms, 2000);

  const after = buildRunReport(selectEvents(run(), { turns: ["turn_0"] }));
  const table = formatComparison(before, after);
  assert.match(table, /Wall clock\s+60\.0 s\s+110\.0 s\s+\+50\.0 s\s+\+83%/);
  assert.match(table, /Reviews\s+0\s+1/);
});

test("a review call counts each model's verdict and one judge call", () => {
  const r0 = { turnId: "turn_0", runId: "run_0" };
  const review = (modelId: string, name: string, verdict: string, extra = {}) => ({
    modelId,
    name,
    verdict,
    defects: verdict === "revise" ? ["The slit is shallow."] : [],
    reviewer: "GPT-6.1 Sol",
    status: verdict === "ready" ? "ready" : "in-progress",
    ...extra,
  });
  const event = stream();
  const events: ReportEvent[] = [
    event("model.requested", 0, { runId: "run_0", owner: { turnId: "turn_0" } }, r0),
    event("model.started", 0, { runId: "run_0", modelId: "codex/gpt-6-luna", attempt: 1 }, r0),
    event(
      "call.requested",
      5,
      {
        callId: "review",
        owner: { runId: "run_0" },
        capability: { kind: "tool", name: "review" },
        input: { models: ["w", "b", "n"], scope: "Slit fixed.", mode: "ready" },
      },
      r0,
    ),
    event(
      "usage.recorded",
      5,
      { owner: { runId: "run_0" }, kind: "model", usage: { inputTokens: 1000 } },
      r0,
    ),
    event(
      "call.settled",
      65,
      {
        callId: "review",
        outcome: "completed",
        output: {
          mode: "ready",
          reviewer: "GPT-6.1 Sol",
          reviews: [
            review("w", "White Bishop", "ready"),
            review("b", "Black Bishop", "revise"),
            review("n", "Neon Bishop", "ready", { carriedOver: true }),
          ],
          family: ["The slit is shallow."],
          images: [],
          consulted: [{ kind: "model", name: "Pawn", view: "sheet" }],
          usage: { modelId: "codex:gpt-6.1-sol", inputTokens: 9000, outputTokens: 700 },
          judgeMs: 40_000,
          timingMs: { reviewRender: 15_000, review: 42_000 },
        },
      },
      r0,
    ),
    event("turn.settled", 70, { turnId: "turn_0", outcome: "completed" }, { turnId: "turn_0" }),
  ];
  const report = buildRunReport(events);
  assert.equal(report.reviews.total, 3);
  assert.deepEqual(report.reviews.byVerdict, { ready: 2, revise: 1 });
  assert.equal(report.reviews.judgeCalls, 1);
  assert.equal(report.reviews.carriedOver, 1);
  assert.equal(report.reviews.withUsage, 1);
  assert.equal(report.reviews.consulted, 1);
  assert.deepEqual(report.reviews.byAsset, {
    "White Bishop": 1,
    "Black Bishop": 1,
    "Neon Bishop": 1,
  });
  // The one judge call is priced once, as the call reported it.
  const judge = report.cost.byModel["codex:gpt-6.1-sol · ready reviews"]!;
  assert.equal(judge.steps, 1);
  near(judge.usd!, (9000 * 2 + 700 * 10) / 1e6);
  assert.deepEqual(report.time.tools.reviewJudge, { calls: 1, failed: 0, ms: 42_000 });
  // Each model's status at the end comes from the call.
  const statuses = buildRunReport(events, {
    models: [
      { id: "w", name: "White Bishop", status: "in-progress", revisions: [] },
      { id: "b", name: "Black Bishop", status: "ready", revisions: [] },
    ],
  }).models.list;
  assert.deepEqual(
    statuses.map((model) => [model.id, model.status]),
    [
      ["w", "ready"],
      ["b", "in-progress"],
    ],
  );
});

test("background calls count from the run's start until the next turn", () => {
  const event = stream();
  const turn = (turnId: string, runId: string) => ({ turnId, runId });
  const all = [
    event("turn.started", 0, { turnId: "turn_0" }, { turnId: "turn_0" }),
    event(
      "model.requested",
      0,
      { runId: "run_0", owner: { turnId: "turn_0" } },
      turn("turn_0", "run_0"),
    ),
    event(
      "model.started",
      0,
      { runId: "run_0", modelId: "anthropic/claude-haiku-5.5", attempt: 1 },
      turn("turn_0", "run_0"),
    ),
    event(
      "usage.recorded",
      10,
      {
        owner: { runId: "run_0" },
        kind: "model",
        usage: { inputTokens: 30_000, outputTokens: 100, cacheReadTokens: 20_000 },
      },
      turn("turn_0", "run_0"),
    ),
    event("turn.settled", 10, { turnId: "turn_0", outcome: "completed" }, { turnId: "turn_0" }),
    event("turn.started", 40, { turnId: "turn_1" }, { turnId: "turn_1" }),
    event(
      "model.requested",
      40,
      { runId: "run_1", owner: { turnId: "turn_1" } },
      turn("turn_1", "run_1"),
    ),
  ];
  const call = (source: "memory" | "prediction", seconds: number) => ({
    source,
    startedAt: at(seconds).at,
    ms: 2000,
    modelId: "claude-haiku-5-5",
    inputTokens: 10_000,
    outputTokens: 100,
    cacheReadTokens: 8000,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  });
  // Summaries drain past the turn's end and the prediction follows it; the call
  // at 45 s belongs to turn_1.
  const calls = [call("memory", 5), call("memory", 15), call("prediction", 12), call("memory", 45)];
  const selected = selectEvents(all, { turns: ["turn_0"] });
  const chosen = selectBackgroundCalls(calls, selected, turnStarts(all));
  assert.deepEqual(
    chosen.map((item) => item.startedAt),
    [at(5).at, at(15).at, at(12).at],
  );
  // With no later turn in the session, the window ends ten minutes after the run.
  assert.equal(selectBackgroundCalls([call("memory", 700)], selected, []).length, 0);
  // A later turn in another session, known from recorded usage, also ends it.
  const later = [
    {
      turnId: "turn_0",
      steps: [{ turnId: "turn_0", stepIndex: 0, timing: { startedAt: at(30).at, ms: 1000 } }],
    },
  ];
  assert.equal(
    selectBackgroundCalls([call("memory", 35)], selected, turnStarts([], later as never)).length,
    0,
  );

  const report = buildRunReport(selected, { backgroundCalls: chosen });
  // Haiku 5.5 under 100K: 2,000 uncached at $0.10, 8,000 cache reads at $0.01, 100 out at $0.50.
  const each = (2000 * 0.1 + 8000 * 0.01 + 100 * 0.5) / 1e6;
  near(report.cost.backgroundUsd!, 3 * each);
  near(report.cost.totalUsd, report.cost.modelUsd + 3 * each);
  assert.equal(report.background?.memory?.calls, 2);
  assert.equal(report.background?.memory?.ms, 4000);
  assert.equal(report.background?.prediction?.inputTokens, 10_000);
  assert.equal(report.cost.byModel["claude-haiku-5-5 · chat memory"]?.steps, 2);
  // Background tokens stay out of the conductor's prompt sizes.
  assert.equal(report.tokens.input, 30_000);
  assert.equal(report.tokens.minPrompt, 30_000);
  assert.equal(report.tokens.meanPrompt, 30_000);
});

test("a run report counts only its own conversation's revisions", () => {
  const mine = "11111111-1111-4111-8111-111111111111";
  const theirs = "22222222-2222-4222-8222-222222222222";
  const report = buildRunReport(selectEvents(run(), { turns: ["turn_0"] }), {
    run: { threadId: mine },
    models: [
      {
        id: "m1",
        name: "Rook",
        status: "in-progress",
        revisions: [{ createdAt: at(39).at, threadId: mine }],
      },
      // Another conversation rebuilt the Knight while this run worked.
      {
        id: "m2",
        name: "Knight",
        status: "in-progress",
        revisions: [{ createdAt: at(40).at, threadId: theirs }],
      },
    ],
  });
  assert.deepEqual(
    report.models.list.map((item) => item.name),
    ["Rook"],
  );
  assert.equal(report.models.revisions, 1);
});
