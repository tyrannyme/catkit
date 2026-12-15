import { defineState } from "eve/context";
import type { ApprovalConfiguration } from "eve/tools/approval";
import { messageContext } from "../../src/shared/chat-message.ts";
import { askEngine } from "./engine-call.ts";

/** Whether the user's latest message pre-approved paid generations. */
const preApproved = defineState<boolean>("catkit.paid-generations-approved", () => false);

export function rememberPaidGenerations(message: string): void {
  preApproved.update(() => messageContext(message)?.paidGenerations === "pre-approved");
}

/** Why a call asks although paid generations are pre-approved, from its check to its card. */
const reasons = new Map<string, string>();

/** The engine's reason to ask for a pre-approved call; undefined when it may run by itself. */
async function reasonToAsk(operation: string, input: object): Promise<string | undefined> {
  try {
    const reply = await askEngine("paid_asks", { operation, input }, "chat");
    if (reply.ok && "result" in reply) return (reply.result.data as { why?: string }).why;
    return reply.ok ? "CatKit couldn't check the day's limit." : reply.error.message;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Skips the approval only when the user pre-approved paid generations and that covers the call. */
export const paidGenerationApproval = {
  async request({ callId, toolName, toolInput }) {
    if (!preApproved.get()) return "user-approval";
    const why = await reasonToAsk(toolName, toolInput ?? {});
    if (why) reasons.set(callId, why);
    return why ? "user-approval" : "not-applicable";
  },
  /** The card says by itself what the call is and costs, so only a reason needs words. */
  prompt({ callId }) {
    const why = reasons.get(callId) ?? "";
    reasons.delete(callId);
    return why;
  },
} satisfies ApprovalConfiguration<any>;
