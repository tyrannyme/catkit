import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import context from "../agent/tools/pack_context.ts";
import checkpoint from "../agent/tools/save_work_checkpoint.ts";
import { appendThreadChat, createPack, getPack, setThreadSession } from "../src/main/store.ts";
import { workCheckpointSchema } from "../src/shared/work-checkpoint.ts";

let directory: string;
let previousDirectory: string | undefined;
beforeEach(() => {
  previousDirectory = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-work-checkpoint-"));
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousDirectory;
  fs.rmSync(directory, { recursive: true, force: true });
});

test("pack checkpoint survives conversation replacement without replaying chat into context", async () => {
  const pack = createPack("Recovery fixture");
  appendThreadChat(pack.id, pack.id, {
    id: "old-message",
    role: "assistant",
    text: "Old transcript ".repeat(1000),
    createdAt: new Date().toISOString(),
  });
  const saved = await checkpoint.execute(
    {
      packId: pack.id,
      objective: "Make a market hero and sharp catalog preview",
      completed: [`Hero scene ${pack.scenes[0]!.id} staged`],
      next: ["Review the saved hero, then create the catalog scene"],
      issues: ["Materials still need visual review"],
    },
    {} as never,
  );
  setThreadSession(pack.id, pack.id, "replacement-session");
  const recovered = await context.execute({ packId: pack.id }, {} as never);
  if (Symbol.asyncIterator in recovered) throw new Error("Unexpected streamed pack context");
  if (!("scenes" in recovered)) throw new Error("Expected the index");
  assert.deepEqual(recovered.workCheckpoint, saved);
  assert.equal(recovered.scenes[0]!.id, pack.scenes[0]!.id);
  assert.equal("chat" in recovered, false);
  assert.equal(getPack(pack.id).threads![0]!.chat.length, 1, "Visible history is retained");
});

test("checkpoint replaces stale notes and rejects unbounded content before saving", () => {
  const pack = createPack("Checkpoint fixture");
  const notes = { objective: "Create a stall", completed: [], next: ["Build"], issues: [] };
  checkpoint.execute({ packId: pack.id, ...notes }, {} as never);
  const updated = { ...notes, completed: ["Saved GLB"], next: ["Review silhouette"] };
  checkpoint.execute({ packId: pack.id, ...updated }, {} as never);
  assert.deepEqual(getPack(pack.id).workCheckpoint?.next, updated.next);
  assert.equal(
    workCheckpointSchema.safeParse({ ...notes, next: Array(9).fill("x") }).success,
    false,
  );
  assert.throws(() =>
    checkpoint.execute({ packId: pack.id, ...notes, objective: "x".repeat(1201) }, {} as never),
  );
  assert.deepEqual(getPack(pack.id).workCheckpoint?.next, updated.next);
});
