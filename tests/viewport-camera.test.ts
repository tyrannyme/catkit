import assert from "node:assert/strict";
import { test } from "node:test";
import { interpolateCamera } from "../src/renderer/viewport-camera.ts";
import { cameraFocusDistance } from "../src/shared/camera-focus.ts";
import type { PlaygroundCamera } from "../src/shared/playground-agent.ts";

const from: PlaygroundCamera = {
  position: [0, 2, 8],
  target: [0, 2, 0],
  projection: "perspective",
  fov: 36,
  viewHeight: 5,
};
const to: PlaygroundCamera = {
  position: [4, 4, -8],
  target: [4, 4, 0],
  projection: "orthographic",
  fov: 50,
  viewHeight: 9,
};

test("focus uses camera-axis depth for off-center subjects in either projection", () => {
  for (const projection of ["perspective", "orthographic"] as const) {
    assert.equal(
      cameraFocusDistance(
        { ...from, projection },
        {
          min: [19, 1, -1],
          max: [21, 3, 1],
        },
      ),
      8,
    );
    assert.throws(
      () =>
        cameraFocusDistance(
          { ...from, projection },
          {
            min: [0, 1, 9],
            max: [1, 3, 10],
          },
        ),
      /in front/,
    );
  }
});

test("camera movement preserves exact endpoints and interpolates target and lens", () => {
  assert.deepEqual(interpolateCamera(from, to, 0), { ...from, projection: to.projection });
  assert.deepEqual(interpolateCamera(from, to, 1), to);
  const middle = interpolateCamera(from, to, 0.5);
  assert.deepEqual(middle.target, [2, 3, 0]);
  assert.equal(middle.projection, "orthographic");
  assert.equal(middle.fov, 43);
  assert.equal(middle.viewHeight, 7);
});

test("opposite views travel around the target instead of passing through it", () => {
  for (const progress of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    const camera = interpolateCamera(from, to, progress);
    const distance = Math.hypot(
      ...camera.position.map((value, axis) => value - camera.target[axis]!),
    );
    assert.ok(
      Math.abs(distance - 8) < 0.000001,
      "camera maintains its distance from the interpolated target",
    );
    assert.ok(camera.position.every(Number.isFinite));
  }
});
