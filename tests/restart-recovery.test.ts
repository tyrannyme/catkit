import assert from "node:assert/strict";
import { test } from "node:test";
import {
  continuationsKey,
  leftBehind,
  mayContinue,
  readContinuations,
  recordContinuation,
  restartQuietMs,
  type RunEvidence,
} from "../src/renderer/restart-recovery.ts";

const eveStartedAt = 1_000_000;

/** A run Eve's restart left behind: its newest event is from before Eve started. */
function evidence(overrides: Partial<RunEvidence> = {}): RunEvidence {
  return {
    status: "running",
    eveStartedAt,
    newestEventAt: eveStartedAt - 60_000,
    quietSince: eveStartedAt + 2_000,
    connected: true,
    holding: false,
    now: eveStartedAt + 2_000 + restartQuietMs,
    ...overrides,
  };
}

test("a run with no event since Eve restarted, quiet for 45 s, was left behind", () => {
  assert.equal(leftBehind(evidence()), true);
  assert.equal(leftBehind(evidence({ status: "pending" })), true);
  assert.equal(leftBehind(evidence({ now: eveStartedAt + 2_000 + restartQuietMs - 1 })), false);
  // The quiet period counts from Eve's start at the earliest.
  assert.equal(
    leftBehind(evidence({ quietSince: 0, now: eveStartedAt + restartQuietMs - 1 })),
    false,
  );
});

test("after a renderer reload, a long silent step in a running Eve is never judged", () => {
  // Eve kept running; the run's newest event (a Blender job starting) is newer than
  // Eve's start, however long the job or the queue in front of it takes.
  for (const quiet of [restartQuietMs, 10 * restartQuietMs, 3_600_000])
    assert.equal(
      leftBehind(
        evidence({
          newestEventAt: eveStartedAt + 5_000,
          quietSince: eveStartedAt + 5_000,
          now: eveStartedAt + 5_000 + quiet,
        }),
      ),
      false,
    );
});

test("a run that sent anything after Eve restarted is left alone", () => {
  assert.equal(leftBehind(evidence({ newestEventAt: eveStartedAt })), false);
  assert.equal(leftBehind(evidence({ newestEventAt: eveStartedAt + 1 })), false);
});

test("silence isn't counted while the stream is down, nor while an approval waits", () => {
  assert.equal(leftBehind(evidence({ connected: false })), false);
  assert.equal(leftBehind(evidence({ holding: true })), false);
  // Connected again: a full quiet period from then.
  const reconnected = eveStartedAt + 100_000;
  assert.equal(
    leftBehind(evidence({ quietSince: reconnected, now: reconnected + restartQuietMs - 1 })),
    false,
  );
  assert.equal(
    leftBehind(evidence({ quietSince: reconnected, now: reconnected + restartQuietMs })),
    true,
  );
});

test("without Eve's start time, an event or a running status, nothing is judged", () => {
  for (const status of [undefined, "unknown", "completed", "failed", "cancelled", "missing"])
    assert.equal(leftBehind(evidence({ status })), false, String(status));
  assert.equal(leftBehind(evidence({ eveStartedAt: undefined })), false);
  // Before the stream has delivered any event, there is nothing to compare.
  assert.equal(leftBehind(evidence({ newestEventAt: 0 })), false);
});

test("automatic continuations are capped per conversation and survive a restart", () => {
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
  const key = continuationsKey("pack", "thread");
  const start = Date.now();
  for (let sent = 0; sent < 3; sent++) {
    assert.equal(mayContinue(storage, key, start + sent * 1_000), true);
    recordContinuation(storage, key, start + sent * 1_000);
  }
  assert.equal(mayContinue(storage, key, start + 10_000), false);
  // Another conversation has its own allowance.
  assert.equal(mayContinue(storage, continuationsKey("pack", "other"), start + 10_000), true);
  // After a relaunch the history is still there; after five minutes the oldest expires.
  assert.equal(readContinuations(storage, key, start + 20_000).length, 3);
  assert.equal(mayContinue(storage, key, start + 5 * 60_000 - 1), false);
  assert.equal(mayContinue(storage, key, start + 5 * 60_000), true);
  // Unreadable history never blocks.
  items.set(key, "{not json");
  assert.equal(mayContinue(storage, key, start), true);
});
