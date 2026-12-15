import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { prepareHdriOffThread } from "../src/renderer/hdri-prepare.ts";
import { createHdriCache } from "../src/renderer/viewport-hdri.ts";
import { tinyHdr } from "./hdri-fixture.ts";

/** A Worker that never answers, so a decode stays in flight until it is terminated. */
class StuckWorker {
  static all: StuckWorker[] = [];
  terminated = false;
  onmessage: unknown = null;
  onerror: unknown = null;
  constructor() {
    StuckWorker.all.push(this);
  }
  postMessage() {}
  terminate() {
    this.terminated = true;
  }
}

const globals = globalThis as { Worker?: unknown };
let original: unknown;
beforeEach(() => {
  original = globals.Worker;
  StuckWorker.all = [];
  globals.Worker = StuckWorker;
});
afterEach(() => {
  if (original === undefined) delete globals.Worker;
  else globals.Worker = original;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("aborting a decode terminates its worker and rejects", async () => {
  const controller = new AbortController();
  const pending = prepareHdriOffThread(tinyHdr(), controller.signal);
  assert.equal(StuckWorker.all.length, 1);
  controller.abort(new Error("replaced"));
  await assert.rejects(pending, /replaced/);
  assert.equal(StuckWorker.all[0]!.terminated, true);
});

test("an already aborted request never starts a worker", async () => {
  const controller = new AbortController();
  controller.abort(new Error("replaced"));
  await assert.rejects(prepareHdriOffThread(tinyHdr(), controller.signal), /replaced/);
  assert.equal(StuckWorker.all.length, 0);
});

test("clicking through maps decodes only the current one, and stops it when replaced", async () => {
  // PMREM is never reached: every decode here is stuck or skipped.
  const cache = createHdriCache({} as never, async () => tinyHdr());
  const load = () => {};
  cache.request("pack", "environments/a.hdr", load);
  cache.request("pack", "environments/b.hdr", load);
  cache.request("pack", "environments/c.hdr", load);
  await settle();
  // A and B were replaced before their files arrived, so only C got a worker.
  assert.equal(StuckWorker.all.length, 1);
  assert.equal(StuckWorker.all[0]!.terminated, false);
  // Replacing C, or freeing the map, stops its worker.
  cache.request("pack", "environments/d.hdr", load);
  assert.equal(StuckWorker.all[0]!.terminated, true);
  await settle();
  assert.equal(StuckWorker.all.length, 2);
  cache.request("pack", null, load);
  assert.equal(StuckWorker.all[1]!.terminated, true);
  assert.equal(cache.loading(), false);
});
