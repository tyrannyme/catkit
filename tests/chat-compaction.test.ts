import assert from "node:assert/strict";
import test from "node:test";
import { groupChatActivity } from "../src/renderer/chat-activity.ts";
import {
  compactionSummaryEnd,
  compactionSummaryStart,
  unwrapCompactionSummary,
  withoutCompactionSummary,
} from "../src/shared/compaction-summary.ts";
import { updateCompactionMessages, type ChatMessage } from "../src/renderer/eve-chat-state.ts";

const event = (type: string, kind = "compaction") => ({
  type,
  data: {
    changeId: "change_3",
    kind,
    turnId: "turn_2",
    ...(type === "context.settled" && { outcome: "completed" }),
  },
});

test("a compaction shows as one divider that settles when it completes", () => {
  const before: ChatMessage[] = [
    { id: "user-1", role: "user", parts: [{ type: "text", text: "Build the knight" }] },
  ];
  const running = updateCompactionMessages(before, event("context.started"));
  assert.deepEqual(running.at(-1), {
    id: "compaction:change_3",
    role: "assistant",
    parts: [{ type: "compaction", state: "running" }],
  });
  assert.equal(updateCompactionMessages(running, event("context.started")), running);
  const done = updateCompactionMessages(running, event("context.settled"));
  assert.equal(done.length, 2);
  assert.deepEqual(done.at(-1)?.parts, [{ type: "compaction", state: "done" }]);
  // A replayed request does not undo the finished marker.
  assert.deepEqual(updateCompactionMessages(done, event("context.started")), done);
  assert.deepEqual(groupChatActivity(done).at(-1), {
    type: "compaction",
    id: "compaction:change_3",
    state: "done",
  });
  // Clearing the context is no compaction.
  assert.equal(updateCompactionMessages(before, event("context.started", "clear")), before);
  assert.equal(updateCompactionMessages(before, event("model.settled")), before);
});

test("Claude's compaction summary shows as a divider, not as the answer", () => {
  const summary = `${compactionSummaryStart}The user asked for a knight…${compactionSummaryEnd}`;
  const message = (text: string): ChatMessage[] => [
    { id: "a-1", role: "assistant", parts: [{ type: "text", text }] },
  ];
  // While the summary streams, the divider is running and nothing else shows.
  assert.deepEqual(groupChatActivity(message(`${compactionSummaryStart}The user`)), [
    { type: "compaction", id: "a-1:0:compaction", state: "running" },
  ]);
  assert.deepEqual(groupChatActivity(message(`${summary}\n\nThe knight is ready.`)), [
    { type: "compaction", id: "a-1:0:compaction", state: "done" },
    {
      type: "message",
      id: "a-1:0",
      role: "assistant",
      parts: [{ type: "text", text: "The knight is ready." }],
    },
  ]);
  assert.deepEqual(withoutCompactionSummary("No summary here"), { text: "No summary here" });
  assert.equal(unwrapCompactionSummary(summary), "The user asked for a knight…");
  assert.equal(unwrapCompactionSummary("plain"), "plain");
});
