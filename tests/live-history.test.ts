import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  KERNEL_PIXEL_BUDGET,
  LIGHT_MAX,
  MOVING_HISTORY,
  STILL_PREFIX,
  accumulate,
  chooseKernelScale,
  displayBlend,
  finiteLight,
  historyCoordinate,
  sameSurface,
  specularHistory,
  stillMeanShare,
} from "../src/renderer/viewport-live-history.ts";

const near = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} is not within ${tolerance} of ${expected}`,
  );

test("the kernel traces every pixel of a small viewport and one in four of a large one", () => {
  // A small viewport, CatKit's default one, 720p and 1080p.
  assert.equal(chooseKernelScale(640, 480), 1);
  assert.equal(chooseKernelScale(796, 586), 0.5);
  assert.equal(chooseKernelScale(1280, 720), 0.5);
  assert.equal(chooseKernelScale(1920, 1080), 0.5);
  assert.equal(chooseKernelScale(KERNEL_PIXEL_BUDGET, 1), 1);
  assert.equal(chooseKernelScale(KERNEL_PIXEL_BUDGET + 1, 1), 0.5);
});

test("smooth surfaces keep less specular history while moving", () => {
  assert.equal(specularHistory(0), 4);
  near(specularHistory(0.2), 18);
  assert.equal(specularHistory(0.4), MOVING_HISTORY);
  assert.equal(specularHistory(1), MOVING_HISTORY);
});

/** A camera's projection × view, and the world point at a full-resolution pixel coordinate. */
function view(position: [number, number, number], width: number, height: number) {
  const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 100);
  camera.position.set(...position);
  camera.lookAt(0, 0, -10);
  camera.updateMatrixWorld();
  const viewProjection = new THREE.Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  );
  const at = (x: number, y: number, depth: number): [number, number, number] => {
    const ndc = new THREE.Vector3((x / width) * 2 - 1, 1 - (y / height) * 2, 0.5).unproject(camera);
    const direction = ndc.sub(camera.position).normalize();
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const point = camera.position
      .clone()
      .add(direction.multiplyScalar(depth / direction.dot(forward)));
    return [point.x, point.y, point.z];
  };
  return { viewProjection: viewProjection.elements, at };
}

test("an unmoved camera reprojects each block's centre onto its own history texel", () => {
  const { viewProjection, at } = view([0, 1, 0], 64, 36);
  // Pixel 10, 7 at stride 1: its centre is 10.5, 7.5.
  const [x, y] = historyCoordinate(at(10.5, 7.5, 5), viewProjection, [64, 36], 1)!;
  near(x, 10, 1e-4);
  near(y, 7, 1e-4);
  // Kernel pixel 5, 3 at stride 2 stands for pixels 10–11, 6–7: its centre is 12, 8 × ½.
  const [bx, by] = historyCoordinate(at(11, 7, 5), viewProjection, [64, 36], 2)!;
  near(bx, 5, 1e-4);
  near(by, 3, 1e-4);
});

test("a camera that moved finds a point where the last frame saw it", () => {
  const before = view([0, 1, 0], 64, 36);
  const after = view([0.2, 1, 0], 64, 36);
  // The point at pixel 30.5, 18.5 now was further right before the camera moved right.
  const point = after.at(30.5, 18.5, 8);
  const [x] = historyCoordinate(point, before.viewProjection, [64, 36], 1)!;
  assert.ok(x > 30, `${x} should be right of 30`);
  assert.equal(historyCoordinate([0, 1, 5], before.viewProjection, [64, 36], 1), null);
});

test("history counts as the same surface on its plane and facing its way", () => {
  const current = { position: [0, 0, -5], normal: [0, 1, 0], viewDepth: -5 };
  const footprint = 0.01;
  // Far along the same plane: plane distance 0.
  assert.ok(sameSurface(current, { position: [3, 0, -9], normal: [0, 1, 0] }, footprint));
  // A step up of 0.2 world units, 0.01 × 5 + 2 × 0.01 = 0.07 allowed.
  assert.ok(!sameSurface(current, { position: [0.01, 0.2, -5], normal: [0, 1, 0] }, footprint));
  assert.ok(sameSurface(current, { position: [0.01, 0.06, -5], normal: [0, 1, 0] }, footprint));
  // Tilted 30°: cos 0.87 < 0.9.
  const tilted = [Math.sin(Math.PI / 6), Math.cos(Math.PI / 6), 0];
  assert.ok(!sameSurface(current, { position: [0, 0, -5], normal: tilted }, footprint));
});

test("moving caps the history; still adds to all of it, after a short prefix", () => {
  const moving = { still: false, carry: Infinity, cap: MOVING_HISTORY };
  assert.deepEqual(accumulate(0, moving), { count: 1, alpha: 1 });
  assert.equal(accumulate(31, moving).count, MOVING_HISTORY);
  assert.equal(accumulate(500, moving).count, MOVING_HISTORY);
  // The first still frame keeps STILL_PREFIX frames of the moving history.
  assert.equal(accumulate(32, { still: true, carry: STILL_PREFIX, cap: MOVING_HISTORY }).count, 5);
  assert.equal(accumulate(300, { still: true, carry: Infinity, cap: MOVING_HISTORY }).count, 301);
  // A capture starts over.
  assert.deepEqual(accumulate(300, { still: true, carry: 0, cap: MOVING_HISTORY }), {
    count: 1,
    alpha: 1,
  });
});

test("a still view shows the filtered image first and the plain mean once finished", () => {
  assert.equal(stillMeanShare(0, 256), 0);
  near(stillMeanShare(128, 256), 0.25);
  assert.equal(stillMeanShare(256, 256), 1);
  assert.equal(stillMeanShare(400, 256), 1);
});

test("light is stored finite: NaN as 0, anything past half float's range as the maximum", () => {
  assert.equal(finiteLight(Number.NaN), 0);
  assert.equal(finiteLight(Number.POSITIVE_INFINITY), LIGHT_MAX);
  assert.equal(finiteLight(Number.NEGATIVE_INFINITY), 0);
  assert.equal(finiteLight(-1), 0);
  assert.equal(finiteLight(70_000), LIGHT_MAX);
  assert.equal(finiteLight(8_800), 8_800);
  assert.ok(LIGHT_MAX < 65_504, "fits a half float");
  // Its square, the moments' value, fits a float but not a half float: they are float.
  assert.ok(LIGHT_MAX ** 2 < 3.4e38 && 256 ** 2 > 65_504);
});

test("the display takes one image alone at either end, so the other's NaN never shows", () => {
  // mix(a, b, 1) is a·0 + b, which is NaN for a NaN `a`; the blend picks instead.
  assert.equal(displayBlend(Number.NaN, 3, 1), 3);
  assert.equal(displayBlend(2, Number.NaN, 0), 2);
  assert.equal(displayBlend(2, 4, 0.5), 3);
});
