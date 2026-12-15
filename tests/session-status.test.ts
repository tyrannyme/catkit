import assert from "node:assert/strict";
import test from "node:test";
import { readSessionRunStatus } from "../agent/lib/session-status.ts";

async function* lines(...events: Array<{ type: string; data?: unknown }>) {
  yield* events;
}

test("a session whose newest line ends it has ended, as it says", async () => {
  const read = (outcome: string) => () =>
    lines(
      { type: "turn.settled", data: { outcome: "cancelled" } },
      {
        type: "session.ended",
        data: { outcome },
      },
    );
  assert.equal(await readSessionRunStatus("wrun_saved", read("completed")), "completed");
  assert.equal(await readSessionRunStatus("wrun_saved", read("failed")), "failed");
});

test("a session that hasn't ended can still run, whatever its last turn did", async () => {
  const status = await readSessionRunStatus("wrun_saved", (id) => {
    assert.equal(id, "wrun_saved");
    return lines({ type: "turn.settled", data: { outcome: "failed" } });
  });
  assert.equal(status, "running");
  assert.equal(await readSessionRunStatus("wrun_new", () => lines()), "running");
});

test("a session Eve has no run for is missing", async () => {
  const status = await readSessionRunStatus("wrun_copied", () => {
    const cause = Object.assign(new Error("Run not found"), { name: "WorkflowRunNotFoundError" });
    throw new Error("Session stream unavailable", { cause });
  });
  assert.equal(status, "missing");
});

test("a failed read is not mistaken for a missing or ended session", async () => {
  const status = await readSessionRunStatus("wrun_saved", () => {
    throw new Error("Workflow world unavailable");
  });
  assert.equal(status, "unknown");
});
