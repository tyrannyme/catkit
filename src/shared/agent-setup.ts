import {
  conductorModelLabel,
  conductorProvider,
  isTestedModel,
  knownConductorModel,
  providerId,
  providerModelName,
  type ConductorModelId,
} from "./models.ts";
import { defaultImageModel, imageModelId } from "./image-models.ts";
import { reasoningLevel, recommendedReasoning, type ReasoningLevel } from "./reasoning.ts";

/** A model and its effort; null effort keeps the model's own default (OpenCode Go, endpoints). */
export type RoleChoice = { model: ConductorModelId; reasoning: ReasoningLevel | null };

/** Providers whose own search tool `web_search` can use. OpenCode Go has none. */
export const researchProviders = ["codex", "anthropic"] as const;
export type ResearchProvider = (typeof researchProviders)[number];

/** The model each research provider searches with. */
export const researchModels = {
  codex: "gpt-6-luna",
  // Dynamic-filtering web search runs on Opus and Sonnet, not Haiku.
  anthropic: "claude-sonnet-5-5",
} as const satisfies Record<ResearchProvider, ConductorModelId>;

export type ReviewFallback = "keep" | "ready";

export type AgentRoles = {
  /** Chats and builds. Travels as the message's model prefix and `reasoning`. */
  builder: RoleChoice;
  /** Judges a model before it can be marked ready, and blockouts before detailing. */
  reviewer: RoleChoice;
  research: ResearchProvider;
  /** What setting ready does when the reviewer can't run. */
  reviewUnavailable: ReviewFallback;
  /**
   * Skips the reviewer to move fast: ready needs only CatKit's automatic checks, and
   * blockouts aren't reviewed. Like the image model, it stays when the setup changes.
   */
  skipReview: boolean;
  /** The OpenRouter model `generate_reference_image` draws concept images with. */
  images: { model: string };
};

export type AgentSetup = { id: string; name: string; roles: AgentRoles };

/** MCP calls and messages without a reviewer use Astra. Explicit setups keep their roles. */
export const defaultReviewer: RoleChoice = { model: "gpt-6.3-astra", reasoning: "high" };
export const defaultResearch: ResearchProvider = "codex";
export const defaultReviewFallback: ReviewFallback = "keep";
export const defaultSkipReview = false;
export const defaultImages = { model: defaultImageModel };

export function roleChoice(model: ConductorModelId, reasoning?: unknown): RoleChoice {
  const recommended = recommendedReasoning[conductorProvider(model)];
  return { model, reasoning: recommended && (reasoningLevel(reasoning) ?? recommended) };
}

function setup(
  id: string,
  name: string,
  builder: RoleChoice,
  reviewer: RoleChoice,
  research: ResearchProvider,
): AgentSetup {
  return {
    id,
    name,
    roles: {
      builder,
      reviewer,
      research,
      reviewUnavailable: "keep",
      skipReview: defaultSkipReview,
      images: defaultImages,
    },
  };
}

// Frontier and budget for each provider and across them, chosen with `pnpm benchmark` on
// the knight and well subjects, rated by a person: Astra built the best results on both
// and, as reviewer, agreed with the ratings most and changed its mind least. Sol built
// well for a quarter of the cost. Sonnet and Luna passed too many failed results to
// review, and Haiku and Luna built little worth shipping. Claude setups review with Opus, the Claude
// reviewer with the fewest false passes on the knight. Mixed setups search with
// Codex, which the plan covers.
export const builtInSetups: AgentSetup[] = [
  setup(
    "codex-frontier",
    "Codex frontier",
    roleChoice("gpt-6.3-astra"),
    roleChoice("gpt-6.3-astra"),
    "codex",
  ),
  setup(
    "codex-budget",
    "Codex budget",
    roleChoice("gpt-6.1-sol"),
    roleChoice("gpt-6.1-sol"),
    "codex",
  ),
  setup(
    "claude-frontier",
    "Claude frontier",
    roleChoice("claude-opus-5-5"),
    roleChoice("claude-opus-5-5"),
    "anthropic",
  ),
  setup(
    "claude-budget",
    "Claude budget",
    roleChoice("claude-sonnet-5-5"),
    roleChoice("claude-opus-5-5"),
    "anthropic",
  ),
  setup(
    "mixed-frontier",
    "Mixed frontier",
    roleChoice("gpt-6.3-astra"),
    roleChoice("claude-opus-5-5"),
    "codex",
  ),
  setup(
    "mixed-budget",
    "Mixed budget",
    roleChoice("gpt-6.1-sol"),
    roleChoice("claude-opus-5-5"),
    "codex",
  ),
];

/** Without a chosen setup: Sol builds and reviews, Codex searches. */
export const defaultRoles = builtInSetups.find((item) => item.id === "codex-budget")!.roles;

function parseRole(value: unknown): RoleChoice | undefined {
  const role = value as { model?: unknown; reasoning?: unknown } | null;
  const model = knownConductorModel(role?.model);
  return model && roleChoice(model, role?.reasoning);
}

/** Roles read from storage or a message; missing or unknown parts use `fallback`'s. */
export function parseRoles(value: unknown, fallback: AgentRoles = defaultRoles): AgentRoles {
  const roles = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const imageModel = imageModelId((roles.images as { model?: unknown } | null)?.model);
  return {
    builder: parseRole(roles.builder) ?? fallback.builder,
    reviewer: parseRole(roles.reviewer) ?? fallback.reviewer,
    research: researchProviders.includes(roles.research as ResearchProvider)
      ? (roles.research as ResearchProvider)
      : fallback.research,
    reviewUnavailable:
      roles.reviewUnavailable === "ready" || roles.reviewUnavailable === "keep"
        ? roles.reviewUnavailable
        : fallback.reviewUnavailable,
    skipReview: typeof roles.skipReview === "boolean" ? roles.skipReview : fallback.skipReview,
    images: imageModel ? { model: imageModel } : fallback.images,
  };
}

export function parseSetups(value: unknown): AgentSetup[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: Partial<AgentSetup> | null) =>
    typeof item?.id === "string" && typeof item.name === "string" && item.name.trim()
      ? [{ id: item.id, name: item.name.trim().slice(0, 40), roles: parseRoles(item.roles) }]
      : [],
  );
}

/** Whether two setups match; skipping review and the image model are chosen apart from setups. */
export function sameRoles(a: AgentRoles, b: AgentRoles): boolean {
  const same = (x: RoleChoice, y: RoleChoice) => x.model === y.model && x.reasoning === y.reasoning;
  return (
    same(a.builder, b.builder) &&
    same(a.reviewer, b.reviewer) &&
    a.research === b.research &&
    a.reviewUnavailable === b.reviewUnavailable
  );
}

/** Providers a setup needs connected, as model IDs write them. */
export function rolesProviders(roles: AgentRoles): Set<string> {
  return new Set<string>([
    providerId(roles.builder.model),
    providerId(roles.reviewer.model),
    roles.research,
  ]);
}

/**
 * The roles a message carries in its context. The builder is left out: it already
 * travels as the model prefix and `reasoning`.
 */
export function rolesContext(roles: AgentRoles) {
  return {
    reviewer: roles.reviewer,
    research: roles.research,
    reviewUnavailable: roles.reviewUnavailable,
    skipReview: roles.skipReview,
    images: roles.images,
  };
}

export type MessageRoles = Omit<AgentRoles, "builder">;

/** The non-builder roles from a message context, defaulting each part a message leaves out. */
export function messageRoles(context: Record<string, unknown> | undefined): MessageRoles {
  const { builder: _builder, ...roles } = parseRoles(context?.roles, {
    ...defaultRoles,
    reviewer: defaultReviewer,
    research: defaultResearch,
    reviewUnavailable: defaultReviewFallback,
    skipReview: defaultSkipReview,
    images: defaultImages,
  });
  return roles;
}

/** The model's name where there is little room: an untested one's own, without its provider. */
export function roleLabel({ model }: Pick<RoleChoice, "model">): string {
  return isTestedModel(model) ? conductorModelLabel(model) : providerModelName(model);
}
