import { readFile } from "node:fs/promises";
import type { ToolContext } from "eve/tools";
import {
  connectEngine,
  engineByCommand,
  runningEngine,
  type Client,
} from "../../src/engine/client.ts";
import type { Conversation, Reply } from "../../src/engine/protocol.ts";
import type { ErrorInfo } from "../../src/shared/errors.ts";
import { defaultThreadTitle } from "../../src/shared/chat-threads.ts";
import { currentRoles } from "./agent-roles.ts";
import { conversationAccess } from "./pack-access.ts";
import { userFolder } from "./provider-settings.ts";
import { latestRequest } from "./review-request.ts";

// Eve may load this module into several bundles; they share one connection and one count.
const shared = globalThis as {
  __catkitEngine?: { client?: Client; calls: Map<string, { owner: string; running: number }> };
};
const state = (shared.__catkitEngine ??= { calls: new Map() });

/** The engine of this app's library, which its own `catkit` command finds or starts. */
function engine(): Client {
  if (state.client) return state.client;
  const library = process.env.CATKIT_DATA_DIR;
  const userData = userFolder();
  if (!library || !userData)
    throw new Error("Start the agent through CatKit, which has the packs.");
  return (state.client = connectEngine(
    engineByCommand({ library, userData }, process.env.CATKIT_APP_ROOT),
  ));
}

/** Asks the engine something as `owner`, outside any conversation's tools. */
export const askEngine = (operation: string, input: object, owner: string): Promise<Reply> =>
  engine().call(
    { name: operation, kind: "read" },
    { input: { ...input }, owner, cwd: process.cwd(), waitSeconds: 0 },
  );

/** Whether the app or anyone else used the library's engine yet, for what isn't worth starting one. */
export async function engineInUse(): Promise<boolean> {
  if (state.client) return true;
  const library = process.env.CATKIT_DATA_DIR;
  return library !== undefined && (await runningEngine(library)) !== undefined;
}

/** What a tool's error says to the agent: what happened, then what to do about it. */
export function errorText({ code, message, next }: ErrorInfo): string {
  // Chat tools have no time limit to raise, which is what it advises.
  return next && code !== "blender_timeout" && !message.includes(next)
    ? `${message} ${next}`
    : message;
}

/** How long a cancelled call waits to hear what became of it. */
const farewellMs = 3_000;

/**
 * Runs a chat tool in the engine, carrying the conversation it is called from. The call's
 * ID makes it happen once: Eve runs a step again after a restart, and then gets the first
 * run's outcome. Cancelling the turn cancels the job; Eve going away doesn't.
 */
export async function runInEngine(tool: string, input: unknown, ctx: ToolContext) {
  const { abortSignal, approval, callId, session } = ctx;
  abortSignal.throwIfAborted();
  const { title, ...access } = conversationAccess();
  const conversation: Conversation = {
    ...access,
    roles: currentRoles(),
    request: latestRequest(access.packId),
    approved: approval !== undefined,
  };
  const name = `chat ${JSON.stringify(title ?? defaultThreadTitle)}`;
  const owner = access.threadId ? `${name} (${access.threadId.slice(0, 8)})` : name;
  const ask = (operation: string, given: object) => askEngine(operation, given, owner);

  const calls = state.calls.get(session.id) ?? { owner, running: 0 };
  calls.running += 1;
  state.calls.set(session.id, calls);
  let forget = () => {};
  try {
    let reply = await engine().call(
      { name: tool, kind: "read" },
      {
        input: { ...(input as object), requestId: `${session.id}:${callId}` },
        owner,
        cwd: process.cwd(),
        waitSeconds: 0,
        conversation,
      },
    );
    const jobId = reply.ok && "running" in reply ? reply.running.jobId : undefined;
    const cancelled = new Promise<Reply>((resolve) => {
      const cancel = () => {
        void ask("cancel_job", { jobId }).catch(() => undefined);
        const error = { code: "cancelled", message: "The call was cancelled." } as const;
        setTimeout(resolve, farewellMs, { ok: false, error });
      };
      if (!jobId) return;
      if (abortSignal.aborted) cancel();
      else abortSignal.addEventListener("abort", cancel, { once: true });
      forget = () => abortSignal.removeEventListener("abort", cancel);
    });
    while (reply.ok && "running" in reply)
      reply = await Promise.race([ask("get_job", { jobId, waitSeconds: 45 }), cancelled]);
    if (!reply.ok) throw new Error(errorText(reply.error));
    const { result } = reply as Extract<Reply, { result: unknown }>;
    const { file, warning } = result;
    const data = file ? JSON.parse(await readFile(file, "utf8")) : result.data;
    return warning && data && typeof data === "object" && !Array.isArray(data)
      ? { ...data, warning }
      : data;
  } finally {
    forget();
    calls.running -= 1;
    if (!calls.running) state.calls.delete(session.id);
  }
}

/**
 * Where a session's Blender work stands, for its chat to show: null when it has none,
 * otherwise the jobs ahead of it, whether it is running, and what the one at the front is.
 */
export async function blenderPlace(
  sessionId: string,
): Promise<{ ahead: number; running: boolean; label?: string } | null> {
  const calls = state.calls.get(sessionId);
  if (!calls) return null;
  const reply = await askEngine("blender_place", {}, calls.owner).catch(() => undefined);
  return reply?.ok && "result" in reply ? (reply.result.data as never) : null;
}
