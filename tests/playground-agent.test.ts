import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlaygroundBroker, startPlaygroundAgent } from "../src/main/playground-agent.ts";
import type {
  PlaygroundInput,
  PlaygroundCapture,
  PlaygroundRequest,
} from "../src/shared/playground-agent.ts";

const input: PlaygroundInput = {
  packId: "11111111-1111-4111-8111-111111111111",
  sceneId: "22222222-2222-4222-8222-222222222222",
  command: { type: "inspect" },
};
const result: PlaygroundCapture = {
  base64: "renderer-pixels",
  packId: input.packId,
  sceneId: input.sceneId,
  scene: {
    id: input.sceneId,
    name: "Test",
    objects: [],
    background: "cream",
    ground: "plain",
    lighting: "studio",
    camera: [4, 3, 5],
  },
  models: [],
  captures: [],
  camera: { position: [4, 3, 5], target: [0, 0, 0], projection: "perspective", fov: 36 },
  objects: [],
  bounds: null,
  width: 800,
  height: 600,
  selectedObjectId: null,
};

test("playground broker rejects unrelated renderer replies", async () => {
  const broker = createPlaygroundBroker();
  let sent: PlaygroundRequest | undefined;
  const cancelled: string[] = [];
  const target = {
    id: 10,
    cancel: (requestId: string) => {
      cancelled.push(requestId);
    },
    send: (request: PlaygroundRequest) => {
      sent = request;
    },
  };
  const first = broker.request(target, input);
  assert.ok(sent);
  assert.equal(broker.reply(11, sent.requestId, { ok: true, result }), false);
  assert.equal(broker.reply(10, "stale", { ok: true, result }), false);
  assert.equal(broker.reply(10, sent.requestId, { ok: true, result }), true);
  assert.deepEqual(await first, { ok: true, result });
  assert.deepEqual(cancelled, []);
  assert.equal(broker.reply(10, sent.requestId, { ok: true, result }), false);
  const next = broker.request(target, input);
  broker.disconnect(10);
  assert.deepEqual(cancelled, [sent.requestId]);
  assert.match(((await next) as { ok: false; error: string }).error, /closed or reloaded/);
  broker.close();
});

test("conversations sharing the viewport take turns in order", async () => {
  const broker = createPlaygroundBroker(1000, 1000);
  const sent: PlaygroundRequest[] = [];
  const target = { id: 10, send: (request: PlaygroundRequest) => void sent.push(request) };
  const golems = broker.request(target, {
    ...input,
    threadId: "33333333-3333-4333-8333-333333333333",
  });
  const props = broker.request(target, {
    ...input,
    threadId: "44444444-4444-4444-8444-444444444444",
  });
  const cancel = new AbortController();
  const cancelled = broker.request(target, input, cancel.signal);
  const chess = broker.request(target, input);
  // Only the first reaches the renderer; the others wait instead of failing busy.
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.threadId, "33333333-3333-4333-8333-333333333333");
  cancel.abort();
  assert.match(((await cancelled) as { error: string }).error, /cancelled/);
  assert.equal(broker.reply(10, sent[0]!.requestId, { ok: true, result }), true);
  assert.deepEqual(await golems, { ok: true, result });
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.threadId, "44444444-4444-4444-8444-444444444444");
  assert.equal(broker.reply(10, sent[1]!.requestId, { ok: true, result }), true);
  assert.deepEqual(await props, { ok: true, result });
  // The cancelled request never reached the renderer; the next one did.
  assert.equal(sent.length, 3);
  assert.equal(sent[2]!.threadId, undefined);
  broker.close();
  assert.match(((await chess) as { error: string }).error, /shutting down/);
});

test("a request that waits too long for the viewport fails without reaching it", async () => {
  const broker = createPlaygroundBroker(1000, 5);
  const sent: PlaygroundRequest[] = [];
  const target = { id: 10, send: (request: PlaygroundRequest) => void sent.push(request) };
  const first = broker.request(target, input);
  const late = await broker.request(target, input);
  assert.match((late as { error: string }).error, /stayed busy/);
  assert.equal(sent.length, 1);
  broker.reply(10, sent[0]!.requestId, { ok: true, result });
  assert.equal((await first).ok, true);
  broker.close();
});

test("playground timeout releases the renderer and rejects late replies", async () => {
  const broker = createPlaygroundBroker(5);
  let sent: PlaygroundRequest | undefined;
  let cancelled: string | undefined;
  const reply = await broker.request(
    {
      id: 10,
      cancel: (requestId) => {
        cancelled = requestId;
      },
      send: (request) => {
        sent = request;
      },
    },
    input,
  );
  assert.equal(reply.ok, false);
  assert.ok(sent);
  assert.equal(cancelled, sent.requestId);
  assert.equal(broker.reply(10, sent.requestId, { ok: true, result }), false);
  broker.close();
});

test("aborting a playground request cancels the matching renderer work exactly once", async () => {
  const broker = createPlaygroundBroker();
  const abort = new AbortController();
  let sent: PlaygroundRequest | undefined;
  const cancelled: string[] = [];
  const target = {
    id: 10,
    send: (request: PlaygroundRequest) => {
      sent = request;
    },
    cancel: (requestId: string) => {
      cancelled.push(requestId);
    },
  };
  const response = broker.request(target, input, abort.signal);
  abort.abort();
  assert.equal((await response).ok, false);
  assert.ok(sent);
  assert.deepEqual(cancelled, [sent.requestId]);
  assert.equal(broker.reply(10, sent.requestId, { ok: true, result }), false);
  broker.disconnect(10);
  assert.equal(cancelled.length, 1);
  const previousRequest = sent;
  assert.equal((await broker.request(target, input, abort.signal)).ok, false);
  assert.equal(sent, previousRequest);
  broker.close();
});

test(
  "closing an HTTP client cancels renderer work without waiting for its timeout",
  { timeout: 3000 },
  async () => {
    const sent = Promise.withResolvers<PlaygroundRequest>();
    const cancelled = Promise.withResolvers<string>();
    const bridge = await startPlaygroundAgent({
      token: "test-secret",
      port: 0,
      target: () => ({ id: 10, send: sent.resolve, cancel: cancelled.resolve }),
    });
    try {
      const abort = new AbortController();
      const response = fetch(`${bridge.origin}/playground`, {
        method: "POST",
        headers: { Authorization: "Bearer test-secret" },
        body: JSON.stringify(input),
        signal: abort.signal,
      });
      const dispatched = await sent.promise;
      abort.abort();
      await assert.rejects(response, /abort/i);
      assert.equal(await cancelled.promise, dispatched.requestId);
      assert.equal(bridge.reply(10, dispatched.requestId, { ok: true, result }), false);
    } finally {
      bridge.close();
    }
  },
);

test("playground HTTP bridge requires auth, validates commands, and returns renderer pixels", async () => {
  let dispatched = 0;
  const bridge = await startPlaygroundAgent({
    token: "test-secret",
    port: 0,
    target: () => ({
      id: 10,
      send: (request) => {
        dispatched++;
        queueMicrotask(() =>
          bridge.reply(10, request.requestId, {
            ok: true,
            result: { ...result, base64: "pixels" },
          }),
        );
      },
    }),
  });
  try {
    const request = (body: unknown, authorized = true) =>
      fetch(`${bridge.origin}/playground`, {
        method: "POST",
        headers: authorized ? { Authorization: "Bearer test-secret" } : {},
        body: JSON.stringify(body),
      });
    assert.equal((await request(input, false)).status, 401);
    assert.equal(
      (await request({ ...input, command: { type: "capture", width: 9000, height: 800 } })).status,
      400,
    );
    assert.equal(
      (await request({ ...input, command: { type: "ground", objectIds: [] } })).status,
      400,
    );
    assert.equal(dispatched, 0);
    const response = await request(input);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, result: { ...result, base64: "pixels" } });
    assert.equal(dispatched, 1);
    const grounded = await request({ ...input, command: { type: "ground" } });
    assert.equal(grounded.status, 200);
    assert.equal(dispatched, 2);
    const clips = {
      packId: input.packId,
      modelId: "33333333-3333-4333-8333-333333333333",
      command: { type: "play-clips", revisionId: "44444444-4444-4444-8444-444444444444" },
    };
    assert.equal((await request({ ...clips, sceneId: input.sceneId })).status, 400);
    assert.equal((await request({ ...input, command: clips.command })).status, 400);
    assert.equal(dispatched, 2);
    assert.equal((await request(clips)).status, 200);
    assert.equal(dispatched, 3);
  } finally {
    bridge.close();
  }
});

test("an authorized pack change reaches CatKit and a malformed one does not", async () => {
  const changed: string[] = [];
  const bridge = await startPlaygroundAgent({
    token: "test-secret",
    port: 0,
    target: () => undefined,
    onPackChanged: (packId) => changed.push(packId),
  });
  try {
    const post = (body: unknown, token = "test-secret") =>
      fetch(`${bridge.origin}/pack-changed`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    assert.equal((await post({ packId: input.packId })).status, 204);
    assert.equal((await post({ packId: input.packId }, "wrong-secret")).status, 401);
    assert.equal((await post({ packId: "../other" })).status, 400);
    assert.deepEqual(changed, [input.packId]);
  } finally {
    bridge.close();
  }
});
