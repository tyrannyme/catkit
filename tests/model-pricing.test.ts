import assert from "node:assert/strict";
import test from "node:test";
import {
  apiCostUsd,
  claudeModel,
  formatUsd,
  isPlanBilled,
  pricedModel,
  stepCostUsd,
} from "../src/shared/model-pricing.ts";
import { conductorModelLabel } from "../src/shared/models.ts";

const near = (actual: number | undefined, expected: number) =>
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test("Claude steps are priced with cache reads and writes at their own rates", () => {
  // Sonnet 5.5: $2 input, $2.50 cache write, $0.10 cache read, $10 output per million.
  near(
    stepCostUsd("anthropic/claude-sonnet-5.5", {
      inputTokens: 1_000_000,
      cacheReadTokens: 600_000,
      cacheWriteTokens: 100_000,
      outputTokens: 10_000,
    }),
    0.3 * 2 + 0.1 * 2.5 + 0.6 * 0.1 + 0.01 * 10,
  );
  near(stepCostUsd("claude-fable-5-1", { inputTokens: 0, outputTokens: 1_000_000 }), 50);
});

test("Haiku 5.5 uses its higher rates for prompts over 100,000 tokens", () => {
  near(stepCostUsd("claude-haiku-5-5", { inputTokens: 100_000, outputTokens: 0 }), 0.01);
  near(stepCostUsd("claude-haiku-5-5", { inputTokens: 100_001, outputTokens: 0 }), 0.0500005);
});

test("plan-billed and incomplete steps have no price", () => {
  assert.equal(stepCostUsd("codex:gpt-6-luna", { inputTokens: 10, outputTokens: 10 }), undefined);
  assert.equal(stepCostUsd("opencode-go:kimi-k3", { inputTokens: 1, outputTokens: 1 }), undefined);
  assert.equal(stepCostUsd("claude-opus-5-5", { inputTokens: 10 }), undefined);
  assert.equal(claudeModel("claude-opus-5"), undefined);
});

test("Codex models have API-equivalent prices but stay plan-billed", () => {
  for (const id of ["codex:gpt-6.1-sol", "codex/gpt-6.1-sol", "openai/gpt-6.1-sol"]) {
    assert.equal(pricedModel(id), "gpt-6.1-sol");
    assert.equal(isPlanBilled(id), true);
    assert.equal(stepCostUsd(id, { inputTokens: 10, outputTokens: 10 }), undefined);
  }
  // Sol: $2 input, $0.10 cached, $10 output per million.
  near(
    apiCostUsd("codex:gpt-6.1-sol", {
      inputTokens: 5760,
      cacheReadTokens: 1000,
      outputTokens: 400,
    }),
    (4760 * 2 + 1000 * 0.1 + 400 * 10) / 1e6,
  );
  // Over 272K tokens the long-context rates apply to the whole prompt.
  near(apiCostUsd("gpt-6-astra", { inputTokens: 300_000, outputTokens: 0 }), 6);
  near(apiCostUsd("codex:gpt-6-luna", { inputTokens: 1_000_000, outputTokens: 1_000_000 }), 0.95);
  // Claude is metered: the API price is the billed price.
  assert.equal(isPlanBilled("anthropic/claude-haiku-5.5"), false);
  near(apiCostUsd("anthropic/claude-haiku-5.5", { inputTokens: 1000, outputTokens: 0 }), 0.0001);
  assert.equal(isPlanBilled("opencode-go/kimi-k3"), true);
  assert.equal(apiCostUsd("opencode-go/kimi-k3", { inputTokens: 1, outputTokens: 1 }), undefined);
});

test("Terra API estimates include cache and long-context rates while remaining plan-billed", () => {
  const id = "codex:gpt-6.1-terra";
  assert.equal(pricedModel(id), "gpt-6.1-terra");
  assert.equal(isPlanBilled(id), true);
  const usage = {
    inputTokens: 272_000,
    cacheReadTokens: 100_000,
    cacheWriteTokens: 50_000,
    outputTokens: 10_000,
  };
  assert.equal(stepCostUsd(id, usage), undefined);
  near(apiCostUsd(id, usage), (122_000 + 100_000 * 0.05 + 50_000 * 1.25 + 10_000 * 5) / 1e6);
  near(
    apiCostUsd(id, { ...usage, inputTokens: 272_001 }),
    (122_001 * 2 + 100_000 * 0.1 + 50_000 * 2.5 + 10_000 * 7.5) / 1e6,
  );
});

test("usage labels and amounts read naturally", () => {
  assert.equal(conductorModelLabel("anthropic/claude-haiku-5.5"), "Claude Haiku 5.5");
  assert.equal(conductorModelLabel("codex:gpt-6.1-sol"), "GPT-6.1 Sol");
  assert.equal(conductorModelLabel("codex:gpt-6.1-terra"), "GPT-6.1 Terra");
  assert.equal(conductorModelLabel("opencode-go:kimi-k3"), "Kimi K3");
  assert.equal(conductorModelLabel("anthropic/claude-haiku-5-5-20990101"), "Claude Haiku 5.5");
  assert.equal(formatUsd(0), "$0");
  assert.equal(formatUsd(0.004), "<$0.01");
  assert.equal(formatUsd(1.234), "$1.23");
  assert.equal(formatUsd(12.34), "$12.3");
});

test("Sol and Astra usage keeps its version and only estimates releases with known rates", () => {
  const usage = { inputTokens: 100_000, cacheReadTokens: 10_000, outputTokens: 1000 };
  near(apiCostUsd("codex:gpt-6.1-sol", usage), 0.191);
  near(apiCostUsd("gpt-6.3-astra", usage), 0.764);
  near(apiCostUsd("gpt-6.3-astra", { inputTokens: 300_000, outputTokens: 1000 }), 4.86);
  assert.equal(conductorModelLabel("codex/gpt-6-astra"), "GPT-6 Astra");
  assert.equal(conductorModelLabel("codex:gpt-6.3-astra"), "GPT-6.3 Astra");
  assert.equal(conductorModelLabel("gpt-7.1-sol"), "GPT-7.1 Sol");
  assert.equal(isPlanBilled("gpt-7.1-sol"), true);
  assert.equal(apiCostUsd("gpt-7.1-sol", usage), undefined);
});

test("a model CatKit isn't tested with keeps its own name and has no price", () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
  // Names that contain a listed model's are still other models.
  for (const [id, label, plan] of [
    ["home/gpt-6-luna-distilled", "home/gpt-6-luna-distilled", false],
    ["home/kimi-k3", "home/kimi-k3", false],
    ["anthropic/claude-moss-9.1", "anthropic/claude-moss-9-1", false],
    ["anthropic/claude-haiku-5-5-mini", "anthropic/claude-haiku-5-5-mini", false],
    ["codex/gpt-6-luna-mini", "codex/gpt-6-luna-mini", true],
    ["opencode-go/kimi-k3-mini", "opencode-go/kimi-k3-mini", true],
  ] as const) {
    assert.equal(conductorModelLabel(id), label);
    assert.equal(pricedModel(id), undefined, id);
    assert.equal(stepCostUsd(id, usage), undefined, id);
    assert.equal(apiCostUsd(id, usage), undefined, id);
    assert.equal(isPlanBilled(id), plan, id);
  }
});
