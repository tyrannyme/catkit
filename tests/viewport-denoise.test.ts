import assert from "node:assert/strict";
import { test } from "node:test";
import type * as THREE from "three/webgpu";
import { createViewportDenoiser } from "../src/renderer/viewport-denoise.ts";

const renderer = {} as THREE.WebGPURenderer;
const scene = {} as THREE.Scene;
const camera = {} as THREE.Camera;
const image = { width: 4, height: 4 } as THREE.Texture;
const source = { initUNetFromURL: () => Promise.reject(new Error("unused")), weightsUrl: "x.tza" };

/** Run `body` with console.error silenced, returning what it logged. */
async function quietly(body: () => Promise<void>): Promise<unknown[][]> {
  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    await body();
  } finally {
    console.error = original;
  }
  return logged;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a denoiser that can't load leaves the raw image showing", async () => {
  const denoiser = createViewportDenoiser(
    renderer,
    () => Promise.reject(new Error("weights missing")),
    () => {},
  );
  const logged = await quietly(async () => {
    denoiser.start(() => image, scene, camera);
    assert.equal(denoiser.busy(), true, "loading keeps the viewport drawing");
    await settle();
  });
  assert.equal(logged.length, 1);
  assert.equal(denoiser.busy(), false, "a failed denoiser stops the viewport drawing");
  assert.equal(denoiser.ready(), false);
  assert.equal(denoiser.settled(), true);
  assert.equal(denoiser.texture(), null);

  // It doesn't retry the same failing load on every frame, or after a reset.
  await quietly(async () => {
    denoiser.start(() => image, scene, camera);
    denoiser.reset();
    denoiser.start(() => image, scene, camera);
    await settle();
  });
  assert.equal(denoiser.busy(), false);
});

test("a pass that throws as it starts fails soft", async () => {
  // The fake renderer can't render the guide buffers, so the pass throws once it has loaded.
  const denoiser = createViewportDenoiser(
    renderer,
    () => Promise.resolve(source),
    () => {},
  );
  const logged = await quietly(async () => {
    denoiser.start(() => image, scene, camera);
    await settle();
  });
  assert.equal(logged.length, 1);
  assert.equal(denoiser.settled(), true);
  assert.equal(denoiser.texture(), null);
});

test("an image that changed while the weights loaded is not denoised", async () => {
  let loaded: (() => void) | undefined;
  let asked = 0;
  const denoiser = createViewportDenoiser(
    renderer,
    () =>
      new Promise((resolve) => {
        loaded = () => resolve(source);
      }),
    () => {},
  );
  denoiser.start(
    () => {
      asked++;
      return image;
    },
    scene,
    camera,
  );
  denoiser.reset();
  loaded?.();
  await settle();
  assert.equal(asked, 0, "the stale request never reads the image");
  assert.equal(denoiser.busy(), false);
  assert.equal(denoiser.settled(), false, "it is idle, ready for the next settled image");
});
