export type SessionRunStatus = "running" | "completed" | "failed" | "missing" | "unknown";

type TailEvent = { type: string; data?: unknown };

/** Errors Eve throws for a session it has no run or history for (`isMissingWorkflowRunError`). */
const missingErrors = new Set([
  "WorkflowRunNotFoundError",
  "RunExpiredError",
  "StreamExpiredError",
]);

function isMissing(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause)
    if (missingErrors.has(cause.name)) return true;
  return false;
}

/**
 * Whether a session has ended, from its newest stored line: a session ends with
 * `session.ended`, whichever run holds it after a handoff. Any other session can
 * still run, even one left behind by a restart, which CatKit's restart check judges.
 */
export async function readSessionRunStatus(
  sessionId: string,
  readTail: (sessionId: string) => AsyncIterable<TailEvent>,
): Promise<SessionRunStatus> {
  try {
    for await (const event of readTail(sessionId))
      if (event.type === "session.ended")
        return (event.data as { outcome?: unknown } | undefined)?.outcome === "failed"
          ? "failed"
          : "completed";
    return "running";
  } catch (error) {
    // A copied project or cleared Eve store keeps session IDs Eve no longer has.
    return isMissing(error) ? "missing" : "unknown";
  }
}
