import type { ConductorProvider } from "./models.ts";

export const reasoningLevels = ["low", "medium", "high", "xhigh"] as const;
export type ReasoningLevel = (typeof reasoningLevels)[number];

export const reasoningLabels: Record<ReasoningLevel, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
};

/**
 * The level each provider uses unless the user picks another. OpenCode Go
 * upstreams differ in which reasoning parameters they accept, so those models
 * keep their own defaults and ignore the picker, as do models on the person's own endpoints.
 */
export const recommendedReasoning = {
  codex: "high",
  anthropic: "high",
  "opencode-go": null,
  endpoint: null,
} as const satisfies Record<ConductorProvider, ReasoningLevel | null>;

export function reasoningLevel(value: unknown): ReasoningLevel | undefined {
  return reasoningLevels.includes(value as ReasoningLevel) ? (value as ReasoningLevel) : undefined;
}
