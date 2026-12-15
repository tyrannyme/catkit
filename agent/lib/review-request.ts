import { defineState } from "eve/context";
import { chatMemoryDirectory } from "../../src/main/store.ts";
import { messageContext, visibleChatText } from "../../src/shared/chat-message.ts";
import { isAutomaticMessage } from "../../src/shared/chat-continuation.ts";
import type { Pack } from "../../src/shared/pack.ts";
import { currentInvocation } from "../../src/engine/context.ts";
import type { PersonRequest } from "../../src/engine/protocol.ts";
import { latestUserMessage } from "./chat-memory-store.ts";
import { currentThreadId } from "./pack-access.ts";

/**
 * Session state survives compaction without asking the creator to restate the
 * request. `undefined` means this session has seen none yet; `null` means the
 * latest message made no request, such as one with only images.
 */
export const activeReviewRequest = defineState<PersonRequest | null | undefined>(
  "catkit.review-request",
  () => undefined,
);

/** The request a user message makes; null for an automatic message or an empty one. */
function requestOf(message: string): PersonRequest | null {
  const text = visibleChatText(message);
  if (isAutomaticMessage(text) || !text.trim()) return null;
  const context = messageContext(message);
  const scope = context?.threadScope as { kind?: unknown; itemId?: unknown } | undefined;
  return {
    text,
    ...(typeof context?.catkitPackId === "string" ? { packId: context.catkitPackId } : {}),
    ...(scope?.kind === "model" && typeof scope.itemId === "string"
      ? { modelId: scope.itemId }
      : {}),
  };
}

export function rememberReviewRequest(message: string): void {
  if (isAutomaticMessage(visibleChatText(message))) return;
  const request = requestOf(message);
  activeReviewRequest.update(() => request);
}

/**
 * CatKit starts each follow-up, resume and next turn in a fresh session, whose
 * state is empty. The thread's stored messages still hold the user's latest request.
 */
function storedRequest(packId: string): PersonRequest | null {
  const threadId = currentThreadId();
  if (!threadId) return null;
  try {
    // The latest message of the user's, even one with no text: it replaces an older request.
    const message = latestUserMessage(
      chatMemoryDirectory(packId, threadId),
      (entry) => !isAutomaticMessage(visibleChatText(entry.text)),
    );
    if (message === undefined) return null;
    const request = requestOf(message.text);
    activeReviewRequest.update(() => request);
    return request;
  } catch {
    return null;
  }
}

/** The person's latest request, as the conversation's session or its stored messages have it. */
export function latestRequest(packId: string | null): PersonRequest | null {
  const called = currentInvocation();
  if (called) return called.conversation?.request ?? null;
  let request: PersonRequest | null | undefined;
  try {
    request = activeReviewRequest.get();
  } catch {
    // Outside a conversation nothing was asked here.
    return null;
  }
  if (request !== undefined) return request;
  return packId ? storedRequest(packId) : null;
}

/**
 * The latest request for a model's review. A request from a pack-wide thread may
 * describe several models, so its scope tells the reviewer to apply only what
 * concerns the model under review.
 */
export type ScopedRequest = { text: string; scope: "model" | "pack" };

export function reviewRequestFor(packId: string, modelId: string): ScopedRequest | undefined {
  const request = latestRequest(packId);
  if (
    !request ||
    (request.packId && request.packId !== packId) ||
    (request.modelId && request.modelId !== modelId)
  )
    return undefined;
  return { text: request.text, scope: request.modelId ? "model" : "pack" };
}

/** A pack model or reference that a request or brief names. */
export type Mention = { kind: "model" | "reference"; id: string; name: string };

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The pack items a request or brief names, so the reviewer opens them rather than
 * guessing: chat @-tags (`@{Lantern}`, `@{pack reference: Moodboard}`,
 * `@{model reference: Sketch}`) and other models' full names in plain text.
 */
export function requestMentions(text: string, pack: Pack, modelId: string): Mention[] {
  const found = new Map<string, Mention>();
  const add = (mention: Mention) => found.set(mention.id, mention);
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const others = pack.models.filter((model) => model.id !== modelId);
  for (const [, tag] of text.matchAll(/@\{([^}\n]{1,200})\}/g)) {
    const reference = /^(pack|model) reference:\s*(.+)$/i.exec(tag!);
    if (reference) {
      const pool =
        reference[1]!.toLowerCase() === "pack"
          ? pack.references
          : pack.models.flatMap((model) => model.references);
      const match = pool.find((item) => same(item.name, reference[2]!));
      if (match) add({ kind: "reference", id: match.id, name: match.name });
      continue;
    }
    const model = others.find((item) => same(item.name, tag!));
    if (model) add({ kind: "model", id: model.id, name: model.name });
  }
  // Short names such as "Cup" would match ordinary words.
  for (const model of others)
    if (
      model.name.trim().length >= 4 &&
      new RegExp(`(?<![\\p{L}\\p{N}])${escaped(model.name.trim())}(?![\\p{L}\\p{N}])`, "iu").test(
        text,
      )
    )
      add({ kind: "model", id: model.id, name: model.name });
  return [...found.values()].slice(0, 8);
}

const packReferenceTag = /@\{pack reference:\s*([^}\n]{1,200})\}/gi;

/**
 * The pack references a review uses: those the candidate's brief or request names
 * first, then the pack-wide ones. A pack reference another model's brief tags, such as
 * a creature's concept sheet, belongs to that model and stays out of unrelated reviews.
 */
export function reviewPackReferences(pack: Pack, mentions: readonly Mention[]): Pack["references"] {
  const tagged = new Set(
    pack.models.flatMap((model) =>
      [...model.brief.matchAll(packReferenceTag)].map(([, name]) => name!.trim().toLowerCase()),
    ),
  );
  const named = new Set(
    mentions.filter((item) => item.kind === "reference").map((item) => item.id),
  );
  return [
    ...pack.references.filter((reference) => named.has(reference.id)),
    ...pack.references.filter(
      (reference) => !named.has(reference.id) && !tagged.has(reference.name.trim().toLowerCase()),
    ),
  ];
}
