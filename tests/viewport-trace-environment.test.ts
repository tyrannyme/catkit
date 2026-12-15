import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  sunRadiusForSoftness,
  traceEnvironmentData,
  type TraceLighting,
} from "../src/renderer/viewport-trace-environment.ts";

const width = 256;
const height = 128;

function lighting(overrides: Partial<TraceLighting> = {}): TraceLighting {
  return {
    sky: new THREE.Color(0.6, 0.7, 0.9),
    ground: new THREE.Color(0.4, 0.35, 0.3),
    ambientIntensity: 1.3,
    sunColor: new THREE.Color(1, 0.8, 0.6),
    sunIntensity: 2,
    sunDirection: new THREE.Vector3(-4, 9, 6),
    sunRadius: sunRadiusForSoftness(1),
    ...overrides,
  };
}

/** three-gpu-pathtracer's `equirectUvToDirection` for a pixel centre. */
function direction(x: number, y: number) {
  const theta = ((x + 0.5) / width - 0.5) * Math.PI * 2;
  const phi = (1 - (y + 0.5) / height) * Math.PI;
  return new THREE.Vector3(
    Math.sin(phi) * Math.cos(theta),
    Math.cos(phi),
    Math.sin(phi) * Math.sin(theta),
  );
}

function solidAngle(y: number) {
  return (
    ((2 * Math.PI) / width) * (Math.PI / height) * Math.sin((1 - (y + 0.5) / height) * Math.PI)
  );
}

/** The sun's irradiance, from the radiance the map adds above the sky gradient. */
function sunIrradiance(light: TraceLighting) {
  const withSun = traceEnvironmentData(light, width, height);
  const skyOnly = traceEnvironmentData({ ...light, sunIntensity: 0 }, width, height);
  const total = [0, 0, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let channel = 0; channel < 3; channel++) {
        const index = (y * width + x) * 4 + channel;
        total[channel]! += (withSun[index]! - skyOnly[index]!) * solidAngle(y);
      }
  return total;
}

test("the sun's pixels add up to its irradiance", () => {
  const light = lighting();
  const [r, g, b] = sunIrradiance(light);
  assert.ok(Math.abs(r! - 2) < 1e-3);
  assert.ok(Math.abs(g! - 1.6) < 1e-3);
  assert.ok(Math.abs(b! - 1.2) < 1e-3);
});

test("the brightest pixel faces the sun", () => {
  const light = lighting();
  const data = traceEnvironmentData(light, width, height);
  let brightest = 0;
  for (let pixel = 1; pixel < width * height; pixel++)
    if (data[pixel * 4]! > data[brightest * 4]!) brightest = pixel;
  const facing = direction(brightest % width, Math.floor(brightest / width));
  const angle = facing.angleTo(light.sunDirection);
  assert.ok(angle <= light.sunRadius + Math.PI / height, `${angle} rad from the sun`);
});

test("the sky keeps the ambient fill's radiance", () => {
  const light = lighting({ sunIntensity: 0 });
  const data = traceEnvironmentData(light, width, height);
  const top = (height - 1) * width * 4;
  const scale = light.ambientIntensity / Math.PI;
  assert.ok(Math.abs(data[top]! - light.sky.r * scale) < 1e-6);
  assert.ok(Math.abs(data[0]! - light.ground.r * scale) < 1e-6);
});

test("a sun narrower than a pixel still lights the scene", () => {
  const light = lighting({ sunRadius: 0.0001 });
  const [r] = sunIrradiance(light);
  assert.ok(Math.abs(r! - 2) < 1e-3);
});

test("softer shadows widen the sun", () => {
  assert.ok(sunRadiusForSoftness(0) > 0);
  assert.ok(sunRadiusForSoftness(4) > sunRadiusForSoftness(1));
});

test("the live trace's sky leaves the sun out", () => {
  const light = lighting();
  const withoutSun = traceEnvironmentData(light, width, height, false);
  const skyOnly = traceEnvironmentData({ ...light, sunIntensity: 0 }, width, height);
  assert.deepEqual([...withoutSun], [...skyOnly]);
});
