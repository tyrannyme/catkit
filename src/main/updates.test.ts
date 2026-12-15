import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { UpdateState } from "../shared/updates.ts";
import { createUpdates } from "./updates.ts";

/** electron-updater's surface, with a release to offer or none. */
function fakeUpdater(release?: string) {
  const updater = Object.assign(new EventEmitter(), {
    autoDownload: true,
    logger: console as unknown as null,
    checks: 0,
    checkForUpdates: async () => {
      updater.checks++;
      updater.emit(release ? "update-available" : "update-not-available", { version: release });
      return null;
    },
    downloadUpdate: async () => {
      updater.emit("download-progress", { percent: 41.9 });
      return ["/cache/CatKit.AppImage"];
    },
  });
  const states: UpdateState[] = [];
  const updates = createUpdates(updater as never, (state) => states.push(state));
  return { updater, updates, states };
}

test("a newer release waits for a click, then downloads once", async () => {
  const { updater, updates, states } = fakeUpdater("0.2.0");
  assert.equal(updater.autoDownload, false);
  await updates.check();
  assert.deepEqual(states, [{ status: "available", version: "0.2.0", failed: false }]);
  assert.equal(await updates.download(), "/cache/CatKit.AppImage");
  assert.deepEqual(states.slice(1), [
    { status: "downloading", version: "0.2.0", progress: 0 },
    { status: "downloading", version: "0.2.0", progress: 41 },
    { status: "ready", version: "0.2.0" },
  ]);
  // Ready stays ready: no further check or download replaces it.
  await updates.check();
  assert.equal(updater.checks, 1);
  assert.equal(await updates.download(), undefined);
});

test("offline, a check changes nothing and a failed download can be retried", async (context) => {
  context.mock.method(console, "warn", () => {});
  const { updater, updates, states } = fakeUpdater("0.2.0");
  const offline = async () => {
    const error = new Error("net::ERR_INTERNET_DISCONNECTED");
    updater.emit("error", error);
    throw error;
  };
  const { checkForUpdates, downloadUpdate } = updater;
  updater.checkForUpdates = offline;
  await updates.check();
  assert.deepEqual(states, []);

  updater.checkForUpdates = checkForUpdates;
  await updates.check();
  updater.downloadUpdate = offline;
  assert.equal(await updates.download(), undefined);
  assert.deepEqual(updates.state(), { status: "available", version: "0.2.0", failed: true });

  updater.downloadUpdate = downloadUpdate;
  await updates.download();
  assert.equal(updates.state().status, "ready");
});

test("a check that answers during a download doesn't reset it", async () => {
  const { updater, updates } = fakeUpdater("0.2.0");
  await updates.check();
  updater.downloadUpdate = async () => {
    updater.emit("update-available", { version: "0.3.0" });
    assert.deepEqual(updates.state(), { status: "downloading", version: "0.2.0", progress: 0 });
    return ["/cache/CatKit.AppImage"];
  };
  await updates.download();
  assert.deepEqual(updates.state(), { status: "ready", version: "0.2.0" });
});

test("a withdrawn release is no longer offered", async () => {
  const { updater, updates } = fakeUpdater("0.2.0");
  await updates.check();
  updater.emit("update-not-available", { version: "0.1.0" });
  assert.deepEqual(updates.state(), { status: "none" });
});
