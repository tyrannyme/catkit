import assert from "node:assert/strict";
import { test } from "node:test";
import { eveAnswers } from "../src/renderer/eve-status.ts";

test("the Eve status poll releases every response body it doesn't read", async () => {
  const bodies: ReadableStream[] = [];
  const request = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), "http://127.0.0.1:1/eve/v1/info");
    assert.deepEqual(init?.headers, { Authorization: "Bearer secret" });
    const body = new ReadableStream({
      pull: (controller) => controller.enqueue(new Uint8Array(1024)),
    });
    bodies.push(body);
    return new Response(body, { status: bodies.length === 3 ? 503 : 200 });
  }) as typeof fetch;

  const answers = [];
  for (let poll = 0; poll < 3; poll++)
    answers.push(await eveAnswers("http://127.0.0.1:1", "secret", request));
  assert.deepEqual(answers, [true, true, false]);
  for (const body of bodies) {
    // A cancelled stream is done; an unread one would still be waiting for its reader.
    const reader = body.getReader();
    assert.deepEqual(await reader.read(), { done: true, value: undefined });
  }
});
