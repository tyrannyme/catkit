import assert from "node:assert/strict";
import test from "node:test";
import { continuationMessage } from "../src/shared/chat-continuation.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import {
  predictionPrompt,
  predictionText,
  predictionTranscript,
} from "../src/shared/composer-prediction.ts";

test("the transcript keeps the user's words and what the agent said and did", () => {
  const sent = eveMessageBody("gpt-6.1-sol", "make the lantern taller", [], {
    reasoning: "high",
  }).message[0] as { text: string };
  const turns = predictionTranscript([
    { role: "user", parts: [{ type: "text", text: sent.text }] },
    {
      role: "assistant",
      parts: [
        { type: "tool", name: "blender_refine_model", subject: "Lantern" },
        { type: "text", text: "The lantern is 20% taller." },
      ],
    },
    { role: "user", parts: [{ type: "text", text: continuationMessage([]) }] },
  ]);
  assert.deepEqual(turns, [
    { role: "user", text: "make the lantern taller" },
    { role: "assistant", text: "[blender_refine_model: Lantern]\nThe lantern is 20% taller." },
  ]);
  assert.match(predictionPrompt(turns), /^<user>\nmake the lantern taller\n<\/user>/);
});

test("long replies keep their end and only recent turns are sent", () => {
  const long = `start ${"x".repeat(3000)} end`;
  const turns = predictionTranscript(
    Array.from({ length: 30 }, (_, index) => ({
      role: index % 2 ? ("assistant" as const) : ("user" as const),
      parts: [{ type: "text", text: index === 29 ? long : `turn ${index}` }],
    })),
  );
  assert.equal(turns.length, 16);
  assert.ok(turns.at(-1)!.text.startsWith("…"));
  assert.ok(turns.at(-1)!.text.endsWith(" end"));
});

test("a reply becomes one unquoted line, or nothing", () => {
  assert.equal(predictionText('"Looks good, mark it ready."\n'), "Looks good, mark it ready.");
  assert.equal(predictionText("Make the roof red\nand the door blue"), "Make the roof red");
  assert.equal(predictionText("  \n"), null);
  assert.equal(predictionText("x".repeat(401)), null);
});
