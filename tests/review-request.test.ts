import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { withChatMemory } from "../agent/lib/chat-memory-store.ts";
import { rememberPackAccess } from "../agent/lib/pack-access.ts";
import { chatMemoryDirectory, createPack, createThread } from "../src/main/store.ts";
import hook from "../agent/hooks/review-request.ts";
import { reviewRequestFor } from "../agent/lib/review-request.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import { continuationMessage } from "../src/shared/chat-continuation.ts";
import { consumed } from "./eve-events.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

async function receive(text: string, context = {}) {
  const body = eveMessageBody("gpt-6-luna", text, [], context);
  const message = body.message[0]!;
  if (message.type !== "text") throw new Error("Missing text");
  await hook.events?.["delivery.consumed"]?.(consumed(message.text), {} as never);
}

test("review receives the user's exact text, scoped to its pack and model", async () => {
  await contextStorage.run(new ContextContainer(), async () => {
    assert.equal(reviewRequestFor("pack", "crate"), undefined);
    const request = "Keep the apples round with stems.\nBring the crate below 700 triangles.";
    await receive(request, {
      catkitPackId: "pack",
      threadScope: { kind: "model", itemId: "crate" },
      styleNotes: "Unrelated context must not replace the request",
    });
    assert.deepEqual(reviewRequestFor("pack", "crate"), { text: request, scope: "model" });
    assert.equal(reviewRequestFor("pack", "barrel"), undefined);
    assert.equal(reviewRequestFor("other-pack", "crate"), undefined);
    await receive("Make the barrel taller.", {
      catkitPackId: "pack",
      threadScope: { kind: "pack" },
    });
    // A pack-wide request reaches every model, marked so the reviewer applies only its part.
    assert.deepEqual(reviewRequestFor("pack", "barrel"), {
      text: "Make the barrel taller.",
      scope: "pack",
    });
    assert.equal(reviewRequestFor("other-pack", "barrel"), undefined);
  });
});

test("automatic follow-ups and compaction preserve the real edit request", async () => {
  const first = new ContextContainer();
  await contextStorage.run(first, async () => {
    await receive("Keep round apples with stems while reducing the triangle count.");
    await receive(continuationMessage([]));
  });
  const restored = new ContextContainer();
  for (const [key, value] of first.entries()) restored.set(key, value);
  await contextStorage.run(restored, async () => {
    assert.equal(
      reviewRequestFor("pack", "crate")?.text,
      "Keep round apples with stems while reducing the triangle count.",
    );
    await receive("Actually remove the apples.");
    assert.equal(reviewRequestFor("pack", "crate")?.text, "Actually remove the apples.");
    await receive("", { catkitPackId: "pack" });
    assert.equal(reviewRequestFor("pack", "crate"), undefined);
  });
  contextStorage.run(new ContextContainer(), () => {
    assert.equal(reviewRequestFor("pack", "crate"), undefined);
  });
});

test("a fresh session reviews against the thread's latest request, not an automatic message", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-review-request-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = dir;
  try {
    const pack = createPack("Chess");
    const thread = createThread(pack.id, { kind: "pack" }).threads!.at(-1)!;
    const context = { catkitPackId: pack.id, catkitThreadId: thread.id };
    const sent = (text: string, extra = {}) =>
      eveMessageBody("gpt-6-luna", text, [], { ...context, ...extra }).message[0] as {
        text: string;
      };
    const store = (kind: "user" | "assistant", text: string, key: string) =>
      withChatMemory(chatMemoryDirectory(pack.id, thread.id), (memory) =>
        memory.append({
          kind,
          text,
          key,
          date: "2026-10-01T00:00:00.000Z",
          turn: "turn",
        }),
      );
    await store("user", sent("Keep the pawns round.", { threadScope: { kind: "pack" } }).text, "a");
    await store("assistant", "Done.", "b");
    await store("user", sent("Make it red.", { threadScope: { kind: "pack" } }).text, "c");
    await store("user", sent(continuationMessage([])).text, "d");

    // The follow-up's session starts empty, with only the thread's identity known.
    await contextStorage.run(new ContextContainer(), async () => {
      assert.equal(reviewRequestFor(pack.id, "rook"), undefined, "no thread is known yet");
      rememberPackAccess(sent("(thread identity)").text);
      assert.deepEqual(reviewRequestFor(pack.id, "rook"), { text: "Make it red.", scope: "pack" });
      assert.equal(reviewRequestFor("other-pack", "rook"), undefined);
    });

    // A model-scoped request still applies to that model only.
    await store(
      "user",
      sent("Shorten the rook.", { threadScope: { kind: "model", itemId: "rook" } }).text,
      "e",
    );
    await contextStorage.run(new ContextContainer(), async () => {
      rememberPackAccess(sent("(thread identity)").text);
      assert.deepEqual(reviewRequestFor(pack.id, "rook"), {
        text: "Shorten the rook.",
        scope: "model",
      });
      assert.equal(reviewRequestFor(pack.id, "bishop"), undefined);
    });

    // A request the session itself received wins over the stored ones.
    await contextStorage.run(new ContextContainer(), async () => {
      rememberPackAccess(sent("(thread identity)").text);
      await receive("Actually make it blue.", context);
      assert.equal(reviewRequestFor(pack.id, "rook")?.text, "Actually make it blue.");
    });
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a latest message with no text request is not read past to an older one", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-review-request-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = dir;
  try {
    const pack = createPack("Chess");
    const thread = createThread(pack.id, { kind: "pack" }).threads!.at(-1)!;
    const context = { catkitPackId: pack.id, catkitThreadId: thread.id };
    const sent = (text: string) =>
      eveMessageBody("gpt-6-luna", text, [], context).message[0] as { text: string };
    const store = (text: string, key: string) =>
      withChatMemory(chatMemoryDirectory(pack.id, thread.id), (memory) =>
        memory.append({
          kind: "user",
          text,
          key,
          date: "2026-10-01T00:00:00.000Z",
          turn: "turn",
        }),
      );
    await store(sent("Make it red.").text, "a");
    // A fresh session still finds the stored request.
    await contextStorage.run(new ContextContainer(), async () => {
      rememberPackAccess(sent("(thread identity)").text);
      assert.equal(reviewRequestFor(pack.id, "rook")?.text, "Make it red.");
    });
    // The latest message is images only: no request, in a fresh session and in the one that got it.
    await store(sent("").text, "b");
    await contextStorage.run(new ContextContainer(), async () => {
      rememberPackAccess(sent("(thread identity)").text);
      assert.equal(reviewRequestFor(pack.id, "rook"), undefined);
    });
    await contextStorage.run(new ContextContainer(), async () => {
      rememberPackAccess(sent("(thread identity)").text);
      await receive("Make it red.", context);
      await receive("", context);
      assert.equal(reviewRequestFor(pack.id, "rook"), undefined);
    });
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
