import assert from "node:assert/strict";
import { test } from "node:test";
import { coalesced } from "../src/renderer/coalesced.ts";

function controlledRuns() {
  const runs: Array<{ resolve(): void; reject(cause: Error): void }> = [];
  const run = () =>
    new Promise<void>((resolve, reject) => {
      runs.push({ resolve, reject });
    });
  return { runs, run };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("calls during a run share one follow-up that starts after it", async () => {
  const { runs, run } = controlledRuns();
  const reload = coalesced(run);
  const first = reload();
  const second = reload();
  const third = reload();
  assert.equal(second, third);
  assert.equal(runs.length, 1);
  let secondDone = false;
  void second.then(() => (secondDone = true));
  runs[0]!.resolve();
  await first;
  await settle();
  // The follow-up started only after the first run finished, and hasn't finished yet.
  assert.equal(runs.length, 2);
  assert.equal(secondDone, false);
  runs[1]!.resolve();
  await second;
  await settle();
  assert.equal(runs.length, 2);
});

test("a call right after a run ends joins the queued follow-up instead of running beside it", async () => {
  const { runs, run } = controlledRuns();
  let active = 0;
  let overlapped = false;
  const reload = coalesced(async () => {
    active += 1;
    overlapped ||= active > 1;
    try {
      await run();
    } finally {
      active -= 1;
    }
  });
  const first = reload();
  const queued = reload();
  runs[0]!.resolve();
  await first;
  // The first run has finished, but its queued follow-up hasn't started yet.
  assert.equal(reload(), queued);
  await settle();
  assert.equal(runs.length, 2);
  runs[1]!.resolve();
  await queued;
  assert.equal(overlapped, false);
});

test("a call after everything settled starts a new run, and a failed run still lets the follow-up run", async () => {
  const { runs, run } = controlledRuns();
  const reload = coalesced(run);
  const first = reload();
  const second = reload();
  runs[0]!.reject(new Error("read failed"));
  await assert.rejects(first, /read failed/);
  await settle();
  assert.equal(runs.length, 2);
  runs[1]!.resolve();
  await second;
  const third = reload();
  assert.equal(runs.length, 3);
  runs[2]!.resolve();
  await third;
});
