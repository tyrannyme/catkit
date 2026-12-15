import crypto from "node:crypto";
import type { ToolContext } from "eve/tools";
import { rememberAgentRoles } from "../agent/lib/agent-roles.ts";
import { rememberPackAccess, startAgentTurn } from "../agent/lib/pack-access.ts";
import { rememberReviewRequest } from "../agent/lib/review-request.ts";
import type { Client } from "../src/engine/client.ts";

// Eve keeps a session's state, which `defineState` reads, in a context container.
const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

interface Chat {
  packId: string;
  threadId?: string;
  turnId?: string;
  context?: object;
}

interface Call {
  callId?: string;
  signal?: AbortSignal;
  approved?: boolean;
}

/** Gives Eve's tools this engine instead of one they would start. */
export function studioUses(call: Client["call"]): void {
  const { __catkitEngine } = globalThis as unknown as { __catkitEngine: { client?: Client } };
  __catkitEngine.client = { call, close: async () => undefined };
}

/** A conversation whose tools are called as Eve calls them. */
export function chat({ packId, threadId, turnId, context }: Chat) {
  const container = new ContextContainer();
  const id = `wrun_${crypto.randomUUID().replaceAll("-", "")}`;
  const message = `<catkit-context>\n${JSON.stringify({
    catkitPackId: packId,
    catkitThreadId: threadId,
    catkitTurnId: turnId,
    threadTitle: "Market stalls",
    ...context,
  })}\n</catkit-context>\nBuild me a barrel`;
  contextStorage.run(container, () => {
    startAgentTurn();
    rememberPackAccess(message);
    rememberAgentRoles(message);
    rememberReviewRequest(message);
  });
  return {
    id,
    async use(tool: string, input: object, { callId, signal, approved }: Call = {}) {
      const { default: definition } = (await import(`../agent/tools/${tool}.ts`)) as {
        default: {
          inputSchema: { parse(input: object): object };
          execute(input: object, ctx: ToolContext): Promise<any>;
        };
      };
      const ctx = {
        toolName: tool,
        callId: callId ?? crypto.randomUUID(),
        session: { id },
        abortSignal: signal ?? new AbortController().signal,
        ...(approved && { approval: { approved: true } }),
      } as unknown as ToolContext;
      return contextStorage.run(container, () =>
        definition.execute(definition.inputSchema.parse(input), ctx),
      );
    },
  };
}
