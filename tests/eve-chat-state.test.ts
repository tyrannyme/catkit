import assert from "node:assert/strict";
import { test } from "node:test";
import {
  completeAssistantText,
  createStreamPosition,
  liveToolName,
  seenEvent,
  settleWorkingTools,
  trackCall,
  updateAssistantText,
  updateToolMessages,
  type ChatMessage,
  type ChatPart,
  type OpenCall,
  type StreamEvent,
} from "../src/renderer/eve-chat-state.ts";

function toolParts(messages: ChatMessage[]) {
  return messages.flatMap((message) => message.parts).filter((part) => part.type === "tool");
}

const requested = (
  callId: string,
  name = "blender_create_model",
  input: Record<string, unknown> = {},
): StreamEvent => ({
  type: "call.requested",
  scope: { turnId: "turn_0", runId: "run_0" },
  data: { callId, owner: { runId: "run_0" }, capability: { kind: "tool", name }, input },
});
const settled = (
  callId: string,
  outcome = "completed",
  output: unknown = {},
  extra: Record<string, unknown> = {},
): StreamEvent => ({
  type: "call.settled",
  data: { callId, outcome, output, ...extra },
});
const inputDelta = (callId: string, delta: string, name?: string): StreamEvent => ({
  type: "call.input",
  data: { callId, ...(name && { name, kind: "tool" }), delta },
});

/** Apply call events as the chat does: a result reads what its request said. */
function project(events: StreamEvent[], messages: ChatMessage[] = []) {
  const calls = new Map<string, OpenCall>();
  return events.reduce(
    (current, event) => updateToolMessages(current, event, trackCall(calls, event)),
    messages,
  );
}

test("streamed inputs, validated requests and results update one row per call", () => {
  const calls = new Map<string, OpenCall>();
  const apply = (current: ChatMessage[], event: StreamEvent) =>
    updateToolMessages(current, event, trackCall(calls, event));
  let messages = updateAssistantText([], "narration", "Building the chair.", false);
  messages = apply(messages, inputDelta("a", "{", "blender_create_model"));
  assert.equal(toolParts(messages)[0].state, "preparing");
  messages = apply(messages, requested("a"));
  messages = apply(messages, requested("b"));
  assert.equal(toolParts(messages).length, 2);
  assert.deepEqual(
    toolParts(messages).map((part) => part.state),
    ["working", "working"],
  );
  messages = apply(messages, inputDelta("a", "}"));
  assert.equal(toolParts(messages)[0].state, "working");
  messages = apply(messages, settled("b"));
  messages = apply(messages, settled("a", "failed", "Blender crashed"));
  assert.deepEqual(
    toolParts(messages).map((part) => [part.callId, part.name, part.state]),
    [
      ["a", "blender_create_model", "failed"],
      ["b", "blender_create_model", "done"],
    ],
  );
  assert.deepEqual(messages[0].parts, [{ type: "text", text: "Building the chair." }]);
  // Settled calls are forgotten, so only open calls are held.
  assert.equal(calls.size, 0);
  messages = apply(messages, requested("a"));
  assert.equal(toolParts(messages)[0].state, "failed");
});

test("partial outputs remain working; rejected calls and error results fail", () => {
  let messages = project([
    requested("a"),
    { type: "call.progress", data: { callId: "a", output: { step: 1 } } },
  ]);
  assert.equal(toolParts(messages)[0].state, "working");
  messages = project([settled("a", "rejected"), requested("b"), settled("b", "failed")], messages);
  assert.deepEqual(
    toolParts(messages).map((part) => part.state),
    ["failed", "failed"],
  );
});

test("successful tool feedback and nested validation findings do not become failures", () => {
  let messages = project([inputDelta("review", '{"modelId":', "blender_inspect_model")]);
  assert.equal(toolParts(messages)[0].state, "preparing");
  const calls = new Map<string, OpenCall>();
  const request = requested("review", "blender_inspect_model", {
    modelId: "stall",
    userPrompt: "Review the stall",
  });
  messages = updateToolMessages(messages, request, trackCall(calls, request));
  assert.equal(toolParts(messages)[0].modelId, "stall");
  const result = settled("review", "completed", {
    code: "GLB_REVIEW",
    message: "Review completed with validation errors to repair.",
    validation: {
      status: "failed",
      errors: 2,
      error: "Validator could not inspect one extension.",
      guidance: "Repair before marking ready.",
    },
  });
  messages = updateToolMessages(messages, result, trackCall(calls, result));
  assert.equal(toolParts(messages)[0].state, "done");
});

test("explicit Eve failures and legacy tool failure envelopes remain failed", () => {
  const failures: Array<[string, unknown]> = [
    ["failed", "Blender crashed"],
    ["rejected", { reason: "Approval denied" }],
    ["interrupted", undefined],
    ["completed", { error: "Blender crashed" }],
    ["completed", { error: { code: "BLENDER_CRASH", message: "Blender crashed" } }],
    ["completed", { ok: false, error: "Scene unavailable" }],
    ["completed", { success: false, message: "Export failed" }],
    ["completed", { status: "failed", error: "Export failed" }],
  ];
  for (const [index, [outcome, output]] of failures.entries()) {
    const messages = project([
      requested(`failure-${index}`),
      settled(`failure-${index}`, outcome, output),
    ]);
    assert.equal(toolParts(messages)[0].state, "failed", JSON.stringify([outcome, output]));
  }
});

test("skill loads show as loading the skill they name, through completion", () => {
  const messages = project([
    {
      type: "call.requested",
      data: {
        callId: "skill",
        owner: { runId: "run_0" },
        capability: { kind: "skill", name: "modeling" },
      },
    },
    settled("skill", "completed", "Skill instructions"),
  ]);
  assert.deepEqual(toolParts(messages), [
    { type: "tool", callId: "skill", name: "load_skill", state: "done", subject: "modeling" },
  ]);
});

test("a lookup of a deferred tool names what it searched for", () => {
  const messages = project([
    requested("search", "eve__search", { query: "chat date" }),
    settled("search", "completed", { results: [{ tool: "chat_date" }], remaining: 0 }),
  ]);
  assert.deepEqual(toolParts(messages), [
    { type: "tool", callId: "search", name: "eve__search", state: "done", subject: "chat date" },
  ]);
});

test("tool activity keeps concise subject and saved artifact metadata without image bytes or code", () => {
  const messages = project([
    requested("image", "generate_reference_image", {
      name: "Bakery stall concept",
      prompt: "A very long private prompt",
      capturePaths: ["captures/source.png"],
    }),
    settled("image", "completed", {
      referenceId: "reference-id",
      path: "references/bakery.png",
      name: "Bakery stall concept",
      base64: "image bytes must not enter chat state",
    }),
  ]);
  assert.deepEqual(toolParts(messages), [
    {
      type: "tool",
      callId: "image",
      name: "generate_reference_image",
      state: "done",
      subject: "Bakery stall concept",
      artifact: {
        kind: "reference",
        path: "references/bakery.png",
        referenceId: "reference-id",
        label: "Bakery stall concept",
      },
    },
  ]);
  assert.equal(JSON.stringify(messages).includes("image bytes"), false);
  assert.equal(JSON.stringify(messages).includes("private prompt"), false);
});

test("capture and Blender results yield preview identities while waiting approval remains visible", () => {
  const calls = new Map<string, OpenCall>();
  const apply = (current: ChatMessage[], event: StreamEvent) =>
    updateToolMessages(current, event, trackCall(calls, event));
  let messages = apply(
    [],
    requested("capture", "capture_playground", { width: 1280, height: 960 }),
  );
  messages = apply(
    messages,
    requested("model", "blender_create_model", { modelId: "stall-id", code: "secret script" }),
  );
  assert.equal(toolParts(messages)[0].subject, "1280 × 960");
  messages = apply(
    messages,
    settled("capture", "completed", { path: "captures/market.png", base64: "hidden" }),
  );
  messages = apply(
    messages,
    settled("model", "completed", { modelId: "stall-id", base64: "hidden" }),
  );
  assert.deepEqual(
    toolParts(messages).map((part) => part.artifact),
    [
      { kind: "capture", path: "captures/market.png", label: "Scene capture" },
      { kind: "model", modelId: "stall-id" },
    ],
  );
  assert.equal(JSON.stringify(messages).includes("secret script"), false);
});

test("turn failure settles unfinished calls without changing prior successful results or text", () => {
  let messages = project([requested("a"), requested("b"), settled("a")]);
  messages = updateAssistantText(messages, "partial", "The first asset is ready.", true);
  const after = settleWorkingTools(messages);
  assert.deepEqual(
    toolParts(after).map((part) => part.state),
    ["done", "failed"],
  );
  assert.deepEqual(after.at(-1)?.parts, [{ type: "text", text: "The first asset is ready." }]);
  assert.equal(toolParts(messages)[1].state, "working");
});

test("text streaming and completion preserve non-text parts and deduplicate persisted replay", () => {
  const tool: ChatPart = { type: "tool", callId: "a", name: "capture_playground", state: "done" };
  const saved: ChatMessage = {
    id: "completed",
    role: "assistant",
    parts: [{ type: "text", text: "Old persisted text" }],
  };
  let messages: ChatMessage[] = [
    saved,
    { id: "draft", role: "assistant", parts: [tool, { type: "text", text: "First" }] },
  ];
  messages = updateAssistantText(messages, "draft", " draft", true);
  assert.deepEqual(messages[1].parts, [tool, { type: "text", text: "First draft" }]);
  messages = completeAssistantText(messages, "draft", "completed", "Authoritative final");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].id, "completed");
  assert.deepEqual(messages[0].parts, [tool, { type: "text", text: "Authoritative final" }]);
});

test("a replacement session starts at line zero with no prior event, draft or call identities", () => {
  let position = createStreamPosition(true);
  position.cursor = 23;
  position.last = { line: 22, index: 1 };
  position.drafts.set("part_0", "unfinished");
  position.calls.set("call_0", { name: "edit_model" });
  position = createStreamPosition();
  assert.equal(position.cursor, 0);
  assert.equal(position.last, null);
  assert.equal(position.drafts.size, 0);
  assert.equal(position.calls.size, 0);
  assert.equal(position.awaitingReplay, false);
});

test("events a reconnect repeats are skipped by their place in the stream", () => {
  const position = createStreamPosition();
  const at = (line: number, index: number): StreamEvent => ({
    type: "turn.started",
    meta: { position: { line, index } },
  });
  assert.equal(seenEvent(position, at(0, 0)), false);
  assert.equal(seenEvent(position, at(0, 1)), false);
  assert.equal(seenEvent(position, at(0, 1)), true);
  assert.equal(seenEvent(position, at(0, 0)), true);
  assert.equal(seenEvent(position, at(1, 0)), false);
});

test("edit_model reviews show while running and keep the reviewer's verdict, findings and renders", () => {
  const calls = new Map<string, OpenCall>();
  const apply = (current: ChatMessage[], event: StreamEvent) =>
    updateToolMessages(current, event, trackCall(calls, event));
  let messages = apply([], requested("ready", "edit_model", { modelId: "stall", status: "ready" }));
  messages = apply(
    messages,
    requested("blockout", "edit_model", { modelId: "stall", blockoutReview: true }),
  );
  messages = apply(
    messages,
    requested("rename", "edit_model", { modelId: "stall", name: "Stall" }),
  );
  assert.deepEqual(
    toolParts(messages).map((part) => part.review),
    [
      { mode: "ready", defects: [], images: [] },
      { mode: "blockout", defects: [], images: [] },
      undefined,
    ],
  );
  messages = apply(
    messages,
    settled("ready", "completed", {
      id: "stall",
      name: "Market stall",
      status: "in-progress",
      readyReview: {
        verdict: "revise",
        defects: ["Awning floats above the posts.", 7, "  "],
        reviewer: "GPT-6.1 Sol",
        revisionId: "rev-2",
        images: [{ path: "reviews/stall/sheet.png", label: "Review sheet" }, { path: 3 }, {}],
        consulted: [
          { kind: "model", name: "Market cart", view: "sheet" },
          { kind: "model", name: "Market cart", view: "front" },
          { kind: "reference", name: "Awning sketch" },
          {},
        ],
        next: "Repair these defects.",
      },
    }),
  );
  messages = apply(
    messages,
    settled("blockout", "completed", {
      id: "stall",
      blockoutReview: { verdict: "unavailable", reason: "Blender did not respond." },
    }),
  );
  const [ready, blockout] = toolParts(messages);
  assert.equal(ready.state, "done");
  assert.deepEqual(ready.review, {
    mode: "ready",
    verdict: "revise",
    defects: ["Awning floats above the posts."],
    reviewer: "GPT-6.1 Sol",
    revisionId: "rev-2",
    images: [{ path: "reviews/stall/sheet.png", label: "Review sheet" }],
    consulted: ["Market cart", "Market cart (front)", "Awning sketch"],
  });
  assert.deepEqual(blockout.review, {
    mode: "blockout",
    verdict: "unavailable",
    defects: [],
    reason: "Blender did not respond.",
    images: [],
  });
});

test("a review result without its review field keeps the running review instead of dropping it", () => {
  const messages = project([
    requested("ready", "edit_model", { status: "ready" }),
    settled("ready", "completed", {}),
  ]);
  assert.deepEqual(toolParts(messages)[0].review, { mode: "ready", defects: [], images: [] });
});

test("a completed turn fails calls that never returned but keeps approval requests waiting", () => {
  const tool = (callId: string, state: "working" | "waiting") => ({
    id: callId,
    role: "assistant" as const,
    parts: [{ type: "tool" as const, callId, name: "project_palette", state }],
  });
  const after = settleWorkingTools([tool("bad-json", "working"), tool("paid", "waiting")], true);
  assert.deepEqual(
    after.map((message) => (message.parts[0] as { state: string }).state),
    ["failed", "waiting"],
  );
  const cancelled = settleWorkingTools([tool("paid", "waiting")])[0]!.parts[0] as {
    state: string;
    error?: string;
  };
  assert.equal(cancelled.state, "failed");
  assert.equal(cancelled.error, "Not run: the turn stopped before it was approved.");
});

test("events that change nothing keep the message list, and a change keeps the other rows", () => {
  const delta = (callId: string, text: string, name?: string): StreamEvent => ({
    ...inputDelta(callId, text, name),
    meta: { at: "2026-10-08T17:00:00.000Z" },
  });
  let messages = updateAssistantText([], "narration", "Building the set.", false);
  messages = updateToolMessages(messages, delta("a", "{", "blender_create_model"));
  messages = updateToolMessages(messages, delta("b", "{", "blender_create_model"));
  // Further input deltas only stream the script, which the chat doesn't show.
  assert.equal(updateToolMessages(messages, delta("a", '"code":')), messages);
  const done = updateToolMessages(messages, settled("b"), { name: "blender_create_model" });
  assert.notEqual(done, messages);
  assert.equal(done[0], messages[0]);
  assert.equal(done[1], messages[1]);
  assert.equal(toolParts(done)[1].state, "done");
  const after = settleWorkingTools(done);
  assert.equal(after[0], done[0]);
  assert.equal(after[2], done[2]);
  assert.equal(toolParts(after)[0].state, "failed");
  assert.equal(settleWorkingTools(after), after);
});

test("a replayed tool result names no undo step; a live one names its tool", () => {
  const opened = Date.parse("2026-11-01T10:00:00.000Z");
  const call = { name: "arrange_playground" };
  const result = (at: string | undefined): StreamEvent => ({
    ...settled("a"),
    ...(at ? { meta: { at } } : {}),
  });
  // Opening a pack replays the conversation's past results: they only reload it.
  assert.equal(liveToolName(result("2026-10-31T13:48:45.152Z"), opened, call), undefined);
  assert.equal(
    liveToolName(result("2026-11-01T10:00:02.000Z"), opened, call),
    "arrange_playground",
  );
  assert.equal(liveToolName(result(undefined), opened, call), "arrange_playground");
  assert.equal(liveToolName({ type: "turn.settled" }, opened, call), undefined);
});

test("a failed call keeps the reason its result gave, and a declined or interrupted one says so", () => {
  const errorOf = (outcome: string, output: unknown, extra: Record<string, unknown> = {}) =>
    toolParts(project([requested("x", "edit_model"), settled("x", outcome, output, extra)]))[0];
  assert.equal(errorOf("failed", "Blender  crashed\n").error, "Blender crashed");
  assert.equal(
    errorOf("completed", { error: { code: "X", message: "No model m-9" } }).error,
    "No model m-9",
  );
  assert.equal(errorOf("completed", { error: "Scene unavailable" }).error, "Scene unavailable");
  assert.equal(
    errorOf("completed", { ok: false, message: "Export failed" }).error,
    "Export failed",
  );
  assert.equal(
    errorOf("failed", {}, { error: { code: "X", message: "Timed out" } }).error,
    "Timed out",
  );
  assert.equal(errorOf("rejected", {}).error, "Not run: approval was declined.");
  assert.equal(errorOf("interrupted", undefined).error, "Stopped before it finished.");
  // A failure with nothing to say has no error, and a success never does.
  assert.equal(errorOf("failed", {}).error, undefined);
  const done = errorOf("completed", { message: "All good" });
  assert.equal(done.state, "done");
  assert.equal(done.error, undefined);
});

test("an interrupted call says it was stopped, and a late result replaces that", () => {
  let messages = project([requested("a")]);
  messages = settleWorkingTools(messages);
  assert.equal(toolParts(messages)[0].state, "failed");
  assert.equal(toolParts(messages)[0].error, "Stopped before it finished.");
  // Replaying the request must not undo it.
  messages = project([requested("a")], messages);
  assert.equal(toolParts(messages)[0].error, "Stopped before it finished.");
  messages = project([requested("a"), settled("a")], messages);
  assert.equal(toolParts(messages)[0].state, "done");
  assert.equal("error" in toolParts(messages)[0], false);
});

test("a call whose input never validated says it never ran; an interrupted turn says stopped", () => {
  const preparing = project([inputDelta("bad", '{"modelId":"x"}', "edit_model")]);
  assert.equal(
    toolParts(settleWorkingTools(preparing, true))[0].error,
    "Never ran: the agent's request for it was incomplete or invalid.",
  );
  assert.equal(toolParts(settleWorkingTools(preparing))[0].error, "Stopped before it finished.");
});

test("Eve's real failed result gives the tool's own text", () => {
  const messages = project([
    requested("c", "edit_model"),
    settled("c", "failed", "Model not found.", {
      error: { code: "ACTION_RESULT_FAILED", message: "Model not found.", name: "Error" },
    }),
  ]);
  assert.equal(toolParts(messages)[0].error, "Model not found.");
});
