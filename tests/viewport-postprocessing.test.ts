import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { postprocessingSchema, resolvePostprocessing } from "../src/shared/scene-postprocessing.ts";
import {
  ACCUMULATION_SAMPLES,
  jitterOffset,
  occlusionScale,
} from "../src/renderer/viewport-postprocessing.ts";
import { withViewportSize, withViewportSizeAsync } from "../src/renderer/viewport-capture.ts";
import {
  ViewportDepthOfFieldPass,
  lensCircleOfConfusion,
} from "../src/renderer/viewport-depth-of-field.ts";

test("DOF keeps the focal plane sharp, separates near/far blur and preserves legacy scenes", () => {
  assert.equal(resolvePostprocessing().depthOfField, false);
  assert.equal(lensCircleOfConfusion(10, 10, 1), 0);
  assert.ok(lensCircleOfConfusion(5, 10, 0.35) < 0);
  assert.ok(lensCircleOfConfusion(20, 10, 0.35) > 0);
  assert.equal(lensCircleOfConfusion(100, 10, 0), 0);
  assert.equal(lensCircleOfConfusion(0.01, 10, 1), -1);
  assert.equal(lensCircleOfConfusion(500, 10, 1), 1);
  for (const invalid of [
    { focusDistance: 0 },
    { focusDistance: Infinity },
    { aperture: 1.1 },
    { maxBlur: 41 },
  ])
    assert.equal(postprocessingSchema.safeParse(invalid).success, false);
});

test("DOF radius scales with capture resolution and both camera projections update depth uniforms", () => {
  const camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.1, 200);
  const pass = new ViewportDepthOfFieldPass();
  const settings = resolvePostprocessing({
    enabled: true,
    depthOfField: true,
    focusDistance: 8,
    maxBlur: 20,
  });
  try {
    pass.setSize(1920, 1080);
    pass.configure(camera, settings);
    const { uniforms } = pass;
    const firstUv = uniforms.radiusUv.value.clone();
    assert.equal(pass.enabled, true);
    assert.equal(uniforms.maxRadius.value, 20);
    assert.equal(uniforms.perspective.value, 1);
    pass.setSize(3840, 2160);
    const ortho = new THREE.OrthographicCamera(-8, 8, 4.5, -4.5, 0.5, 100);
    pass.configure(ortho, settings);
    assert.equal(uniforms.maxRadius.value, 40);
    assert.deepEqual(uniforms.radiusUv.value, firstUv);
    assert.equal(uniforms.perspective.value, 0);
    assert.equal(uniforms.cameraNear.value, 0.5);
    assert.equal(uniforms.cameraFar.value, 100);
    assert.equal(uniforms.focusDistance.value, 8);
    assert.equal(pass.prefilterTarget.width, 1920);
    assert.equal(pass.prefilterTarget.height, 1080);
    assert.deepEqual(uniforms.texel.value.toArray(), [1 / 3840, 1 / 2160]);
    pass.configure(camera, { ...settings, aperture: 0 });
    assert.equal(pass.enabled, false);
  } finally {
    pass.dispose();
  }
});

test("older scenes keep effects disabled and explicit zero overrides survive", () => {
  assert.equal(resolvePostprocessing().enabled, false);
  const settings = resolvePostprocessing({
    enabled: true,
    bloomStrength: 0,
    ambientOcclusion: 0,
    vignette: 0,
    saturation: 0,
  });
  assert.equal(settings.enabled, true);
  assert.equal(settings.bloomStrength, 0);
  assert.equal(settings.ambientOcclusion, 0);
  assert.equal(settings.vignette, 0);
  assert.equal(settings.saturation, 0);
  assert.equal(settings.contrast, 1);
  for (const invalid of [
    { bloomStrength: Infinity },
    { aoRadius: 0 },
    { vignette: 2 },
    { enabled: "yes" },
    { unknown: 1 },
  ])
    assert.equal(postprocessingSchema.safeParse(invalid).success, false);
});

test("AO stays bounded at export resolution and runs at half resolution in the viewport", () => {
  assert.equal(occlusionScale(800, 600), 0.5);
  assert.equal(occlusionScale(2560, 1440), 0.5);
  assert.equal(Math.round(3840 * occlusionScale(3840, 2160)), 1280);
  assert.equal(Math.round(3840 * occlusionScale(2160, 3840)), 1280);
});

test("still views gather jittered samples that start at the pixel centre and stay inside it", () => {
  assert.deepEqual(jitterOffset(0), [0, 0]);
  const offsets = Array.from({ length: ACCUMULATION_SAMPLES }, (_, index) => jitterOffset(index));
  for (const [x, y] of offsets) {
    assert.ok(x >= -0.5 && x < 0.5);
    assert.ok(y >= -0.5 && y < 0.5);
  }
  assert.equal(new Set(offsets.map((offset) => offset.join())).size, ACCUMULATION_SAMPLES);
  // Halton points cover every quadrant of the pixel.
  for (const [sx, sy] of [
    [-1, -1],
    [-1, 1],
    [1, -1],
    [1, 1],
  ])
    assert.ok(offsets.some(([x, y]) => Math.sign(x) === sx && Math.sign(y) === sy));
});

test("sized captures restore DPR, canvas and camera after success and failure", async () => {
  const size = new THREE.Vector2(900, 600);
  let ratio = 2;
  const cameraSize = size.clone();
  const renderer = {
    getSize: (target: THREE.Vector2) => target.copy(size),
    getPixelRatio: () => ratio,
    setPixelRatio: (value: number) => {
      ratio = value;
    },
    setSize: (width: number, height: number) => {
      size.set(width, height);
    },
  };
  const navigation = {
    resize: (width: number, height: number) => {
      cameraSize.set(width, height);
    },
  };
  const read = () => {
    assert.deepEqual(size.toArray(), [3840, 2160]);
    assert.deepEqual(cameraSize.toArray(), [3840, 2160]);
    assert.equal(ratio, 1);
    return "rendered";
  };
  assert.equal(withViewportSize(renderer, navigation, 3840, 2160, read), "rendered");
  assert.throws(
    () =>
      withViewportSize(renderer, navigation, 3840, 2160, () => {
        read();
        throw new Error("GPU read failed");
      }),
    /GPU read failed/,
  );
  assert.deepEqual(size.toArray(), [900, 600]);
  assert.deepEqual(cameraSize.toArray(), [900, 600]);
  assert.equal(ratio, 2);
  assert.throws(() => withViewportSize(renderer, navigation, 5000, 2000, read), /dimensions/);

  // Captures that wait for the GPU keep the size until they finish, then restore it.
  assert.equal(
    await withViewportSizeAsync(renderer, navigation, 3840, 2160, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return read();
    }),
    "rendered",
  );
  await assert.rejects(
    withViewportSizeAsync(renderer, navigation, 3840, 2160, async () => {
      read();
      throw new Error("GPU lost");
    }),
    /GPU lost/,
  );
  assert.deepEqual(size.toArray(), [900, 600]);
  assert.deepEqual(cameraSize.toArray(), [900, 600]);
  assert.equal(ratio, 2);
  await assert.rejects(
    withViewportSizeAsync(renderer, navigation, 0, 10, async () => read()),
    /dimensions/,
  );
});
