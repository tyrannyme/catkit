import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";

type Model = Exclude<LanguageModel, string>;
type StreamResult = Awaited<
  ReturnType<Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]["doStream"]>
>;
type Part = StreamResult["stream"] extends ReadableStream<infer T> ? T : never;

/**
 * How long a model call rides out a dropped connection. The AI SDK's default (3
 * attempts over about 6 s) gave up on brief Codex outages in long runs. Eight
 * attempts, waiting 2 s and doubling to a 60 s cap (2, 4, 8, 16, 32, 60, 60 s),
 * give the connection about 3 minutes to come back. Each wait varies by ±20% so
 * conversations that dropped together don't reconnect together.
 */
export const connectionRetryPolicy = { attempts: 8, firstDelayMs: 2_000, maxDelayMs: 60_000 };

export type ConnectionRetryStatus = {
  attempt: number;
  attempts: number;
  /** When the next attempt starts; null while it runs. */
  retryAt: number | null;
  error: string;
};

// Shared across the bundles Eve may load this module into, so the session status
// route sees the retries a model call in a workflow step reports.
const registry = globalThis as { __catkitConnectionRetries?: Map<string, ConnectionRetryStatus> };
const retries = (registry.__catkitConnectionRetries ??= new Map());

/** A session's model call waiting out a dropped connection, for the chat to show. */
export const connectionRetryStatus = (sessionId: string) => retries.get(sessionId) ?? null;

/** The connection kept dropping for every attempt. Nothing retries it again. */
export class ConnectionDroppedError extends Error {
  override name = "ConnectionDroppedError";
  readonly isRetryable = false;
  // Not `cause`: Eve retries any error whose cause chain is marked retryable.
  readonly lastError: unknown;
  constructor(attempts: number, lastError: unknown) {
    super(
      `Lost the connection to the model and couldn't reconnect after ${attempts} attempts. Last error: ${messageOf(lastError)}`,
    );
    this.lastError = lastError;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Fields = {
  message?: unknown;
  code?: unknown;
  statusCode?: unknown;
  responseBody?: unknown;
  data?: unknown;
  cause?: unknown;
  errors?: unknown;
};

/** The error and everything it wraps: causes, and each attempt of an AI SDK RetryError. */
function* chain(error: unknown, seen = new Set<unknown>()): Generator<Fields> {
  if (!error || typeof error !== "object" || seen.has(error)) return;
  seen.add(error);
  const fields = error as Fields;
  yield fields;
  yield* chain(fields.cause, seen);
  if (Array.isArray(fields.errors)) for (const item of fields.errors) yield* chain(item, seen);
}

function text(fields: Fields): string {
  let data = "";
  try {
    data = fields.data === undefined ? "" : JSON.stringify(fields.data);
  } catch {
    // Unserializable provider data says nothing more than the message.
  }
  return [fields.message, fields.code, fields.responseBody, data]
    .filter((value) => typeof value === "string")
    .join(" ");
}

/**
 * Codex's usage limit, or a provider's spent quota. The user pauses all work on it, so it
 * is never retried and must reach the chat as it is.
 */
export function isUsageLimit(error: unknown): boolean {
  return [...chain(error)].some((fields) =>
    /usage_limit_reached|insufficient_quota|usage limit|out of usage|quota (?:exceeded|exhausted)|exceeded your (?:current )?quota/i.test(
      text(fields),
    ),
  );
}

const droppedCodes = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CLOSED",
]);

/**
 * The request never got an answer: the socket dropped or timed out, or a proxy or
 * overloaded server turned it away (502, 503, 504, 529). Usage limits, rejected keys
 * and invalid requests are answers, so they are not retried.
 */
export function isDroppedConnection(error: unknown): boolean {
  if (isUsageLimit(error)) return false;
  return [...chain(error)].some(
    (fields) =>
      (typeof fields.code === "string" && droppedCodes.has(fields.code)) ||
      [502, 503, 504, 529].includes(fields.statusCode as number) ||
      // undici reports a response body cut off mid-read as "terminated".
      fields.message === "terminated" ||
      /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE)\b|socket hang up|Cannot connect to API|fetch failed|other side closed|overloaded/i.test(
        text(fields),
      ),
  );
}

/** Wait `ms`, or reject when the call is cancelled. */
function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const done = () => {
      signal?.removeEventListener("abort", stop);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export type ConnectionRetryOptions = {
  /** The Eve session whose chat shows the retries. */
  sessionId?: string;
  policy?: typeof connectionRetryPolicy;
  random?: () => number;
};

function retrying(options: ConnectionRetryOptions) {
  const { attempts, firstDelayMs, maxDelayMs } = options.policy ?? connectionRetryPolicy;
  const random = options.random ?? Math.random;
  const report = (status: ConnectionRetryStatus | null) => {
    if (!options.sessionId) return;
    if (status) retries.set(options.sessionId, status);
    else retries.delete(options.sessionId);
  };
  return async <T>(call: () => PromiseLike<T>, signal: AbortSignal | undefined): Promise<T> => {
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          return await call();
        } catch (error) {
          if (signal?.aborted || !isDroppedConnection(error)) throw error;
          if (attempt === attempts) throw new ConnectionDroppedError(attempts, error);
          const nominal = Math.min(maxDelayMs, firstDelayMs * 2 ** (attempt - 1));
          const delay = Math.round(nominal * (0.8 + 0.4 * random()));
          console.warn(
            `[catkit] Model connection dropped (${messageOf(error)}); retrying in ${Math.round(delay / 1000)} s (attempt ${attempt + 1} of ${attempts}).`,
          );
          report({
            attempt: attempt + 1,
            attempts,
            retryAt: Date.now() + delay,
            error: messageOf(error),
          });
          await wait(delay, signal);
          report({ attempt: attempt + 1, attempts, retryAt: null, error: messageOf(error) });
        }
      }
    } finally {
      report(null);
    }
  };
}

/**
 * Parts a stream sends before any output; a drop among them loses nothing. Reasoning
 * counts as output, so a drop mid-thought goes to Eve's retry and the turn resume.
 */
const preamble = new Set<Part["type"]>(["stream-start", "response-metadata", "raw"]);

/**
 * Retries a model call whose connection drops, with backoff, before the caller sees
 * any of its output: the request itself, and a stream that dies before its first
 * output part (a reasoning model can think for minutes first). A stream that drops
 * after output has started fails as usual, and the chat resumes the turn instead.
 * Usage limits are passed on unretried, without the 429 status that would make the
 * AI SDK and Eve retry them.
 */
export function connectionRetry(options: ConnectionRetryOptions = {}): LanguageModelMiddleware {
  const retry = retrying(options);
  return {
    wrapGenerate: ({ doGenerate, params }) =>
      retry(doGenerate, params.abortSignal).catch(failFastOnUsageLimit),
    wrapStream: ({ doStream, params }) =>
      retry(async () => {
        const result = await doStream();
        const reader = result.stream.getReader();
        const head: Part[] = [];
        try {
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            if (next.value.type === "error" && isDroppedConnection(next.value.error))
              throw next.value.error;
            head.push(next.value);
            if (!preamble.has(next.value.type)) break;
          }
        } catch (error) {
          void reader.cancel().catch(() => {});
          throw error;
        }
        return { ...result, stream: replay(head, reader) };
      }, params.abortSignal).catch(failFastOnUsageLimit),
  };
}

/** The parts already read, then the rest of the stream. */
function replay(head: Part[], reader: ReadableStreamDefaultReader<Part>): ReadableStream<Part> {
  return new ReadableStream<Part>({
    async pull(controller) {
      const part = head.shift();
      if (part) return controller.enqueue(part);
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

/** The AI SDK retries any APICallError with a 429, and Eve any error with that status. */
function failFastOnUsageLimit(error: unknown): never {
  if (!isUsageLimit(error) || !error || typeof error !== "object") throw error;
  const { message, responseBody, data, url } = error as Fields & { url?: unknown };
  throw Object.assign(new Error(messageOf(error)), {
    name: "UsageLimitError",
    isRetryable: false,
    ...(typeof message === "string" && { message }),
    // Eve reads the provider's message and error type from the body for the chat.
    ...(responseBody !== undefined && { responseBody }),
    ...(data !== undefined && { data }),
    ...(url !== undefined && { url }),
  });
}

/** `model` with dropped connections retried; `sessionId` shows the retries in that chat. */
export function withConnectionRetry(model: LanguageModel, sessionId?: string): Model {
  return wrapLanguageModel({
    model: model as Model,
    middleware: connectionRetry(sessionId ? { sessionId } : {}),
  });
}
