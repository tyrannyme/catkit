import assert from "node:assert/strict";
import { test } from "node:test";
import { APICallError, generateText, RetryError, streamText, wrapLanguageModel } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import {
  ConnectionDroppedError,
  connectionRetry,
  connectionRetryPolicy,
  connectionRetryStatus,
  isDroppedConnection,
  isUsageLimit,
} from "../agent/lib/connection-retry.ts";
import { chatFailure } from "../src/renderer/chat-failure.ts";

const { classifyModelCallError, extractModelCallErrorDetails } = await import(
  new URL("harness/model-call/errors.js", import.meta.resolve("eve")).href
);

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};
const finish = {
  type: "finish",
  finishReason: { unified: "stop", raw: "completed" },
  usage,
} as const;
const fast = { attempts: 4, firstDelayMs: 1, maxDelayMs: 4 };

/** What the AI SDK throws when the socket resets before an answer. */
function econnreset() {
  return new APICallError({
    message: "Cannot connect to API: read ECONNRESET",
    url: "https://chatgpt.com/backend-api/codex/responses",
    requestBodyValues: {},
    cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    isRetryable: true,
  });
}

const usageLimitBody = JSON.stringify({
  error: { type: "usage_limit_reached", message: "The usage limit has been reached" },
});
function usageLimit() {
  return new APICallError({
    message: "The usage limit has been reached",
    url: "https://chatgpt.com/backend-api/codex/responses",
    requestBodyValues: {},
    statusCode: 429,
    responseBody: usageLimitBody,
    isRetryable: true,
  });
}

/** A response stream that sends `parts`, then loses its connection. */
function partsThenDrop(
  parts: object[],
  error: unknown = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
): ReadableStream<never> {
  const queue = [...parts];
  return new ReadableStream({
    pull(controller) {
      const part = queue.shift();
      if (part) controller.enqueue(part as never);
      else controller.error(error);
    },
  });
}

/** A model whose first `drops` requests fail with `error`, then answers "ok". */
function flaky(drops: number, error: () => unknown = econnreset) {
  let calls = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      if (++calls <= drops) throw error();
      return {
        content: [{ type: "text", text: "ok" }],
        finishReason: { unified: "stop", raw: "completed" },
        usage,
        warnings: [],
      };
    },
    doStream: async () => {
      if (++calls <= drops) throw error();
      return {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "ok" },
          { type: "text-end", id: "t" },
          finish,
        ]),
      };
    },
  });
  return { model, calls: () => calls };
}

test("a request that resets a few times is retried until it answers", async () => {
  const backend = flaky(3);
  const model = wrapLanguageModel({
    model: backend.model,
    middleware: connectionRetry({ policy: fast }),
  });
  const result = await generateText({ model, prompt: "hi", maxRetries: 0 });
  assert.equal(result.text, "ok");
  assert.equal(backend.calls(), 4);
});

test("a stream whose connection drops before its first output is retried whole", async () => {
  let calls = 0;
  const backend = new MockLanguageModelV4({
    doStream: async () => {
      calls++;
      if (calls === 1) throw econnreset();
      if (calls === 2)
        // The response started, then the socket closed while the model was thinking.
        return {
          stream: partsThenDrop(
            [
              { type: "stream-start", warnings: [] },
              { type: "response-metadata", id: "resp_1" },
            ],
            new TypeError("terminated"),
          ),
        };
      return {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          { type: "response-metadata", id: "resp_3" },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "o" },
          { type: "text-delta", id: "t", delta: "k" },
          { type: "text-end", id: "t" },
          finish,
        ]),
      };
    },
  });
  const sessionId = "wrun_retrytest";
  const statuses: unknown[] = [];
  const model = wrapLanguageModel({
    model: backend,
    middleware: connectionRetry({
      policy: { attempts: 4, firstDelayMs: 30, maxDelayMs: 30 },
      sessionId,
    }),
  });
  const result = streamText({ model, prompt: "hi", maxRetries: 0 });
  const poll = setInterval(() => statuses.push(connectionRetryStatus(sessionId)), 5);
  assert.equal(await result.text, "ok");
  clearInterval(poll);
  assert.equal(calls, 3);
  // The chat could see the wait, and nothing is left once the call answered.
  assert.ok(
    statuses.some(
      (status) => (status as { attempt?: number; retryAt?: number | null } | null)?.retryAt != null,
    ),
  );
  assert.equal(connectionRetryStatus(sessionId), null);
});

test("output that has started is never replayed: a later drop reaches the caller", async () => {
  let calls = 0;
  const backend = new MockLanguageModelV4({
    doStream: async () => {
      calls++;
      return {
        stream: partsThenDrop([
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "half" },
        ]),
      };
    },
  });
  const model = wrapLanguageModel({
    model: backend,
    middleware: connectionRetry({ policy: fast }),
  });
  const seen: string[] = [];
  let failure: unknown;
  try {
    for await (const part of streamText({ model, prompt: "hi", maxRetries: 0 }).fullStream) {
      if (part.type === "text-delta") seen.push(part.text);
      if (part.type === "error") failure = part.error;
    }
  } catch (error) {
    failure = error;
  }
  assert.equal(calls, 1);
  assert.deepEqual(seen, ["half"]);
  assert.ok(isDroppedConnection(failure), String(failure));
});

test("a connection that never comes back fails once, with a clear message, after the last attempt", async () => {
  const backend = flaky(Infinity);
  const model = wrapLanguageModel({
    model: backend.model,
    middleware: connectionRetry({ policy: fast }),
  });
  // The AI SDK's own retries stay on, as in Eve: they must not multiply the attempts.
  const error = await generateText({ model, prompt: "hi" }).catch((cause: unknown) => cause);
  assert.ok(error instanceof ConnectionDroppedError, String(error));
  assert.equal(backend.calls(), fast.attempts);
  assert.match(
    error.message,
    /^Lost the connection to the model and couldn't reconnect after 4 attempts\. Last error: Cannot connect to API: read ECONNRESET$/,
  );
});

test("the usage limit is never retried, by CatKit or the AI SDK, and keeps its message", async () => {
  const backend = flaky(Infinity, usageLimit);
  const model = wrapLanguageModel({
    model: backend.model,
    middleware: connectionRetry({ policy: fast }),
  });
  const error = (await generateText({ model, prompt: "hi" }).catch(
    (cause: unknown) => cause,
  )) as Error & { statusCode?: number; responseBody?: string; isRetryable?: boolean };
  assert.equal(backend.calls(), 1);
  assert.ok(!RetryError.isInstance(error));
  assert.equal(error.message, "The usage limit has been reached");
  // Without its 429, Eve doesn't retry it either; the body keeps the provider's type.
  assert.equal(error.statusCode, undefined);
  assert.equal(error.isRetryable, false);
  assert.equal(error.responseBody, usageLimitBody);
});

test("the usage limit is not retried on a stream either", async () => {
  const backend = flaky(Infinity, usageLimit);
  const model = wrapLanguageModel({
    model: backend.model,
    middleware: connectionRetry({ policy: fast }),
  });
  let failure: unknown;
  const result = streamText({
    model,
    prompt: "hi",
    onError: ({ error }) => void (failure = error),
  });
  await assert.rejects(Promise.resolve(result.text));
  assert.equal(backend.calls(), 1);
  assert.ok(isUsageLimit(failure));
});

test("rejected keys and invalid requests are answers, not dropped connections", async () => {
  for (const statusCode of [400, 401, 403, 404, 422]) {
    const backend = flaky(
      Infinity,
      () =>
        new APICallError({
          message: "Bad Request",
          url: "https://api.anthropic.com/v1/messages",
          requestBodyValues: {},
          statusCode,
          isRetryable: false,
        }),
    );
    const model = wrapLanguageModel({
      model: backend.model,
      middleware: connectionRetry({ policy: fast }),
    });
    await assert.rejects(generateText({ model, prompt: "hi" }));
    assert.equal(backend.calls(), 1, `HTTP ${statusCode}`);
  }
  const plain = flaky(Infinity, () => new Error("Anthropic rejected the saved API key."));
  const model = wrapLanguageModel({
    model: plain.model,
    middleware: connectionRetry({ policy: fast }),
  });
  await assert.rejects(generateText({ model, prompt: "hi" }));
  assert.equal(plain.calls(), 1);
});

test("a cancelled call stops waiting and is not retried", async () => {
  const backend = flaky(Infinity);
  const model = wrapLanguageModel({
    model: backend.model,
    middleware: connectionRetry({
      policy: { attempts: 8, firstDelayMs: 60_000, maxDelayMs: 60_000 },
    }),
  });
  const controller = new AbortController();
  const call = generateText({ model, prompt: "hi", abortSignal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  const started = Date.now();
  await assert.rejects(call);
  assert.ok(Date.now() - started < 5_000);
  assert.equal(backend.calls(), 1);
});

test("recognizes dropped connections and overloaded servers", () => {
  for (const error of [
    econnreset(),
    Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), { code: "ECONNREFUSED" }),
    Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }),
    Object.assign(new Error("write EPIPE"), { code: "EPIPE" }),
    new Error("socket hang up"),
    new TypeError("fetch failed", { cause: new Error("other side closed") }),
    new TypeError("terminated"),
    ...[502, 503, 504, 529].map(
      (statusCode) =>
        new APICallError({ message: "Upstream", url: "", requestBodyValues: {}, statusCode }),
    ),
    new Error('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'),
    new RetryError({
      message: "Failed after 3 attempts. Last error: Cannot connect to API: read ECONNRESET",
      reason: "maxRetriesExceeded",
      errors: [econnreset(), econnreset(), econnreset()],
    }),
  ])
    assert.ok(isDroppedConnection(error), String(error));
  for (const error of [
    usageLimit(),
    new Error("You've hit your usage limit. Try again at 9:00 AM."),
    new APICallError({
      message: "You exceeded your current quota",
      url: "",
      requestBodyValues: {},
      statusCode: 429,
      responseBody: '{"error":{"code":"insufficient_quota"}}',
    }),
    new APICallError({ message: "Internal", url: "", requestBodyValues: {}, statusCode: 500 }),
    new APICallError({ message: "Too many", url: "", requestBodyValues: {}, statusCode: 429 }),
    new Error("Blender closed the connection without answering."),
  ])
    assert.ok(!isDroppedConnection(error), String(error));
});

test("backoff doubles from 2 s to a 60 s cap over 8 attempts, about 3 minutes in all", () => {
  const { attempts, firstDelayMs, maxDelayMs } = connectionRetryPolicy;
  const waits = Array.from({ length: attempts - 1 }, (_, index) =>
    Math.min(maxDelayMs, firstDelayMs * 2 ** index),
  );
  assert.deepEqual(waits, [2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  assert.equal(
    waits.reduce((sum, wait) => sum + wait, 0),
    182_000,
  );
});

test("Eve parks both failures for the chat instead of retrying them again", async () => {
  for (const [error, kind] of [
    [new ConnectionDroppedError(8, econnreset()), "connection"],
    [
      await generateText({
        model: wrapLanguageModel({
          model: flaky(Infinity, usageLimit).model,
          middleware: connectionRetry({ policy: fast }),
        }),
        prompt: "hi",
      }).catch((cause: unknown) => cause),
      "usage-limit",
    ],
  ] as const) {
    // "retry" would repeat the call; "recoverable" fails the turn and keeps the session.
    assert.equal(classifyModelCallError(error), "recoverable");
    const failure = chatFailure({
      message: (error as Error).message,
      details: extractModelCallErrorDetails(error),
    });
    assert.equal(failure.kind, kind);
  }
});
