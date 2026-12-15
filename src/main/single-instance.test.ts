import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { claimProfile } from "./single-instance.ts";

const appWith = (lock: boolean) =>
  Object.assign(new EventEmitter(), { requestSingleInstanceLock: () => lock }) as EventEmitter &
    Parameters<typeof claimProfile>[0];

test("a second start brings the open app up, or opens it again if it was closing", () => {
  const did: string[] = [];
  let closing = false;
  const first = {
    quitting: () => closing,
    bringUp: () => void did.push("up"),
    reopen: () => void did.push("reopen"),
  };
  const app = appWith(true);
  assert.equal(claimProfile(app, first), true);
  app.emit("second-instance");
  assert.deepEqual(did, ["up"]);
  // However many times it is started meanwhile, it opens once.
  closing = true;
  app.emit("second-instance");
  app.emit("second-instance");
  assert.deepEqual(did, ["up", "reopen"]);
});

test("a start that finds the profile taken does nothing but say so", () => {
  const app = appWith(false);
  const never = () => assert.fail("must not run");
  assert.equal(claimProfile(app, { quitting: never, bringUp: never, reopen: never }), false);
  assert.equal(app.listenerCount("second-instance"), 0);
});
