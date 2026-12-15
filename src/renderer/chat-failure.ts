export type ChatFailure = {
  kind: "setup" | "usage-limit" | "blender" | "connection" | "turn";
  message: string;
};

/** A model call waiting out a dropped connection, as the session status route reports it. */
export type ModelRetry = {
  attempt: number;
  attempts: number;
  /** When the next attempt starts; null while it runs. */
  retryAt: number | null;
};

/** A conversation's Blender job queued behind others, as the session status route reports it. */
export type BlenderWait = {
  /** Jobs from other conversations that run or wait before it. */
  ahead: number;
  /** The job at the front, such as "Golem build". */
  label?: string;
};

/** "Waiting for Blender · 1 job ahead (Golem build)". */
export function blenderWaitLabel({ ahead, label }: BlenderWait): string {
  return `Waiting for Blender · ${ahead} ${ahead === 1 ? "job" : "jobs"} ahead${label ? ` (${label})` : ""}`;
}

export function modelRetryLabel(retry: ModelRetry, now: number): string {
  const of = `attempt ${retry.attempt} of ${retry.attempts}`;
  if (retry.retryAt === null) return `Connection dropped, reconnecting (${of})…`;
  return `Connection dropped, retrying in ${Math.max(1, Math.ceil((retry.retryAt - now) / 1000))} s (${of})`;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Eve retains provider messages in failure details, even when its summary is generic. */
export function chatFailure(data: Record<string, unknown> | undefined): ChatFailure {
  const details = object(data?.details);
  let message = typeof data?.message === "string" ? data.message : "The assistant turn failed.";
  let provider = object(details?.error);
  // HTTP rejections arrive as serialized JSON rather than stream events.
  for (const raw of [message, details?.responseBodySnippet]) {
    if (typeof raw !== "string") continue;
    try {
      const parsed = object(JSON.parse(raw));
      provider = object(parsed?.error) ?? parsed ?? provider;
    } catch {
      // Plain provider messages and truncated response snippets are also valid.
    }
  }
  const candidates = [
    provider?.message,
    details?.apiErrorMessage,
    details?.upstreamMessage,
    message,
  ];
  if (
    candidates.some(
      (value) =>
        typeof value === "string" && /model connection is unavailable|\/login\b/i.test(value),
    )
  )
    return { kind: "setup", message: "Connect a model to chat." };
  const limitMessage = candidates.find(
    (value): value is string =>
      typeof value === "string" &&
      /\b(?:hit|reached|exceeded) (?:your |the )?usage limit\b|\busage limit has been reached\b|\bout of usage\b/i.test(
        value,
      ),
  );
  const limitCode = [data?.code, provider?.type, provider?.code, details?.upstreamType].some(
    (value) => value === "usage_limit_reached",
  );
  if (limitMessage || limitCode) {
    message = limitMessage ?? (typeof provider?.message === "string" ? provider.message : message);
    return { kind: "usage-limit", message };
  }
  // Blender jobs fail when Blender is busy, closed or still starting. Only connection
  // failures count; a modelling error that mentions connecting parts does not.
  if (
    /\bblender\b/i.test(message) &&
    /(?:not|n.t) respond|timed? ?out|ECONNREFUSED|(?:could ?n.t|could not|cannot|can.t|failed to|unable to) connect|connection (?:refused|closed|lost|reset)|unreachable|no response/i.test(
      message,
    )
  )
    return { kind: "blender", message };
  // The model's connection dropped and CatKit's retries gave up, or it dropped
  // after the reply had started. The turn can resume where it stopped.
  // Eve rewords raw network errors (ECONNRESET, a body cut off mid-read) into its own
  // "network request failed" summary and tags it.
  if (details?.semanticErrorId === "network-request-failed") return { kind: "connection", message };
  if (
    /Lost the connection to the model|A network request failed before completing|Cannot connect to API|\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE)\b|socket hang up|fetch failed|other side closed|^terminated$|\bHTTP 50[234]\b|\boverloaded\b/i.test(
      message,
    )
  )
    return { kind: "connection", message };
  return { kind: "turn", message };
}
