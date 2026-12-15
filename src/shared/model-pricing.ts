import { modelParts } from "./models.ts";

/** API prices in USD per million tokens. */
export type Rates = { input: number; cacheWrite: number; cacheRead: number; output: number };
type Pricing = { rates: Rates; long?: { above: number; rates: Rates } };

// platform.claude.com/docs/en/about-claude/pricing (2026-10-08). Billed per token
// with CatKit's Anthropic API key.
const claudePricing: Record<string, Pricing> = {
  "claude-fable-5-1": { rates: { input: 10, cacheWrite: 12.5, cacheRead: 0.25, output: 50 } },
  "claude-opus-5-5": { rates: { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 } },
  "claude-sonnet-5-5": { rates: { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 } },
  // Haiku 5.5 charges more for every token of a prompt over 100,000 tokens.
  "claude-haiku-5-5": {
    rates: { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
    long: {
      above: 100_000,
      rates: { input: 0.5, cacheWrite: 0.625, cacheRead: 0.05, output: 2.5 },
    },
  },
};

// developers.openai.com/api/docs/pricing (2026-10-08), with the long-context rates
// above 272K. CatKit reaches these models through the Codex plan, so the rates
// only give an API-equivalent price for comparison.

const codexPricing: Record<string, Pricing> = {
  // developers.openai.com/api/docs/models/gpt-6.1-terra (2026-10-30).
  "gpt-6.1-terra": {
    rates: { input: 1, cacheRead: 0.05, cacheWrite: 1.25, output: 5 },
    long: { above: 272_000, rates: { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 7.5 } },
  },
  // developers.openai.com/api/docs/models/gpt-6.3-astra (2026-12-11).
  "gpt-6.3-astra": {
    rates: { input: 8, cacheRead: 0.4, cacheWrite: 10, output: 40 },
    long: { above: 272_000, rates: { input: 16, cacheRead: 0.8, cacheWrite: 20, output: 60 } },
  },
  "gpt-6-astra": {
    rates: { input: 10, cacheRead: 1, cacheWrite: 12.5, output: 50 },
    long: { above: 272_000, rates: { input: 20, cacheRead: 2, cacheWrite: 25, output: 75 } },
  },
  "gpt-6.1-sol": {
    rates: { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10 },
    long: { above: 272_000, rates: { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 15 } },
  },
  "gpt-6-luna": {
    rates: { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 },
    long: {
      above: 272_000,
      rates: { input: 0.2, cacheRead: 0.02, cacheWrite: 0.25, output: 0.75 },
    },
  },
};

export type MeteredUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

/** The Claude model in a provider model ID such as `anthropic/claude-opus-5.5`, which Eve reports. */
export function claudeModel(modelId: string | undefined): string | undefined {
  const parts = modelParts(modelId ?? "");
  if (parts?.provider !== "anthropic") return undefined;
  const model = /^claude-[a-z]+-\d+(?:[.-]\d{1,2})?(?=$|-\d{8}$)/.exec(parts.name)?.[0];
  const known = model?.replace(".", "-");
  return known && known in claudePricing ? known : undefined;
}

/** The priced model in IDs such as `anthropic/claude-haiku-5.5`, `codex:gpt-6.1-sol` or `openai/gpt-6-luna`. */
export function pricedModel(modelId: string | undefined): string | undefined {
  const parts = modelParts(modelId ?? "");
  if (parts?.provider !== "codex") return claudeModel(modelId);
  return parts.name in codexPricing ? parts.name : undefined;
}

const pricing = (modelId: string | undefined) => {
  const model = pricedModel(modelId);
  return model ? (codexPricing[model] ?? claudePricing[model]) : undefined;
};

/** True for models used through a subscription (Codex, OpenCode Go) rather than billed per token. */
export function isPlanBilled(modelId: string | undefined): boolean {
  const provider = modelParts(modelId ?? "")?.provider;
  return provider === "codex" || provider === "opencode-go";
}

/** The API rates a prompt of this size pays, plan-billed or not. */
export function apiRates(modelId: string | undefined, inputTokens: number): Rates | undefined {
  const model = pricing(modelId);
  return model?.long && inputTokens > model.long.above ? model.long.rates : model?.rates;
}

/** The rates a step's prompt is billed at, or undefined when the model is not metered. */
export function stepRates(modelId: string | undefined, inputTokens: number): Rates | undefined {
  return isPlanBilled(modelId) ? undefined : apiRates(modelId, inputTokens);
}

const priced = (rates: Rates | undefined, usage: MeteredUsage) =>
  rates && usage.inputTokens !== undefined && usage.outputTokens !== undefined
    ? costAt(rates, { ...usage, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens })
    : undefined;

/**
 * The API cost of one model step, or undefined when the model is billed by plan
 * (Codex, OpenCode Go) or the usage is incomplete. `inputTokens` includes cache
 * reads and writes, as Eve reports it. Prompt-cache writes use the 5-minute rate.
 */
export function stepCostUsd(modelId: string | undefined, usage: MeteredUsage): number | undefined {
  return priced(stepRates(modelId, usage.inputTokens ?? 0), usage);
}

/**
 * What the usage would cost at the provider's API prices, including plan-billed
 * Codex models; undefined for models without published rates (OpenCode Go).
 */
export function apiCostUsd(modelId: string | undefined, usage: MeteredUsage): number | undefined {
  return priced(apiRates(modelId, usage.inputTokens ?? 0), usage);
}

/** Usage priced at the given rates. */
export function costAt(
  rates: Rates,
  usage: MeteredUsage & { inputTokens: number; outputTokens: number },
): number {
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  const uncached = Math.max(0, usage.inputTokens - cacheRead - cacheWrite);
  return (
    (uncached * rates.input +
      cacheWrite * rates.cacheWrite +
      cacheRead * rates.cacheRead +
      usage.outputTokens * rates.output) /
    1_000_000
  );
}

export function formatUsd(value: number): string {
  if (value === 0) return "$0";
  if (value < 0.01) return "<$0.01";
  return `$${value.toFixed(value < 10 ? 2 : 1)}`;
}
