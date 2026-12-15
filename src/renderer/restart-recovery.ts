import { continuationAllowed } from "../shared/chat-continuation.ts";

/**
 * After Eve restarts, its dev server sometimes leaves a cut-off run "running" with no
 * new events, so the chat would wait for it forever. A resumed run sends its first
 * events at once; one that stays silent this long after Eve started has been left
 * behind.
 */
export const restartQuietMs = 45_000;

export type RunEvidence = {
  /** Eve's status for the session; undefined when it couldn't be read. */
  status: string | undefined;
  /** When Eve's server process started (ms since the epoch), from the status route. */
  eveStartedAt: number | undefined;
  /** When the session's newest event happened (its `meta.at`); 0 before any arrived. */
  newestEventAt: number;
  /** The latest of: an event arrived, the stream connected, the conversation opened. */
  quietSince: number;
  /** The event stream is open, so an event would have been heard. */
  connected: boolean;
  /** The run waits for the user (an approval), so quiet is expected. */
  holding: boolean;
  now: number;
  quietMs?: number;
};

/**
 * Whether Eve left this run behind when it restarted: Eve still calls it running, yet
 * it has sent no event since Eve's process started, and the stream has been open and
 * quiet for the whole quiet period since then.
 *
 * Only an Eve restart counts. Eve runs outside the renderer, so after a renderer
 * reload a run inside a long Blender job or a slow model step goes on, and its newest
 * event is newer than Eve's start; it is never judged here. A run that sent anything
 * after the restart (a resumed run's `model.requested`) is left alone for good, even if
 * it stalls later: Eve gives a silent tool or model step no heartbeat, so later
 * silence can't be told from work. Stop releases such a run.
 */
export function leftBehind(evidence: RunEvidence): boolean {
  const { status, eveStartedAt, newestEventAt } = evidence;
  if (status !== "running" && status !== "pending") return false;
  if (!evidence.connected || evidence.holding) return false;
  if (!eveStartedAt || !newestEventAt || newestEventAt >= eveStartedAt) return false;
  const since = Math.max(evidence.quietSince, eveStartedAt);
  return evidence.now - since >= (evidence.quietMs ?? restartQuietMs);
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export const continuationsKey = (packId: string, threadId: string) =>
  `catkit.automaticContinuations.${packId}.${threadId}`;

/** When this conversation's automatic continuations and resumes were sent, newest last. */
export function readContinuations(storage: Storage, key: string, now: number): number[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((at): at is number => typeof at === "number" && now - at < 24 * 3_600_000)
      : [];
  } catch {
    return [];
  }
}

/** Whether another may be sent now; the history survives a restart, so a crash loop is capped. */
export function mayContinue(storage: Storage, key: string, now = Date.now()): boolean {
  return continuationAllowed(readContinuations(storage, key, now), now);
}

export function recordContinuation(storage: Storage, key: string, now = Date.now()): void {
  try {
    storage.setItem(key, JSON.stringify([...readContinuations(storage, key, now), now].slice(-10)));
  } catch {
    // A full or unavailable storage drops the history, and the cap with it.
  }
}
