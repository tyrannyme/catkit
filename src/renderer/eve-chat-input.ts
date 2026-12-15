import {
  updateToolMessages,
  type ChatMessage,
  type OpenCall,
  type StreamEvent,
} from "./eve-chat-state.ts";
import { DECLINED_ERROR, UNAPPROVED_ERROR } from "./tool-error.ts";

/** A request for the user's input: a tool approval or a question. */
export type PendingInput = {
  /** Eve's interaction ID, which the answer names. */
  requestId: string;
  /** "tool-approval" for an approval, otherwise Eve's kind, such as "question". */
  kind: string;
  prompt: string;
  action?: { callId?: string; toolName?: string; input?: Record<string, unknown> };
  options?: Array<{ id: string; label: string }>;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The request an `interaction.opened` event asks, with the call it is about: `calls`
 * holds the open calls, and a relayed request names its call itself.
 */
function openedRequest(
  event: StreamEvent,
  calls: ReadonlyMap<string, OpenCall>,
): PendingInput | undefined {
  const data = event.data;
  const request = record(data?.request);
  if (typeof data?.interactionId !== "string" || !request) return undefined;
  const callId = record(data.subject)?.callId;
  const relayed = record(record(data.origin)?.call);
  const call = typeof callId === "string" ? calls.get(callId) : undefined;
  const toolName = call?.name ?? (typeof relayed?.name === "string" ? relayed.name : undefined);
  const input = call?.input ?? record(relayed?.input);
  const options = Array.isArray(request.options)
    ? request.options.flatMap((option) => {
        const item = record(option);
        return typeof item?.id === "string" && typeof item.label === "string"
          ? [{ id: item.id, label: item.label }]
          : [];
      })
    : undefined;
  return {
    requestId: data.interactionId,
    kind: request.kind === "approval" ? "tool-approval" : String(request.kind ?? "question"),
    prompt: typeof request.prompt === "string" ? request.prompt : "",
    ...(typeof callId === "string" && {
      action: { callId, ...(toolName && { toolName }), ...(input && { input }) },
    }),
    ...(options && { options }),
  };
}

export function pendingAfterEvent(
  pending: PendingInput[],
  event: StreamEvent,
  calls: ReadonlyMap<string, OpenCall> = new Map(),
): PendingInput[] {
  if (event.type === "interaction.opened") {
    const request = openedRequest(event, calls);
    if (!request) return pending;
    return [...pending.filter((entry) => entry.requestId !== request.requestId), request];
  }
  if (event.type === "interaction.settled") {
    const id = event.data?.interactionId;
    return pending.some((request) => request.requestId === id)
      ? pending.filter((request) => request.requestId !== id)
      : pending;
  }
  // A turn that stops or a session that ends withdraws what it asked. A paused turn
  // keeps its requests: only the user's answer resolves them.
  if (
    (event.type === "turn.settled" && event.data?.outcome !== "completed") ||
    event.type === "session.ended"
  )
    return pending.length ? [] : pending;
  return pending;
}

export function inputToolMessages(
  messages: ChatMessage[],
  pending: PendingInput[],
  event: StreamEvent,
  calls: ReadonlyMap<string, OpenCall> = new Map(),
): ChatMessage[] {
  let next = messages;
  if (event.type === "interaction.opened") {
    const request = openedRequest(event, calls);
    const callId = request?.action?.callId;
    if (request?.kind !== "tool-approval" || !callId) return next;
    next = updateToolMessages(
      next,
      { type: "call.requested", data: { callId }, ...(event.meta && { meta: event.meta }) },
      calls.get(callId) ??
        (request.action?.toolName ? { name: request.action.toolName } : undefined),
    );
    next = next.map((message) => ({
      ...message,
      parts: message.parts.map((part) =>
        part.type === "tool" &&
        part.callId === callId &&
        part.state !== "done" &&
        part.state !== "failed"
          ? { ...part, state: "waiting" }
          : part,
      ),
    }));
  }
  if (event.type === "interaction.settled") {
    const request = pending.find((item) => item.requestId === event.data?.interactionId);
    const callId = request?.action?.callId;
    if (!callId) return next;
    const outcome = event.data?.outcome;
    next = next.map((message) => ({
      ...message,
      parts: message.parts.map((part) =>
        part.type === "tool" && part.callId === callId && part.state === "waiting"
          ? outcome === "accepted"
            ? { ...part, state: "working" }
            : {
                ...part,
                state: "failed",
                error: outcome === "declined" ? DECLINED_ERROR : UNAPPROVED_ERROR,
              }
          : part,
      ),
    }));
  }
  return next;
}
