import assert from "node:assert/strict";
import { test } from "node:test";
import { chatFailure, modelRetryLabel } from "../src/renderer/chat-failure.ts";

const message = "You've hit your usage limit. Try again at Oct 1st, 2026 9:00 AM.";

test("recognizes Codex usage limits and preserves the provider's reset time", () => {
  assert.deepEqual(chatFailure({ code: "MODEL_CALL_FAILED", message }), {
    kind: "usage-limit",
    message,
  });
});

test("uses Eve's provider details when the turn summary hides the usage limit", () => {
  for (const details of [
    { apiErrorMessage: message },
    { upstreamMessage: message },
    { responseBodySnippet: JSON.stringify({ error: { type: "usage_limit_reached", message } }) },
  ]) {
    assert.deepEqual(chatFailure({ message: "Model call failed", details }), {
      kind: "usage-limit",
      message,
    });
  }
});

test("recognizes a serialized HTTP usage-limit rejection", () => {
  assert.deepEqual(
    chatFailure({ message: JSON.stringify({ error: { type: "usage_limit_reached", message } }) }),
    { kind: "usage-limit", message },
  );
  assert.equal(
    chatFailure({ code: "usage_limit_reached", message: "Quota exhausted." }).kind,
    "usage-limit",
  );
});

test("ordinary rate limiting and unrelated failures are not usage exhaustion", () => {
  for (const message of [
    "Rate limit reached",
    "Too many requests",
    "Failed to fetch",
    "The model did not return a response.",
  ]) {
    assert.deepEqual(chatFailure({ message, details: { statusCode: 429 } }), {
      kind: "turn",
      message,
    });
  }
});

test("missing or malformed failure details still produce readable errors", () => {
  assert.deepEqual(chatFailure(undefined), { kind: "turn", message: "The assistant turn failed." });
  assert.deepEqual(
    chatFailure({ message: "Model call failed", details: { responseBodySnippet: '{"error":' } }),
    { kind: "turn", message: "Model call failed" },
  );
});

test("a Blender that stops answering is named, so the chat can point at the connection", () => {
  for (const message of [
    "Blender did not respond on 127.0.0.1:9876 after 120 s",
    "Could not connect to Blender: ECONNREFUSED",
    "Blender job timed out",
  ])
    assert.equal(chatFailure({ message }).kind, "blender", message);
  assert.equal(chatFailure({ message: "Blender export failed: no mesh" }).kind, "turn");
  assert.equal(
    chatFailure({ message: "Blender check failed: the arm parts don't connect to the torso" }).kind,
    "turn",
  );
  assert.equal(chatFailure({ message: "Blender connection refused" }).kind, "blender");
});

test("the usage limit as Codex words it in its error body", () => {
  assert.equal(chatFailure({ message: "The usage limit has been reached" }).kind, "usage-limit");
});

test("a dropped model connection is told apart, so the chat can resume the turn", () => {
  for (const message of [
    "Lost the connection to the model and couldn't reconnect after 8 attempts. Last error: Cannot connect to API: read ECONNRESET",
    "Failed after 3 attempts. Last error: AI_APICallError: Cannot connect to API: read ECONNRESET",
    "terminated",
    "socket hang up",
    "Model provider API request failed (HTTP 503).",
    "Overloaded",
    // Eve's own wording for undici socket errors and bodies cut off mid-read.
    "A network request failed before completing (UND_ERR_SOCKET).",
    "A network request failed before completing (terminated).",
  ])
    assert.equal(chatFailure({ message }).kind, "connection", message);
  assert.equal(
    chatFailure({
      message: "The assistant turn failed.",
      details: { semanticErrorId: "network-request-failed" },
    }).kind,
    "connection",
  );
  // A usage limit never resumes, whatever else its message says.
  assert.equal(
    chatFailure({
      message: "Failed after 3 attempts. Last error: You've hit your usage limit.",
    }).kind,
    "usage-limit",
  );
  // Blender's own connection stays Blender's.
  assert.equal(
    chatFailure({ message: "Could not connect to Blender: ECONNREFUSED" }).kind,
    "blender",
  );
  assert.equal(chatFailure({ message: "The model did not return a response." }).kind, "turn");
});

test("the retry line counts down to the next attempt", () => {
  const now = 1_000_000;
  assert.equal(
    modelRetryLabel({ attempt: 3, attempts: 8, retryAt: now + 19_200 }, now),
    "Connection dropped, retrying in 20 s (attempt 3 of 8)",
  );
  assert.equal(
    modelRetryLabel({ attempt: 3, attempts: 8, retryAt: null }, now),
    "Connection dropped, reconnecting (attempt 3 of 8)…",
  );
});

test("a missing model connection offers setup without a shell command", () => {
  const failure = chatFailure({
    message: "The model connection is unavailable. Run /login to reconnect.",
  });
  assert.equal(failure.kind, "setup");
  assert.doesNotMatch(failure.message, /\/login/);
});
