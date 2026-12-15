import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { setImmediate as turn, setTimeout as delay } from "node:timers/promises";
import { quitAfter } from "./quit.ts";

/** As Electron does: `quit` asks, and the app ends unless somebody prevents it. */
function fakeApp() {
  const app = Object.assign(new EventEmitter(), {
    ended: 0,
    quit: () => {
      let prevented = false;
      app.emit("before-quit", { preventDefault: () => (prevented = true) });
      if (!prevented) app.ended += 1;
    },
  });
  return app;
}
const start = (app: ReturnType<typeof fakeApp>, cleanUp: () => Promise<void>, limit?: number) =>
  quitAfter(app as never, cleanUp, limit);

test("the app ends once, after the clean-up, however often it is asked to quit", async () => {
  const app = fakeApp();
  const cleaning = Promise.withResolvers<void>();
  let cleaned = 0;
  const quitting = start(app, () => {
    cleaned += 1;
    return cleaning.promise;
  });
  assert.equal(quitting(), false);
  for (let asked = 0; asked < 3; asked += 1) {
    app.quit();
    await turn();
    assert.equal(app.ended, 0);
    assert.equal(quitting(), true);
  }
  cleaning.resolve();
  await turn();
  assert.equal(app.ended, 1);
  assert.equal(cleaned, 1);
});

test("a clean-up that fails or hangs doesn't keep the app open", async (t) => {
  const said = t.mock.method(console, "error", () => {});
  const failed = fakeApp();
  start(failed, () => Promise.reject(new Error("No such process.")));
  failed.quit();
  await turn();
  assert.equal(failed.ended, 1);
  const hung = fakeApp();
  start(hung, () => new Promise(() => {}), 20);
  hung.quit();
  hung.quit();
  assert.equal(hung.ended, 0);
  await delay(60);
  assert.equal(hung.ended, 1);
  assert.equal(said.mock.callCount(), 2);
});
