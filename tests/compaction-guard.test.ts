import assert from "node:assert/strict";
import { test } from "node:test";
import type { LanguageModelMiddleware } from "ai";
import {
  ChainCompactionError,
  compactionGuard,
  latestSummary,
  minCallsBetweenCompactions,
  resetCompactionGuard,
} from "../agent/lib/compaction-guard.ts";
import { chatFailure } from "../src/renderer/chat-failure.ts";

type Params = Parameters<NonNullable<LanguageModelMiddleware["transformParams"]>>[0]["params"];
type Prompt = Params["prompt"];

const user = (text: string): Prompt[number] => ({
  role: "user",
  content: [{ type: "text", text }],
});
const assistant = (
  text: string,
  providerOptions?: Record<string, Record<string, string>>,
): Prompt[number] => ({
  role: "assistant",
  content: [{ type: "text", text, ...(providerOptions && { providerOptions }) }],
});
/** A conversation of `calls` model calls, after Eve's summary when one is given. */
const conversation = (calls: number, summary?: string): Prompt => [
  { role: "system", content: "You build assets." },
  ...(summary ? [user("Summary of our conversation so far:"), assistant(summary)] : []),
  user("Build a tree."),
  ...Array.from({ length: calls }, (_, index) => assistant(`step ${index}`)),
];

async function call(sessionId: string, prompt: Prompt): Promise<void> {
  const params = { prompt } as Params;
  await compactionGuard(sessionId).transformParams!({ params, type: "stream", model: {} as never });
}

test("finds Eve's and Claude's summaries and the calls since", () => {
  assert.deepEqual(latestSummary(conversation(3)), { callsSince: 3 });
  assert.deepEqual(latestSummary(conversation(2, "Built the trunk.")), {
    summary: "Built the trunk.",
    callsSince: 2,
  });
  const claude: Prompt = [
    user("Build a tree."),
    assistant("Claude's summary", { anthropic: { type: "compaction" } }),
    assistant("next"),
  ];
  assert.deepEqual(latestSummary(claude), { summary: "Claude's summary", callsSince: 1 });
});

test("a conversation that compacts within a few calls of starting stops for good", async () => {
  resetCompactionGuard();
  for (let calls = 0; calls < 3; calls++) await call("fresh", conversation(calls));
  await assert.rejects(call("fresh", conversation(0, "Read the pack.")), (error: Error) => {
    assert.ok(error instanceof ChainCompactionError);
    assert.match(error.message, /Chain compaction: .* after only 3 model calls/);
    return true;
  });
  // It stays stopped, even with a prompt that looks fine.
  await assert.rejects(call("fresh", conversation(1)), ChainCompactionError);
  // Other conversations carry on.
  await call("other", conversation(0));
});

test("compactions far apart pass, and one soon after the last stops", async () => {
  resetCompactionGuard();
  for (let calls = 0; calls < minCallsBetweenCompactions; calls++)
    await call("long", conversation(calls));
  await call("long", conversation(0, "First summary."));
  for (let calls = 1; calls < 4; calls++) await call("long", conversation(calls, "First summary."));
  await assert.rejects(call("long", conversation(0, "Second summary.")), ChainCompactionError);
});

test("a conversation first seen mid-way counts the calls in its history", async () => {
  resetCompactionGuard();
  // As after a CatKit restart: 30 calls since its last summary are already there.
  await call("resumed", conversation(30, "Old summary."));
  await call("resumed", conversation(0, "New summary."));
});

test("the failure shows as a failed turn, never one CatKit resumes", async () => {
  resetCompactionGuard();
  await call("shown", conversation(0));
  const error = await call("shown", conversation(0, "Too soon.")).then(
    () => assert.fail("Expected a chain compaction"),
    (caught: ChainCompactionError) => caught,
  );
  assert.equal(error.isRetryable, false);
  assert.equal(chatFailure({ message: error.message }).kind, "turn");
});
