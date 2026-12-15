import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import os from "node:os";
import { test } from "node:test";
import { lowerPriority } from "./low-priority.ts";

test("a background program lets others go first, and one that never started is no error", async (t) => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  t.after(() => child.kill());
  lowerPriority(child);
  const { PRIORITY_BELOW_NORMAL } = os.constants.priority;
  assert.ok(os.getPriority(child.pid) >= Math.max(PRIORITY_BELOW_NORMAL, os.getPriority()));
  const missing = spawn("/no/such/program");
  const failed = new Promise((resolve) => missing.once("error", resolve));
  lowerPriority(missing);
  await failed;
});
