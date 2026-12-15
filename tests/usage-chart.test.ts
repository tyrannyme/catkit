import assert from "node:assert/strict";
import { test } from "node:test";
import type { ThreadSpend, ThreadTurnUsage } from "../src/shared/chat-threads.ts";
import {
  contextClears,
  contextSeries,
  sparklinePoints,
  spendSegments,
} from "../src/renderer/usage-chart.ts";

const turn = (turnId: string, sizes: Array<number | undefined>): ThreadTurnUsage => ({
  turnId,
  steps: sizes.map((inputTokens, stepIndex) => ({
    turnId,
    stepIndex,
    ...(inputTokens === undefined ? {} : { inputTokens, outputTokens: 1000 }),
  })),
});

test("the context series counts every measured step across turns", () => {
  const points = contextSeries([turn("a", [38_000, 42_000]), turn("b", [undefined, 90_000])]);
  assert.deepEqual(points, [
    { turn: 1, step: 1, tokens: 39_000 },
    { turn: 1, step: 2, tokens: 43_000 },
    { turn: 2, step: 3, tokens: 91_000 },
  ]);
  assert.deepEqual(contextSeries(undefined), []);
});

test("clears are steps where the prompt shrank by more than 30%", () => {
  const points = contextSeries([turn("a", [200_000, 213_000, 122_000, 144_000, 383_000, 113_000])]);
  assert.deepEqual(contextClears(points), [2, 5]);
  // A small dip is ordinary variation, not a clear.
  assert.deepEqual(contextClears(contextSeries([turn("a", [100_000, 85_000])])), []);
});

test("sparkline points span the box with the peak at the top", () => {
  const points = contextSeries([turn("a", [9_000, 19_000, 4_000])]);
  assert.deepEqual(sparklinePoints(points, 100, 40), [
    [0, 20],
    [50, 0],
    [100, 30],
  ]);
  assert.deepEqual(sparklinePoints([], 100, 40), []);
});

test("spend segments put the largest model first and images last", () => {
  const model = (usd: number | undefined, apiUsd?: number) => ({
    steps: 1,
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    ...(usd === undefined ? {} : { usd }),
    ...(apiUsd === undefined ? {} : { apiUsd }),
  });
  const spend = {
    models: {
      "gpt-6.1-sol": model(undefined, 1.79),
      "anthropic/claude-sonnet-5.5": model(5.38, 5.38),
      "gpt-6-luna": model(undefined),
    },
    images: { count: 1, usd: 0.011, callIds: [] },
  } as unknown as ThreadSpend;
  const segments = spendSegments(spend);
  assert.deepEqual(
    segments.map(({ key, usd, estimate }) => ({ key, usd, estimate })),
    [
      { key: "anthropic/claude-sonnet-5.5", usd: 5.38, estimate: false },
      { key: "gpt-6.1-sol", usd: 1.79, estimate: true },
      { key: "images", usd: 0.011, estimate: false },
    ],
  );
  assert.deepEqual(spendSegments(undefined), []);
});
