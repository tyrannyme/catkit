import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three/webgpu";
import type { PlaygroundScene } from "../src/shared/pack.ts";
import { defaultParticleEmitter } from "../src/shared/scene-particles.ts";
import { createViewportFrame } from "../src/renderer/viewport-frame.ts";
import { createViewportPostprocessing } from "../src/renderer/viewport-postprocessing.ts";
import { createViewportPathTracing } from "../src/renderer/viewport-path-tracing.ts";
import { createViewportParticles } from "../src/renderer/viewport-particles.ts";
import { createViewportAssetInstancing } from "../src/renderer/viewport-asset-instancing.ts";
import { createLevelSelector } from "../src/renderer/viewport-mesh-optimizer.ts";
import { createViewportRenderScheduler } from "../src/renderer/viewport-render-scheduler.ts";

// SMAA builds its lookup textures from images; nothing is drawn here, so any image will do.
(globalThis as { Image?: unknown }).Image ??= class {
  onload: (() => void) | null = null;
  src = "";
};

/** A renderer that builds every pass and draws nothing: the frame logic runs for real. */
function stubRenderer() {
  const renderer = {
    renders: 0,
    toneMapping: THREE.NeutralToneMapping,
    outputColorSpace: THREE.SRGBColorSpace,
    toneMappingExposure: 1,
    autoClear: true,
    xr: { enabled: false },
    backend: {},
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(64, 48),
    setRenderTarget() {},
    getRenderTarget: () => null,
    render() {
      renderer.renders++;
    },
    compileAsync: async () => {},
  };
  return renderer;
}

/** Frames and timers on simulated time, at 60 display frames a second. */
function simulatedClock() {
  let now = 0;
  let nextId = 1;
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, { due: number; callback: () => void }>();
  return {
    frames,
    requestFrame(callback: FrameRequestCallback) {
      frames.set(nextId, callback);
      return nextId++;
    },
    cancelFrame: (id: number) => frames.delete(id),
    setTimer(callback: () => void, delay: number) {
      timers.set(nextId, { due: now + delay, callback });
      return nextId++;
    },
    clearTimer: (id: number) => timers.delete(id),
    /** Run for `ms`; returns how many frames were drawn. */
    run(ms: number) {
      let drawn = 0;
      for (const end = now + ms; now < end; now += 1000 / 60) {
        for (const [id, timer] of timers)
          if (timer.due <= now) {
            timers.delete(id);
            timer.callback();
          }
        const pending = [...frames.values()];
        frames.clear();
        for (const callback of pending) {
          callback(now);
          drawn++;
        }
      }
      return drawn;
    },
  };
}

const scene: PlaygroundScene = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Frame",
  objects: [],
  ground: "plain",
  background: "cream",
  lighting: "studio",
  camera: [4, 3, 5],
};

/** The viewport's frame as viewport.tsx wires it, around a stub renderer. */
function viewportFrame(options: { particles?: boolean } = {}) {
  const renderer = stubRenderer();
  const world = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 64 / 48, 0.1, 100);
  camera.position.set(4, 3, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const tracing = createViewportPathTracing(renderer as never, world, {
    roots: () => [],
    standIns: () => [],
    backdrop: () => [],
    lighting: () => {
      throw new Error("raster only");
    },
  });
  const postprocessing = createViewportPostprocessing(renderer as never, world, tracing);
  const particles = createViewportParticles(world);
  if (options.particles)
    particles.update(
      { ...scene, particles: [defaultParticleEmitter("fireflies", scene.id)] },
      "playground",
    );
  const gizmo = new THREE.Object3D();
  let gizmoUpdates = 0;
  gizmo.updateMatrixWorld = function (force?: boolean) {
    gizmoUpdates++;
    THREE.Object3D.prototype.updateMatrixWorld.call(this, force);
  };
  let attached = false;
  const frame = createViewportFrame({
    renderer,
    world,
    camera: () => camera,
    postprocessing,
    levels: createLevelSelector(),
    instancing: createViewportAssetInstancing(world),
    assetRoots: () => [],
    particles,
    environment: { followCamera() {} },
    gizmo: () => (attached ? gizmo : null),
    reduceMotion: () => false,
    time: () => 0,
  });
  const clock = simulatedClock();
  let draws = 0;
  const scheduler = createViewportRenderScheduler(
    () => {
      draws++;
      frame.draw();
    },
    () => frame.activity({ motions: 0, clipPlaying: false, tracing: tracing.active() }),
    clock,
  );
  return {
    frame,
    world,
    clock,
    scheduler,
    camera,
    draws: () => draws,
    gizmoUpdates: () => gizmoUpdates,
    attach: (value: boolean) => (attached = value),
    dispose() {
      scheduler.dispose();
      particles.dispose();
      postprocessing.dispose();
    },
  };
}

test("a still scene draws its anti-aliasing frames once, then requests no frames", () => {
  const view = viewportFrame();
  view.scheduler.invalidate();
  assert.equal(view.clock.run(5_000), 16, "one frame per jittered sample");
  assert.equal(view.clock.frames.size, 0);
  assert.equal(view.clock.run(60_000), 0, "a minute idle draws nothing");
  // A camera nudge redraws: a new view starts a new average, then it settles again.
  view.camera.position.x += 0.5;
  view.camera.updateMatrixWorld();
  view.scheduler.invalidate();
  assert.equal(view.clock.run(5_000), 16);
  assert.equal(view.clock.run(60_000), 0);
  view.dispose();
});

test("moving particles draw at the particle pace, not every display frame", () => {
  const view = viewportFrame({ particles: true });
  view.scheduler.invalidate();
  const drawn = view.clock.run(10_000);
  // 33 ms pacing gives about 30 frames a second; every display frame would be 600.
  assert.ok(drawn >= 250 && drawn <= 320, `drew ${drawn} frames in 10 s`);
  view.dispose();
});

test("the gizmo follows the camera on frames where only the camera moved", () => {
  const view = viewportFrame();
  view.attach(true);
  view.scheduler.invalidate();
  view.clock.run(2_000);
  const before = view.gizmoUpdates();
  assert.ok(before > 0);
  // Orbiting changes no scene state, so world matrices stay as they were.
  assert.equal(view.frame.sceneChanged(), false);
  view.camera.position.y += 1;
  view.camera.updateMatrixWorld();
  view.scheduler.invalidate();
  view.clock.run(2_000);
  assert.ok(view.gizmoUpdates() > before, "the gizmo's matrices update with the camera");
  view.attach(false);
  const detached = view.gizmoUpdates();
  view.scheduler.invalidate();
  view.clock.run(2_000);
  assert.equal(view.gizmoUpdates(), detached, "a hidden gizmo is left alone");
  view.dispose();
});

test("a still poses skinned meshes between display frames, as each clip frame is drawn", () => {
  const view = viewportFrame();
  const root = new THREE.Bone();
  const arm = new THREE.Bone();
  arm.position.y = 1;
  root.add(arm);
  const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  mesh.add(root);
  mesh.bind(new THREE.Skeleton([root, arm]));
  view.world.add(mesh);
  view.frame.invalidateScene();
  view.frame.drawStill();
  // Three.js would pose the mesh again only on the next display frame; a still drawn
  // before then, with the arm turned, must show it turned.
  arm.rotation.z = Math.PI / 2;
  view.frame.invalidateScene();
  view.frame.drawStill();
  const matrix = new THREE.Matrix4().fromArray(mesh.skeleton.boneMatrices!, 16);
  const turned = new THREE.Quaternion().setFromRotationMatrix(matrix);
  assert.ok(Math.abs(turned.angleTo(new THREE.Quaternion()) - Math.PI / 2) < 1e-6);
  view.dispose();
});
