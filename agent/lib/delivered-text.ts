import type { HookEvent } from "eve/hooks";

/** The text of a message a turn took in; CatKit's context rides at its start. */
export function deliveredText(event: HookEvent<"delivery.consumed">): string {
  return event.data.parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n");
}
