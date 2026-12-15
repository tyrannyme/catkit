import { randomUUID } from "node:crypto";
import { defineState } from "eve/context";
import { chatgpt } from "eve/models/openai";
import type { LanguageModel } from "ai";
import {
  defaultImages,
  defaultResearch,
  defaultReviewer,
  defaultReviewFallback,
  defaultSkipReview,
  messageRoles,
  type MessageRoles,
  type RoleChoice,
} from "../../src/shared/agent-setup.ts";
import { currentInvocation } from "../../src/engine/context.ts";
import { messageContext } from "../../src/shared/chat-message.ts";
import {
  conductorModelId,
  conductorProvider,
  isCurrentClaude,
  providerModelName,
} from "../../src/shared/models.ts";
import { claude, claudeProviderOptions } from "./anthropic.ts";
import { withConnectionRetry } from "./connection-retry.ts";
import { endpointModel } from "./endpoint-model.ts";
import { openCodeGo } from "./opencode-go.ts";
import { withRefusalsExplained } from "./untested-model.ts";

/** The reviewer, research, review choices and image model the user's latest message chose. */
const chosenRoles = defineState<MessageRoles | null>("catkit.agent-roles", () => null);

export function rememberAgentRoles(message: string): void {
  chosenRoles.update(() => messageRoles(messageContext(message)));
}

export const unchosen: MessageRoles = {
  reviewer: defaultReviewer,
  research: defaultResearch,
  reviewUnavailable: defaultReviewFallback,
  skipReview: defaultSkipReview,
  images: defaultImages,
};

/** The roles of the call the engine runs, or in Eve those of the conversation. */
export function currentRoles(): MessageRoles {
  const called = currentInvocation()?.roles;
  if (called) return called;
  try {
    return chosenRoles.get() ?? unchosen;
  } catch {
    return unchosen;
  }
}

export function selectedReviewer(): RoleChoice {
  const { reviewer } = currentRoles();
  return { ...reviewer, model: conductorModelId(reviewer.model) };
}

export const selectedResearch = () => currentRoles().research;
export const selectedReviewFallback = () => currentRoles().reviewUnavailable;
export const selectedSkipReview = () => currentRoles().skipReview;
export const selectedImageModel = () => currentRoles().images.model;

/** Options for a direct `streamText` call on a role's model; `reasoning` maps to each provider's effort. */
export function roleModel(role: RoleChoice): {
  model: LanguageModel;
  reasoning?: NonNullable<RoleChoice["reasoning"]>;
  providerOptions?: typeof claudeProviderOptions;
} {
  const reasoning = role.reasoning ? { reasoning: role.reasoning } : {};
  const name = providerModelName(role.model);
  const ready = (model: LanguageModel) =>
    withConnectionRetry(withRefusalsExplained(role.model, model));
  switch (conductorProvider(role.model)) {
    case "anthropic":
      return {
        model: ready(claude(name)),
        ...reasoning,
        ...(isCurrentClaude(role.model) && { providerOptions: claudeProviderOptions }),
      };
    case "opencode-go":
      // Each review is its own conversation; OpenCode Go models keep their reasoning default.
      return { model: ready(openCodeGo(name, randomUUID())) };
    case "endpoint":
      return { model: ready(endpointModel(role.model)) };
    case "codex":
      return { model: ready(chatgpt(name)), ...reasoning };
  }
}

/** `streamText` reports a failed request as "No output generated"; keep the provider's own error. */
export function streamErrors() {
  let failure: unknown;
  return {
    onError: ({ error }: { error: unknown }) => {
      failure = error;
    },
    async read<T>(value: PromiseLike<T>): Promise<T> {
      try {
        return await value;
      } catch (cause) {
        throw failure ?? cause;
      }
    },
  };
}
