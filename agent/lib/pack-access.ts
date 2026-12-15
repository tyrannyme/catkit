import { defineState } from "eve/context";
import { currentInvocation } from "../../src/engine/context.ts";
import type { Conversation } from "../../src/engine/protocol.ts";
import { endTurn, getPack, setTurnOrigin, type TurnOrigin } from "../../src/main/store.ts";
import type { TurnOutcome } from "../../src/shared/turn-changes.ts";
import { contextPacks, messageContext, type MentionedPack } from "../../src/shared/chat-message.ts";

/**
 * The packs a thread's tools may use: its own pack, which every CatKit message
 * names, and the packs its messages mentioned with `@{pack: Name}`, which stay
 * read-only. Mentions add up over the thread, so a later turn can still read them.
 */
type PackAccess = {
  packId: string | null;
  threadId?: string | null;
  /**
   * The CatKit turn named by the first message of the running agent turn, whose record
   * its tools' writes join. A steer later in the same agent turn doesn't move it.
   */
  turnId?: string | null;
  /** The running agent turn has read its first message. */
  turnBound?: boolean;
  title?: string | null;
  mentioned: MentionedPack[];
};

const packAccess = defineState<PackAccess>("catkit.pack-access", () => ({
  packId: null,
  threadId: null,
  turnId: null,
  mentioned: [],
}));

/** A new agent turn takes its CatKit turn from the first message it reads. */
export function startAgentTurn(): void {
  packAccess.update((current) => ({ ...current, turnId: null, turnBound: false }));
}

/** `grantOnly` replays an earlier message for its pack grants, leaving the running turn as it is. */
export function rememberPackAccess(
  message: string,
  { grantOnly = false }: { grantOnly?: boolean } = {},
): void {
  const context = messageContext(message);
  if (!context) return;
  const own = typeof context.catkitPackId === "string" ? context.catkitPackId : null;
  const thread = typeof context.catkitThreadId === "string" ? context.catkitThreadId : null;
  const turn = typeof context.catkitTurnId === "string" ? context.catkitTurnId : null;
  const title = typeof context.threadTitle === "string" ? context.threadTitle : null;
  const mentioned = contextPacks(context).filter((item) => item.packId !== own);
  packAccess.update((current) => ({
    packId: own ?? current.packId,
    threadId: thread ?? current.threadId ?? null,
    // A message without one (an older client) isn't part of a recorded turn.
    ...(grantOnly || current.turnBound
      ? { turnId: current.turnId ?? null, turnBound: current.turnBound ?? false }
      : { turnId: turn, turnBound: true }),
    title: title ?? current.title ?? null,
    mentioned: [
      ...current.mentioned.filter((item) => !mentioned.some((next) => next.packId === item.packId)),
      ...mentioned,
    ].slice(-24),
  }));
}

/** In the engine, what the conversation's call carries; in Eve, where the conversation runs, its state. */
function currentAccess(): PackAccess | undefined {
  const called = currentInvocation();
  if (called) return called.conversation;
  try {
    return packAccess.get();
  } catch {
    return undefined;
  }
}

/** What a tool call takes to the engine of the conversation making it, with its title. */
export function conversationAccess(): Pick<
  Conversation,
  "packId" | "threadId" | "turnId" | "mentioned"
> & { title: string | null } {
  const { packId, threadId = null, turnId = null, title = null, mentioned } = packAccess.get();
  return { packId, threadId, turnId, title, mentioned };
}

/** The conversation's own pack; null outside one, where the calling agent names the pack itself. */
export function currentPackId(): string | null {
  return currentAccess()?.packId ?? null;
}

/** The CatKit conversation a tool runs for; null outside one, such as over MCP. */
export function currentThreadId(): string | null {
  return currentAccess()?.threadId ?? null;
}

function currentTurn(): TurnOrigin | null {
  const access = currentAccess();
  return access?.packId && access.threadId && access.turnId && /^[a-f0-9-]{36}$/.test(access.turnId)
    ? { packId: access.packId, threadId: access.threadId, turnId: access.turnId }
    : null;
}

// Writes a tool makes in its thread's own pack belong to the turn it runs in.
setTurnOrigin(currentTurn);

/**
 * The agent turn ended: so did its CatKit turn's record, if still open. This is the
 * one place that sees every agent turn end, including one a held steer started in a
 * session the window has since left for a fresh one. The window closes it too, as a
 * fallback for turns Eve never ran; whichever comes first closes it.
 */
export function endAgentTurn(outcome: TurnOutcome): void {
  const turn = currentTurn();
  packAccess.update((current) => ({ ...current, turnId: null, turnBound: false }));
  if (!turn) return;
  try {
    endTurn(turn.packId, turn.threadId, turn.turnId, outcome);
  } catch (cause) {
    console.warn("[catkit] Could not close the turn's record:", cause);
  }
}

/** The pack when it is one this thread mentioned rather than its own, so tools can mark it read-only. */
export function mentionedPack(packId: string): MentionedPack | undefined {
  const access = currentAccess();
  return access?.packId && packId !== access.packId
    ? access.mentioned.find((item) => item.packId === packId)
    : undefined;
}

const named = (packId: string) => {
  try {
    return `${getPack(packId).name} (${packId})`;
  } catch {
    return packId;
  }
};

/** Throws unless tools may read the pack: the thread's own pack or one its messages mentioned. */
export function readablePack(packId: string): void {
  const access = currentAccess();
  if (!access?.packId || packId === access.packId) return;
  if (access.mentioned.some((item) => item.packId === packId)) return;
  const readable = access.mentioned.map((item) => `${item.name} (${item.packId})`).join(", ");
  throw new Error(
    `Pack ${packId} is not part of this chat. Tools read only this thread's pack, ${named(access.packId)}, and packs the user mentioned with @{pack: Name}${readable ? `: ${readable}` : "; none is mentioned"}. Ask the user to mention the pack if you need it.`,
  );
}

/** Throws unless tools may change the pack: only the thread's own pack. Mentioned packs are read-only. */
export function writablePack(packId: string): void {
  const access = currentAccess();
  if (!access?.packId || packId === access.packId) return;
  const mentioned = access.mentioned.find((item) => item.packId === packId);
  if (!mentioned) return readablePack(packId);
  throw new Error(
    `${mentioned.name} is read-only in this chat: the user mentioned it for reference. Only this thread's pack, ${named(access.packId)}, can be changed. Copy the modules, palettes or models you need with import_from_pack and change the copies.`,
  );
}
