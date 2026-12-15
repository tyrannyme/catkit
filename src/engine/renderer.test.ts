import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BrowserEnded, type HeadlessRenderer } from "../headless/renderer.ts";
import { errorInfo } from "../shared/errors.ts";
import type { PlaygroundInput } from "../shared/playground-agent.ts";
import { createRenderer, openStudio } from "./renderer.ts";

const look: PlaygroundInput = { action: "context", packId: "pack" } as never;

/** Browsers that count their starts and answer as `run` says, without drawing anything. */
function browsers(
  run: (started: number, signal?: AbortSignal) => Promise<object>,
  { startMs = 0 } = {},
) {
  const state = { started: 0, open: 0 };
  const start = async (): Promise<HeadlessRenderer> => {
    await delay(startMs);
    const index = ++state.started;
    state.open += 1;
    const { promise: closed, resolve } = Promise.withResolvers<void>();
    void closed.then(() => (state.open -= 1));
    return {
      drawing: { backend: "WebGPU", vendor: "test", architecture: "", software: false },
      closed,
      run: async (_command, _given, signal) => {
        try {
          return await run(index, signal);
        } catch (error) {
          if (error instanceof BrowserEnded) resolve();
          throw error;
        }
      },
      close: async () => resolve(),
    };
  };
  return { state, start };
}

test("the browser starts with the first call, serves the next ones and stops when idle", async () => {
  const { state, start } = browsers(async (index) => ({ result: index }));
  const renderer = createRenderer({ start, idleMs: 50 });
  assert.equal(state.started, 0);
  assert.equal(await renderer.playground(look), 1);
  assert.equal(await renderer.playground(look), 1);
  await delay(150);
  assert.equal(state.open, 0);
  assert.equal(await renderer.playground(look), 2);
  await renderer.close();
  assert.equal(state.open, 0);
  await assert.rejects(renderer.playground(look), /stopping/);
});

test("a call whose browser ended gets another one, once", async () => {
  const once = browsers(async (index) => {
    if (index === 1) throw new BrowserEnded("gone");
    return { bytes: Buffer.from("sheet") };
  });
  const renderer = createRenderer({ start: once.start });
  assert.equal(String(await renderer.turnaround("pack", "model", "revision")), "sheet");
  assert.equal(once.state.started, 2);
  await renderer.close();

  const always = browsers(async () => {
    throw new BrowserEnded("gone");
  });
  const broken = createRenderer({ start: always.start });
  await assert.rejects(broken.showcase("pack", "scene"), /crashed twice/);
  assert.equal(always.state.started, 2);
  await broken.close();
});

test("a failed drawing is not tried again, and a failed start is, by the next call", async () => {
  const { state, start } = browsers(async () => {
    throw new Error("Nothing in view");
  });
  const renderer = createRenderer({ start });
  await assert.rejects(renderer.playground(look), /Nothing in view/);
  assert.equal(state.started, 1);
  await renderer.close();

  let starts = 0;
  const later = createRenderer({
    start: async () => {
      if (++starts === 1) throw new Error("No browser yet");
      return browsers(async () => ({ result: "drawn" })).start();
    },
  });
  await assert.rejects(later.playground(look), /No browser yet/);
  assert.equal(await later.playground(look), "drawn");
  await later.close();
});

test("a cancelled call ends at once, also while the browser starts, which the next call uses", async () => {
  const { state, start } = browsers(async () => ({ result: "drawn" }), { startMs: 200 });
  const renderer = createRenderer({ start });
  const cancel = new AbortController();
  const call = renderer.playground(look, cancel.signal);
  setTimeout(() => cancel.abort(new Error("Cancelled")), 20);
  await assert.rejects(call, /Cancelled/);
  assert.equal(state.started, 0);
  assert.equal(await renderer.playground(look), "drawn");
  assert.equal(state.started, 1);
  await renderer.close();
});

test("closing while the browser starts leaves none open", async () => {
  const { state, start } = browsers(async () => ({ result: "drawn" }), { startMs: 50 });
  const renderer = createRenderer({ start });
  const call = renderer.playground(look).catch(() => undefined);
  await delay(10);
  await renderer.close();
  await call;
  assert.equal(state.open, 0);
});

test("an open studio draws the packs of its own library, and no other", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit studio "));
  const own = path.join(folder, "my packs");
  const server = http.createServer((request, response) =>
    response.end(
      JSON.stringify(
        request.url === "/library" ? { library: own } : { ok: true, result: "from the studio" },
      ),
    ),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const { port } = server.address() as { port: number };
  fs.writeFileSync(path.join(folder, "ports.json"), JSON.stringify({ playground: port }));
  fs.writeFileSync(path.join(folder, "eve-token"), "a".repeat(64));

  const { state, start } = browsers(async () => ({ result: "headless" }));
  const beside = createRenderer({ studio: () => openStudio(own, folder), start });
  assert.equal(await beside.playground(look), "from the studio");
  assert.equal(state.started, 0);

  const elsewhere = createRenderer({ studio: () => openStudio(`${folder}/other`, folder), start });
  assert.equal(await elsewhere.playground(look), "headless");
  await Promise.all([beside.close(), elsewhere.close()]);

  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await openStudio(own, folder), undefined);
});

test("without a browser, the error says what to install", async (t) => {
  const { CATKIT_BROWSER } = process.env;
  t.after(() => {
    if (CATKIT_BROWSER === undefined) delete process.env.CATKIT_BROWSER;
    else process.env.CATKIT_BROWSER = CATKIT_BROWSER;
  });
  process.env.CATKIT_BROWSER = path.join(os.tmpdir(), "no-such-browser");
  const renderer = createRenderer();
  const error = await renderer.playground(look).then(
    () => assert.fail("It drew"),
    (cause: unknown) => errorInfo(cause),
  );
  await renderer.close();
  assert.equal(error.code, "renderer_unavailable");
  // In a checkout the page may not be built either, and that comes first.
  assert.match(error.next!, /CATKIT_BROWSER|build:page/);
});
