import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createViewportAgent, groundSceneFromInspection } from "../src/renderer/viewport-agent.ts";
import { createViewportRenderScheduler } from "../src/renderer/viewport-render-scheduler.ts";
import type { Pack, PlaygroundScene } from "../src/shared/pack.ts";
import type { createViewportNavigation } from "../src/renderer/viewport-navigation.ts";

/**
 * The playground's "did not finish loading and settling in time": its
 * motions (environment, camera, an object's pop-in) can stay listed for minutes with
 * nothing loading. Motions advance only in animation frames, and a window the
 * compositor isn't drawing gets none while it still counts as visible.
 */
function stalledViewport(flush: boolean) {
  const scene = { id: "scene", objects: [] } as unknown as PlaygroundScene;
  const pack = { id: "pack", models: [], captures: [] } as unknown as Pack;
  const motions = new Set(["environment", "camera"]);
  const scheduler = createViewportRenderScheduler(
    () => motions.clear(),
    () => (motions.size ? "motion" : "idle"),
    {
      now: () => performance.now(),
      // Frames are asked for and never come.
      requestFrame: () => 1,
      cancelFrame: () => {},
      setTimer: (callback, delay) => setTimeout(callback, delay) as unknown as number,
      clearTimer: (id) => clearTimeout(id),
    },
  );
  scheduler.invalidate();
  const agent = createViewportAgent({
    renderer: {
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(64, 64),
      getSize: (target: THREE.Vector2) => target.set(64, 64),
    },
    navigation: {
      getCamera: () => ({
        position: [0, 2, 8],
        target: [0, 0, 0],
        projection: "perspective",
        fov: 36,
      }),
    } as unknown as ReturnType<typeof createViewportNavigation>,
    state: () => ({ pack, scene, mode: "playground" }),
    objects: () => new Map(),
    selected: () => [],
    pending: () => false,
    animating: () => motions.size > 0,
    readiness: () => ({ pending: [], motions: [...motions], visible: true }),
    busy: () => false,
    disposed: () => false,
    ...(flush ? { flush: () => void scheduler.flush(performance.now()) } : {}),
    errors: () => new Map(),
    capture: async () => "pixels",
    draw: () => {},
    animateCamera: async () => {},
  });
  return { agent, pack, scene, scheduler };
}

test("without frames, the old wait never settles", async () => {
  const { agent, pack, scene, scheduler } = stalledViewport(false);
  await assert.rejects(
    agent(pack.id, scene.id, { type: "inspect" }, undefined, performance.now() + 2600),
    /did not finish loading and settling in time\. .*motions=environment,camera visible=true/,
  );
  scheduler.dispose();
});

test("without frames, the agent draws the held frame and the motions finish", async () => {
  const { agent, pack, scene, scheduler } = stalledViewport(true);
  const started = performance.now();
  const result = await agent(pack.id, scene.id, { type: "inspect" }, undefined, started + 5000);
  assert.equal(result.sceneId, scene.id);
  assert.ok(performance.now() - started < 1500);
  scheduler.dispose();
});

test("the wait follows scene and model changes without comparing the scene each tick", async () => {
  const model = (path: string) => ({
    id: "rock",
    selectedRevisionId: "r",
    revisions: [{ id: "r", path }],
  });
  const object = { id: "a", modelId: "rock", position: [0, 0, 0] };
  let scene = { id: "scene", objects: [object] } as unknown as PlaygroundScene;
  let pack = { id: "pack", models: [model("rock-1.glb")], captures: [] } as unknown as Pack;
  let loaded = "";
  let ticks = 0;
  const onTick: Array<() => void> = [];
  const agent = createViewportAgent({
    renderer: {
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(64, 64),
      getSize: (target: THREE.Vector2) => target.set(64, 64),
    },
    navigation: {
      getCamera: () => ({ position: [0, 2, 8], target: [0, 0, 0], projection: "perspective" }),
    } as unknown as ReturnType<typeof createViewportNavigation>,
    state: () => ({ pack, scene, mode: "playground" }),
    objects: () => new Map([["a", { root: new THREE.Group(), key: loaded }]]),
    selected: () => [],
    flush: () => onTick[ticks++]?.(),
    // Loading reports idle on tick two while the old revision is still displayed.
    pending: () => ticks === 1,
    animating: () => false,
    busy: () => false,
    disposed: () => false,
    errors: () => new Map(),
    capture: async () => "pixels",
    draw: () => {},
    animateCamera: async () => {},
  });
  // A new scene object with the same contents is no change; a newly selected version
  // is waited for until it has loaded.
  onTick.push(
    () => (scene = structuredClone(scene)),
    () => (pack = { ...pack, models: [model("rock-2.glb")] } as unknown as Pack),
    () => (loaded = "copy:rock-2.glb"),
    () => (loaded = "pack:rock-2.glb"),
  );
  loaded = "pack:rock-1.glb";
  const inspect = () =>
    agent("pack", "scene", { type: "inspect" }, undefined, performance.now() + 3000);
  assert.equal((await inspect()).sceneId, "scene");
  assert.equal(loaded, "pack:rock-2.glb");
  assert.equal(ticks, 4);
  onTick.length = ticks = 0;
  onTick.push(() => {
    scene = structuredClone(scene);
    (scene.objects[0] as { position: number[] }).position = [1, 0, 0];
  });
  await assert.rejects(inspect(), /playground changed/);
});

function interactiveViewport() {
  const object = { id: "a", modelId: "rock", position: [0, 0, 0] };
  const scene = { id: "scene", objects: [object] } as unknown as PlaygroundScene;
  const model = {
    id: "rock",
    selectedRevisionId: "one",
    revisions: [{ id: "one", path: "rock.glb" }],
  };
  const pack = { id: "pack", models: [model], captures: [] } as unknown as Pack;
  const camera = { position: [0, 2, 8], target: [0, 0, 0], projection: "perspective", fov: 36 };
  const root = new THREE.Group();
  const viewport: Parameters<typeof createViewportAgent>[0] = {
    renderer: {
      getDrawingBufferSize: (v: THREE.Vector2) => v.set(64, 64),
      getSize: (v: THREE.Vector2) => v.set(64, 64),
    },
    navigation: { getCamera: () => camera, setCamera: () => {} } as unknown as ReturnType<
      typeof createViewportNavigation
    >,
    state: () => ({ pack, scene, mode: "playground" }),
    objects: () => new Map([["a", { root, key: "pack:rock.glb" }]]),
    selected: () => [],
    pending: () => false,
    animating: () => false,
    busy: () => false,
    disposed: () => false,
    errors: () => new Map(),
    capture: async () => "pixels",
    draw: () => {},
    animateCamera: async () => {},
  };
  return { agent: createViewportAgent(viewport), viewport, scene, camera, model, root };
}

test(
  "an agent camera move flushes held frames until the animation completes",
  { timeout: 2000 },
  async () => {
    const { agent, viewport } = interactiveViewport();
    let advance: (() => void) | undefined;
    viewport.animateCamera = () =>
      new Promise((resolve) => {
        advance = resolve;
      });
    viewport.flush = () => advance?.();
    const result = await agent("pack", "scene", { type: "camera", position: [0, 1, 2] });
    assert.equal(result.base64, "pixels");
  },
);

for (const reason of ["closed", "deadline", "abort"]) {
  test(`a camera move stops when the viewport reports ${reason}`, { timeout: 2000 }, async () => {
    const { agent, viewport } = interactiveViewport();
    const controller = new AbortController();
    let moving = false;
    viewport.animateCamera = () =>
      new Promise(() => {
        moving = true;
        if (reason === "abort") controller.abort(new Error("cancelled"));
      });
    viewport.disposed = () => moving && reason === "closed";
    await assert.rejects(
      agent("pack", "scene", { type: "camera" }, controller.signal, performance.now() + 150),
      reason === "closed" ? /closed/ : reason === "deadline" ? /time/ : /cancelled/,
    );
  });
}

for (const changed of ["scene", "camera", "revision"]) {
  test(`capture discards pixels when the ${changed} changes during rendering`, async () => {
    const { agent, viewport, scene, camera, model } = interactiveViewport();
    viewport.capture = async () => {
      if (changed === "scene") scene.objects[0]!.position[0] = 5;
      if (changed === "camera") camera.position[0] = 5;
      if (changed === "revision") model.selectedRevisionId = "two";
      return "old pixels";
    };
    await assert.rejects(
      agent("pack", "scene", { type: "capture", width: 64, height: 64 }),
      /changed/,
    );
  });
}

test("grounding uses rotated vertices and ignores bounds-only batching proxies", async () => {
  const { agent, root } = interactiveViewport();
  root.rotation.z = Math.PI / 4;
  const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(1));
  // Instancing hides the source mesh but keeps it in the placed object's hierarchy.
  mesh.visible = false;
  root.add(mesh);
  const inspect = () => agent("pack", "scene", { type: "inspect" });
  const check = async () => {
    const result = await inspect();
    const grounded = groundSceneFromInspection(result);
    assert.ok(
      Math.abs(grounded.objects[0]!.position[1] - result.objects[0]!.groundHeight! - Math.SQRT1_2) <
        1e-6,
    );
  };
  await check();
  const proxy = new THREE.Mesh(new THREE.BufferGeometry());
  proxy.geometry.boundingBox = new THREE.Box3(
    new THREE.Vector3(-4, -4, -4),
    new THREE.Vector3(4, 4, 4),
  );
  proxy.visible = false;
  root.add(proxy);
  await check();
});
