import assert from "node:assert/strict";
import test from "node:test";
import hook from "../agent/hooks/paid-generations.ts";
import { paidGenerationApproval } from "../agent/lib/paid-generations.ts";
import generateReferenceImage from "../agent/tools/generate_reference_image.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import { studioUses } from "./chat-engine.ts";
import { consumed } from "./eve-events.ts";
import { testEngine } from "./fake-worker.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

async function receive(paidGenerations?: string) {
  const body = eveMessageBody("claude-haiku-5-5", "Make a lantern", [], {
    catkitPackId: "pack",
    ...(paidGenerations ? { paidGenerations } : {}),
  });
  const message = body.message[0]!;
  if (message.type !== "text") throw new Error("Missing text");
  await hook.events?.["delivery.consumed"]?.(consumed(message.text), {} as never);
}

const asks = (toolName = "generate_reference_image", toolInput: object = {}) =>
  paidGenerationApproval.request({ callId: "call_1", toolName, toolInput } as never);
const reason = () => paidGenerationApproval.prompt({ callId: "call_1" } as never);

test("paid generations ask unless the latest message pre-approved them", async (t) => {
  const { engine } = testEngine(t);
  studioUses(({ name }, request) => engine.call(name, request));
  assert.equal(generateReferenceImage.approval, paidGenerationApproval);
  await contextStorage.run(new ContextContainer(), async () => {
    assert.equal(await asks(), "user-approval");
    assert.equal(reason(), "");
    await receive("pre-approved");
    assert.equal(await asks(), "not-applicable");
    await receive("ask");
    assert.equal(await asks(), "user-approval");
    await receive("pre-approved");
    // A message that doesn't say, such as one from an older client, asks again.
    await receive();
    assert.equal(await asks(), "user-approval");
  });
});

test("pre-approved calls that the day's limit doesn't cover ask, and the card says why", async (t) => {
  const { engine, ok } = testEngine(t);
  studioUses(({ name }, request) => engine.call(name, request));
  const fox = { source: "text", prompt: "A fox" };
  await ok("change_setting", { name: "paid.dailyLimitUsd", value: 1.1 });
  await contextStorage.run(new ContextContainer(), async () => {
    await receive("pre-approved");
    assert.equal(await asks("generate_3d_model", fox), "not-applicable");
    assert.equal(await asks(), "user-approval");
    assert.match(reason(), /price isn't known/);
    await ok("change_setting", { name: "paid.dailyLimitUsd", value: 1 });
    assert.equal(await asks("generate_3d_model", fox), "user-approval");
    assert.match(reason(), /day's limit of \$1\.00/);
    // Saving what was paid for costs nothing.
    assert.equal(await asks("generate_3d_model", { collectTaskId: "task" }), "not-applicable");
    // Without an engine to ask, the user is asked.
    studioUses(() => Promise.reject(new Error("CatKit's engine stopped answering.")));
    assert.equal(await asks("generate_3d_model", fox), "user-approval");
    assert.match(reason(), /stopped answering/);
  });
});
