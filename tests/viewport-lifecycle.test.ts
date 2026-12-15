import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  IndirectStorageBufferAttribute,
  StorageBufferAttribute,
  WebGPURenderer,
} from "three/webgpu";
import {
  assertDevice,
  deviceLost,
  releaseStorageOnDispose,
  startRenderer,
  watchDeviceLoss,
} from "../src/renderer/viewport-renderer.ts";
import { createCaptureGate, withViewportSize } from "../src/renderer/viewport-capture.ts";
import { createTraceProgress } from "../src/renderer/viewport-progress.ts";
import { createViewportAgent } from "../src/renderer/viewport-agent.ts";
import { playgroundTimeoutMs } from "../src/shared/playground-agent.ts";
import type { Pack, PlaygroundScene } from "../src/shared/pack.ts";
import type { createViewportNavigation } from "../src/renderer/viewport-navigation.ts";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fakeRenderer(init: Promise<void>) {
  const renderer = { disposed: 0, init: () => init, dispose: async () => void renderer.disposed++ };
  return renderer;
}

test("a renderer that can't start rejects ready and shows why", async () => {
  const errors: string[] = [];
  const started = startRenderer(
    fakeRenderer(Promise.reject(new Error("no adapter"))) as never,
    () => () => {},
    (message) => errors.push(message),
  );
  await assert.rejects(started.ready, /The 3D view could not start: no adapter/);
  assert.deepEqual(errors, ["The 3D view could not start: no adapter"]);
});

test("a view that throws while starting rejects ready instead of hanging", async () => {
  const errors: string[] = [];
  const started = startRenderer(
    fakeRenderer(Promise.resolve()) as never,
    () => {
      throw new Error("shader failed");
    },
    (message) => errors.push(message),
  );
  await assert.rejects(started.ready, /could not start: shader failed/);
  assert.equal(errors.length, 1);
  assert.equal(started.started(), false);
});

test("closing a view mid-start rejects ready, never starts it and frees the device", async () => {
  const init = deferred();
  const renderer = fakeRenderer(init.promise);
  let starts = 0;
  const errors: string[] = [];
  const started = startRenderer(
    renderer as never,
    () => {
      starts++;
      return () => {};
    },
    (message) => errors.push(message),
  );
  started.dispose();
  init.resolve();
  await assert.rejects(started.ready, /closed before it started/);
  assert.equal(starts, 0);
  assert.equal(renderer.disposed, 1, "the device it got late is released");
  assert.deepEqual(errors, [], "closing is not an error to show");
});

test("a started view stops once, on dispose", async () => {
  let stops = 0;
  const started = startRenderer(
    fakeRenderer(Promise.resolve()) as never,
    () => () => void stops++,
    () => {},
  );
  await started.ready;
  assert.equal(started.started(), true);
  started.dispose();
  started.dispose();
  assert.equal(stops, 1);
});

test("a lost GPU device is reported once and refuses further pictures", () => {
  const logged: unknown[] = [];
  const renderer = {
    _isDeviceLost: false,
    onDeviceLost(info: unknown) {
      logged.push(info);
    },
  };
  const losses: string[] = [];
  watchDeviceLoss(renderer as never, (info) => losses.push(info.message));
  assert.equal(deviceLost(renderer as never), false);
  assert.doesNotThrow(() => assertDevice(renderer as never));
  renderer.onDeviceLost({ api: "WebGPU", message: "driver reset" });
  assert.equal(logged.length, 1, "three's own handling still runs");
  assert.deepEqual(losses, ["driver reset"]);
  assert.equal(deviceLost(renderer as never), true);
  assert.throws(() => assertDevice(renderer as never), /GPU was reset/);
});

test("overlapping captures run one at a time and pause the viewport's frames", async () => {
  const events: string[] = [];
  const gate = createCaptureGate({
    pause: () => events.push("pause"),
    resume: () => events.push("resume"),
  });
  const first = deferred();
  const a = gate.run(async () => {
    events.push("a start");
    await first.promise;
    events.push("a end");
    return "a";
  });
  const b = gate.run(async () => {
    events.push("b start");
    return "b";
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(events, ["pause", "a start"], "the second waits for the first");
  first.resolve();
  assert.deepEqual(await Promise.all([a, b]), ["a", "b"]);
  assert.deepEqual(events, ["pause", "a start", "a end", "resume", "pause", "b start", "resume"]);
  // A failed capture doesn't block the next.
  await assert.rejects(
    gate.run(async () => Promise.reject(new Error("GPU lost"))),
    /GPU lost/,
  );
  assert.equal(await gate.run(async () => "c"), "c");
});

test("a real resize during a capture is applied after the capture restores its size", async () => {
  // The canvas and camera, as viewport.tsx resizes them.
  const size = new THREE.Vector2(800, 600);
  let ratio = 1;
  const renderer = {
    getSize: (target: THREE.Vector2) => target.copy(size),
    getPixelRatio: () => ratio,
    setPixelRatio: (value: number) => void (ratio = value),
    setSize: (width: number, height: number) => void size.set(width, height),
  };
  const navigation = { resize() {} };
  const gate = createCaptureGate({ pause() {}, resume() {} });
  const resize = (width: number, height: number) =>
    gate.whenIdle(() => renderer.setSize(width, height));
  const converging = deferred();
  const capture = gate.run(async () => {
    await converging.promise;
    return withViewportSize(renderer, navigation, 1920, 1080, () => size.toArray());
  });
  await new Promise((resolve) => setTimeout(resolve, 1));
  resize(1024, 700); // The window changed while the tracer was gathering samples.
  resize(1100, 720); // The latest size wins.
  assert.deepEqual(size.toArray(), [800, 600], "held while the capture runs");
  converging.resolve();
  assert.deepEqual(await capture, [1920, 1080]);
  assert.deepEqual(size.toArray(), [1100, 720], "applied after the capture's own restore");
  resize(900, 500);
  assert.deepEqual(size.toArray(), [900, 500], "no capture: applied at once");
});

test("time hidden doesn't count against the trace limit", () => {
  const progress = createTraceProgress(256, 12_000);
  progress.reset(0);
  progress.pause(5_000);
  assert.equal(progress.done(60_000), false, "a minute hidden");
  progress.resume(60_000);
  assert.equal(progress.done(66_000), false, "11 s of tracing in all");
  assert.equal(progress.done(67_000), true);
  // Restarting while hidden starts the clock when it's shown again.
  progress.pause(70_000);
  progress.reset(80_000);
  assert.equal(progress.done(200_000), false);
  progress.resume(200_000);
  assert.equal(progress.done(211_000), false);
  assert.equal(progress.done(212_000), true);
});

test("agent captures stop gathering samples in time to reply before the bridge gives up", async () => {
  const pack = { id: "pack", models: [], captures: [] } as unknown as Pack;
  const scene = { id: "scene", objects: [], camera: [0, 1, 4] } as unknown as PlaygroundScene;
  const budgets: Array<{ deadline?: number; signal?: AbortSignal }> = [];
  const agent = createViewportAgent({
    renderer: {
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(640, 480),
      getSize: (target: THREE.Vector2) => target.set(640, 480),
    },
    navigation: {
      getCamera: () => ({
        position: [0, 1, 4],
        target: [0, 0, 0],
        projection: "perspective",
        fov: 36,
      }),
    } as unknown as ReturnType<typeof createViewportNavigation>,
    state: () => ({ pack, scene, mode: "playground" }),
    objects: () => new Map(),
    selected: () => [],
    pending: () => false,
    animating: () => false,
    busy: () => false,
    disposed: () => false,
    errors: () => new Map(),
    capture: async (_width, _height, budget) => {
      budgets.push(budget ?? {});
      return "pixels";
    },
    draw() {},
    animateCamera: async () => {},
  });
  const controller = new AbortController();
  const requested = performance.now();
  const deadline = requested + 10_000;
  await agent(
    pack.id,
    scene.id,
    { type: "capture", width: 64, height: 64 },
    controller.signal,
    deadline,
  );
  assert.equal(budgets[0]!.signal, controller.signal, "a cancelled request stops the capture");
  assert.ok(budgets[0]!.deadline! <= deadline - 2000, "time is left to draw and reply");
  // Without a request deadline, the bridge's own timeout bounds it.
  await agent(pack.id, scene.id, { type: "inspect" });
  assert.ok(budgets[1]!.deadline! < performance.now() + playgroundTimeoutMs);
});

test("disposing a storage attribute destroys its GPU buffer at once", () => {
  // Three's own renderer, so a renamed backend method or attribute store fails here.
  const canvas = { style: {}, addEventListener() {}, removeEventListener() {} } as never;
  const renderer = new WebGPURenderer({ canvas });
  const backend = renderer.backend as unknown as Record<string, (attribute: unknown) => void>;
  const created: unknown[] = [];
  const destroyed: unknown[] = [];
  backend.createStorageAttribute = (attribute) => void created.push(attribute);
  backend.createIndirectStorageAttribute = (attribute) => void created.push(attribute);
  assert.ok("_attributes" in renderer, "three keeps its attribute store where the release expects");
  releaseStorageOnDispose(renderer);
  // `init` creates the store; the release must find it then.
  Object.assign(renderer, {
    _attributes: { delete: (attribute: unknown) => destroyed.push(attribute) },
  });

  // A ray pool reallocated per capture, as the path tracer does.
  for (let capture = 0; capture < 3; capture++) {
    const pool = [
      new StorageBufferAttribute(new Float32Array(64), 4),
      new IndirectStorageBufferAttribute(new Uint32Array(3), 1),
    ];
    backend.createStorageAttribute!(pool[0]);
    backend.createIndirectStorageAttribute!(pool[1]);
    for (const attribute of pool) attribute.dispose();
  }
  assert.equal(created.length, 6);
  assert.deepEqual(destroyed, created, "every buffer created is destroyed with its attribute");

  // A second dispose, or one after the attribute was released, destroys nothing more.
  (created[0] as THREE.BufferAttribute).dispose();
  assert.equal(destroyed.length, 6);
});

test("the WebGL 2 fallback, which has no indirect storage buffers, still starts", () => {
  const canvas = { style: {}, addEventListener() {}, removeEventListener() {} } as never;
  const renderer = new WebGPURenderer({ canvas });
  const backend = renderer.backend as unknown as Record<string, unknown>;
  backend.createStorageAttribute = () => {};
  backend.createIndirectStorageAttribute = undefined;
  assert.doesNotThrow(() => releaseStorageOnDispose(renderer));
  assert.equal(backend.createIndirectStorageAttribute, undefined);
});
