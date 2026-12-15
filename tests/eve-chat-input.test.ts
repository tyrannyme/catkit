import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inputToolMessages,
  pendingAfterEvent,
  type PendingInput,
} from "../src/renderer/eve-chat-input.ts";
import {
  trackCall,
  updateToolMessages,
  type ChatMessage,
  type OpenCall,
  type StreamEvent,
} from "../src/renderer/eve-chat-state.ts";

const call: StreamEvent = {
  type: "call.requested",
  data: {
    callId: "image-call",
    owner: { runId: "run_0" },
    capability: { kind: "tool", name: "generate_reference_image" },
    input: { prompt: "A bakery stall" },
  },
};
const opened: StreamEvent = {
  type: "interaction.opened",
  data: {
    interactionId: "image-approval",
    subject: { callId: "image-call" },
    request: {
      kind: "approval",
      prompt: "Approve image generation",
      options: [
        { id: "approve", label: "Approve", style: "primary" },
        { id: "deny", label: "Deny", style: "danger" },
      ],
    },
  },
};

test("a paid approval survives its paused turn, including replay, and names its call", () => {
  const calls = new Map<string, OpenCall>();
  let pending: PendingInput[] = [];
  let messages: ChatMessage[] = [];
  trackCall(calls, call);
  for (const event of [
    opened,
    {
      type: "turn.paused",
      data: { turnId: "turn_0", awaiting: [{ interactionId: "image-approval" }] },
    },
  ]) {
    messages = inputToolMessages(messages, pending, event, calls);
    pending = pendingAfterEvent(pending, event, calls);
  }
  assert.deepEqual(pending, [
    {
      requestId: "image-approval",
      kind: "tool-approval",
      prompt: "Approve image generation",
      action: {
        callId: "image-call",
        toolName: "generate_reference_image",
        input: { prompt: "A bakery stall" },
      },
      options: [
        { id: "approve", label: "Approve" },
        { id: "deny", label: "Deny" },
      ],
    },
  ]);
  assert.equal(messages[0]?.parts[0]?.type, "tool");
  assert.equal((messages[0]!.parts[0] as { state: string }).state, "waiting");
  pending = pendingAfterEvent(pending, opened, calls);
  assert.equal(pending.length, 1, "replay must not duplicate an approval");

  const settled: StreamEvent = {
    type: "interaction.settled",
    data: { interactionId: "image-approval", outcome: "accepted" },
  };
  messages = inputToolMessages(messages, pending, settled, calls);
  pending = pendingAfterEvent(pending, settled, calls);
  assert.equal(pending.length, 0);
  assert.equal((messages[0]!.parts[0] as { state: string }).state, "working");
  const result: StreamEvent = {
    type: "call.settled",
    data: { callId: "image-call", outcome: "completed", output: {} },
  };
  messages = updateToolMessages(messages, result, trackCall(calls, result));
  assert.equal((messages[0]!.parts[0] as { state: string }).state, "done");
});

test("a declined approval fails its call", () => {
  const calls = new Map<string, OpenCall>();
  trackCall(calls, call);
  let messages = inputToolMessages([], [], opened, calls);
  const pending = pendingAfterEvent([], opened, calls);
  messages = inputToolMessages(
    messages,
    pending,
    { type: "interaction.settled", data: { interactionId: "image-approval", outcome: "declined" } },
    calls,
  );
  const part = messages[0]!.parts[0] as { state: string; error?: string };
  assert.equal(part.state, "failed");
  assert.equal(part.error, "Not run: approval was declined.");
});

test("settling one request preserves others, while a stopped turn or ended session clears them", () => {
  const request = pendingAfterEvent([], opened)[0]!;
  const other = { ...request, requestId: "other-approval" };
  const event: StreamEvent = {
    type: "interaction.settled",
    data: { interactionId: request.requestId, outcome: "declined" },
  };
  assert.deepEqual(pendingAfterEvent([request, other], event), [other]);
  for (const event of [
    { type: "turn.settled", data: { turnId: "turn_0", outcome: "cancelled" } },
    { type: "turn.settled", data: { turnId: "turn_0", outcome: "failed" } },
    { type: "session.ended", data: { outcome: "failed" } },
    { type: "session.ended", data: { outcome: "completed" } },
  ])
    assert.deepEqual(pendingAfterEvent([request], event), []);
  assert.deepEqual(
    pendingAfterEvent([request], { type: "turn.settled", data: { outcome: "completed" } }),
    [request],
  );
});
