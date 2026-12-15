import { defineState } from "eve/context";
import { messageContext } from "../../src/shared/chat-message.ts";
import { reasoningLevel, type ReasoningLevel } from "../../src/shared/reasoning.ts";

/** The effort the user's latest message asked for; null keeps the provider's recommendation. */
const chosenReasoning = defineState<ReasoningLevel | null>("catkit.reasoning", () => null);

export function rememberReasoning(message: string): void {
  chosenReasoning.update(() => reasoningLevel(messageContext(message)?.reasoning) ?? null);
}

export function selectedReasoning(): ReasoningLevel | null {
  return chosenReasoning.get();
}
