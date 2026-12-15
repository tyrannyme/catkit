import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createStepClock, stepTimingFrom, summarizeTurnTiming } from "../src/shared/run-timing.ts";
import { createPack, getPack, recordThreadUsage } from "../src/main/store.ts";

const at = (seconds: number) => ({
  at: new Date(Date.UTC(2026, 9, 1, 8, 0, seconds)).toISOString(),
});
const step = { turnId: "turn_0", stepIndex: 0 };

const requested = (seconds: number, runId: string, turnId = "turn_0") => ({
  type: "model.requested",
  meta: at(seconds),
  data: { runId, owner: { turnId } },
});
const call = (seconds: number, callId: string, name = "blender_create_model") => ({
  type: "call.requested",
  meta: at(seconds),
  data: { callId, owner: { runId: "run_0" }, capability: { kind: "tool", name } },
});
const settled = (seconds: number, callId: string, output: object = {}) => ({
  type: "call.settled",
  meta: at(seconds),
  data: { callId, outcome: "completed", output },
});
const turnSettled = (seconds: number, turnId = "turn_0") => ({
  type: "turn.settled",
  meta: at(seconds),
  data: { turnId, outcome: "completed" },
});

test("step clock times a model run's tools from stream events and reads their phases", () => {
  const clock = createStepClock();
  const usage = { inputTokens: 900, outputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const events = [
    requested(0, "run_0"),
    { type: "model.started", meta: at(1), data: { runId: "run_0", modelId: "gpt", attempt: 1 } },
    call(20, "a", "blender_refine_model"),
    call(20, "b", "generate_reference_image"),
    { type: "model.settled", meta: at(20), data: { runId: "run_0", outcome: "completed" } },
    {
      type: "usage.recorded",
      meta: at(20),
      data: { kind: "model", owner: { runId: "run_0" }, usage },
    },
    { type: "call.started", meta: at(20), data: { callId: "a" } },
    settled(29, "a", { timingMs: { blender: 4000, render: 3500, bad: -1, "no-dash": 5 } }),
    // The user takes 60 seconds to approve the second call; its work starts after.
    {
      type: "interaction.opened",
      meta: at(30),
      data: { interactionId: "i", subject: { callId: "b" } },
    },
    {
      type: "interaction.settled",
      meta: at(90),
      data: { interactionId: "i", outcome: "accepted" },
    },
    { type: "call.started", meta: at(90), data: { callId: "b" } },
    settled(100, "b"),
  ];
  for (const event of events) assert.equal(clock(event), null);
  // The step ends when its turn asks the model again.
  assert.deepEqual(clock(requested(101, "run_1")), {
    turnId: "turn_0",
    stepIndex: 0,
    modelId: "gpt",
    usage,
    timing: {
      startedAt: at(0).at,
      ms: 101_000,
      waitMs: 60_000,
      tools: [
        { name: "blender_refine_model", ms: 9000, phases: { blender: 4000, render: 3500 } },
        { name: "generate_reference_image", ms: 10_000 },
      ],
    },
  });
  // The next run is the turn's second step, and it ends with the turn.
  assert.deepEqual(clock(turnSettled(110)), {
    turnId: "turn_0",
    stepIndex: 1,
    timing: { startedAt: at(101).at, ms: 9000 },
  });
  assert.equal(clock(turnSettled(111)), null);
  // Compaction's own run is no step, and a new turn counts its steps from zero.
  const summary = {
    type: "model.requested",
    meta: at(112),
    data: { runId: "run_2", owner: { changeId: "c" } },
  };
  assert.equal(clock(summary), null);
  clock(requested(113, "run_3", "turn_1"));
  assert.equal(clock(turnSettled(114, "turn_1"))?.stepIndex, 0);
});

test("tools start when the model's output ends, and compaction is timed apart", () => {
  const clock = createStepClock();
  const events = [
    requested(0, "run_0"),
    { type: "context.started", meta: at(0), data: { changeId: "c", kind: "compaction" } },
    {
      type: "context.settled",
      meta: at(30),
      data: { changeId: "c", kind: "compaction", outcome: "completed" },
    },
    { type: "content.completed", meta: at(50), data: { partId: "p", kind: "reasoning" } },
    // The first call is announced 40 seconds before the model finishes the second.
    call(60, "a"),
    { type: "call.input", meta: at(80), data: { callId: "b", delta: "{" } },
    call(100, "b"),
    // Without call.started, a call starts at the model's last output.
    settled(108, "a"),
    settled(105, "b"),
  ];
  for (const event of events) clock(event);
  assert.deepEqual(clock(requested(110, "run_1"))?.timing, {
    startedAt: at(0).at,
    ms: 110_000,
    compactionMs: 30_000,
    tools: [
      { name: "blender_create_model", ms: 8000 },
      { name: "blender_create_model", ms: 5000 },
    ],
  });
  assert.deepEqual(
    summarizeTurnTiming({
      turnId: "turn_0",
      steps: [
        {
          ...step,
          timing: {
            startedAt: at(0).at,
            ms: 110_000,
            compactionMs: 30_000,
            tools: [{ name: "blender_create_model", ms: 8000 }],
          },
        },
      ],
    })?.modelMs,
    72_000,
  );
  assert.equal(stepTimingFrom({ startedAt: at(0).at, ms: 9, compactionMs: 4 })?.compactionMs, 4);
});

test("timing is validated, saved beside usage and summarized per turn", () => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-timing-"));
  process.env.CATKIT_DATA_DIR = directory;
  try {
    assert.equal(stepTimingFrom({ startedAt: "yesterday", ms: 5 }), undefined);
    assert.deepEqual(
      stepTimingFrom({ startedAt: at(0).at, ms: 10.4, tools: [{ name: "", ms: 3 }, { ms: 2 }] }),
      { startedAt: at(0).at, ms: 10 },
    );
    const pack = createPack("Timing");
    recordThreadUsage(pack.id, pack.id, {
      ...step,
      inputTokens: 1000,
      outputTokens: 200,
      timing: {
        startedAt: at(0).at,
        ms: 50_000,
        tools: [
          { name: "blender_create_model", ms: 30_000, phases: { blender: 12_000, render: 15_000 } },
        ],
      },
    });
    recordThreadUsage(pack.id, pack.id, {
      ...step,
      stepIndex: 1,
      inputTokens: 1500,
      outputTokens: 100,
      timing: {
        startedAt: at(51).at,
        ms: 70_000,
        tools: [
          { name: "edit_model", ms: 60_000, phases: { reviewRender: 25_000, review: 34_000 } },
        ],
      },
    });
    const turn = getPack(pack.id).threads![0]!.usageByTurn![0]!;
    assert.equal(turn.steps[0]!.timing?.tools?.[0]?.phases?.render, 15_000);
    assert.deepEqual(summarizeTurnTiming(turn), {
      turnId: "turn_0",
      startedAt: at(0).at,
      wallMs: 121_000,
      modelMs: 30_000,
      waitMs: 0,
      compactionMs: 0,
      phases: { blender: 12_000, render: 15_000, reviewRender: 25_000, review: 34_000 },
      otherToolMs: 4000,
      steps: 2,
      toolCalls: 2,
      inputTokens: 2500,
      outputTokens: 300,
    });
    assert.equal(
      summarizeTurnTiming({ turnId: "turn_1", steps: [{ ...step, inputTokens: 5 }] }),
      null,
    );
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
