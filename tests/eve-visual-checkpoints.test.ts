import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import type { ModelMessage } from "ai";

// Eve 1.0 hands session values between Workflow steps as immer versions: what a step
// leaves unchanged stays the same frozen object, which Workflow stores by reference
// instead of writing it again (Workflow's serialization/state-refs). CatKit relies on
// this to keep a session with many previews from storing every PNG once per step.
const { withSessionStateDelta } = await import(
  new URL("execution/session/step-state-delta.js", import.meta.resolve("eve")).href
);

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

function imageHistory(base64: string): ModelMessage[] {
  return [
    { role: "user", content: "Inspect the scene" },
    {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "capture", toolName: "capture_playground", input: {} },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "capture",
          toolName: "capture_playground",
          output: {
            type: "content",
            value: [{ type: "file", mediaType: "image/png", data: { type: "data", data: base64 } }],
          },
        },
      ],
    },
  ];
}

test("an image a step leaves alone is carried to the next step as the same frozen object", async () => {
  const history = deepFreeze(imageHistory(randomBytes(600_000).toString("base64")));
  let current: ModelMessage[] = history;
  for (let step = 0; step < 3; step++) {
    const { stateDelta } = await withSessionStateDelta(
      { history: current },
      async (input: { history: ModelMessage[] }) => ({
        history: [...input.history, { role: "assistant", content: `Step ${step}` }],
      }),
    );
    const next: ModelMessage[] = stateDelta.history.value;
    assert.equal(next.length, current.length + 1);
    assert.equal(next[2], history[2], "The preview's message must not be copied");
    assert.ok(Object.isFrozen(next));
    current = next;
  }
});
