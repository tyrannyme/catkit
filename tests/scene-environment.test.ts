import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as THREE from "three";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import { createPack, getPack, setScene } from "../src/main/store.ts";
import { createViewportEnvironment } from "../src/renderer/viewport-environment.ts";
import type { SkyMaterial } from "../src/renderer/viewport-sky.ts";
import {
  applySceneEnvironment,
  environmentSchema,
  groundSurfaceHeightAt,
  terrainHeightAt,
  terrainSchema,
  waterSchema,
  type SceneTerrain,
} from "../src/shared/scene-environment.ts";
import { defaultParticleEmitter } from "../src/shared/scene-particles.ts";
import type { PlaygroundScene } from "../src/shared/pack.ts";

const terrain: SceneTerrain = {
  shape: "rectangle",
  width: 12,
  depth: 8,
  thickness: 0.5,
  center: [3, -2],
  topColor: "#82a85b",
  sideColor: "#796348",
};
const scene: PlaygroundScene = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Environment",
  objects: [],
  background: "cream",
  lighting: "studio",
  ground: "plain",
  camera: [4, 3, 5],
};

test("environment inputs reject invalid colors, nonfinite light values, and unbounded terrain", () => {
  for (const input of [
    { backgroundColor: "red" },
    { sunElevation: 0 },
    { sunIntensity: Infinity },
    { exposure: 0 },
    { surprise: 1 },
    { fogDensity: 0.2 },
    { skyTopColor: "navy" },
    { shadowSoftness: -1 },
  ])
    assert.equal(environmentSchema.safeParse(input).success, false);
  for (const input of [
    { ...terrain, width: 1000 },
    { ...terrain, thickness: -1 },
    { ...terrain, center: [0, NaN] },
    { ...terrain, topColor: "#fff" },
    { ...terrain, hillHeight: 5 },
    { ...terrain, hillSeed: 1.5 },
  ])
    assert.equal(terrainSchema.safeParse(input).success, false);
  for (const input of [
    { shape: "disc", width: 4, depth: 4, center: [0, 0], level: 0, color: "#336699", opacity: 0.1 },
    { shape: "disc", width: 4, depth: 4, center: [0, 0], level: 0, color: "blue", opacity: 1 },
  ])
    assert.equal(waterSchema.safeParse(input).success, false);
  assert.equal(
    arrangementSchema.safeParse({ packId: scene.id, environment: null, terrain: null }).success,
    true,
  );
});

test("terrain height is deterministic, bounded, and fades to the original flat edge", () => {
  const hills = { ...terrain, hillHeight: 1.6, hillScale: 3, hillSeed: 42 };
  const center = terrainHeightAt(hills, ...terrain.center);
  assert.ok(center > 0 && center <= hills.hillHeight);
  assert.equal(center, terrainHeightAt(hills, ...terrain.center));
  assert.notEqual(center, terrainHeightAt({ ...hills, hillSeed: 43 }, ...terrain.center));
  assert.equal(terrainHeightAt(hills, terrain.center[0] + terrain.width / 2, terrain.center[1]), 0);
  assert.equal(terrainHeightAt(hills, 100, 100), 0);
  assert.equal(terrainHeightAt(terrain, ...terrain.center), 0);
  const disc = { ...hills, shape: "disc" as const };
  assert.equal(terrainHeightAt(disc, disc.center[0] + disc.width / 2, disc.center[1]), 0);
});

test("arrangements persist environment, merge overrides, reset presets, and remove terrain atomically", async () => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-environment-"));
  process.env.CATKIT_DATA_DIR = directory;
  try {
    const pack = createPack("Environment");
    const change = (input: Record<string, unknown>) =>
      arrange.execute!(arrangementSchema.parse({ packId: pack.id, ...input }), {} as never);
    await change({
      terrain,
      environment: {
        backgroundColor: "#222244",
        groundColor: "#112233",
        exposure: 1.5,
        sunAzimuth: 90,
        skyTopColor: "#315d8b",
        fogDensity: 0.04,
      },
      water: {
        shape: "disc",
        width: 5,
        depth: 4,
        center: [3, -2],
        level: 0.15,
        color: "#438aa5",
        opacity: 0.72,
      },
    });
    const emitter = defaultParticleEmitter("fireflies", "00000000-0000-4000-8000-000000000002");
    await change({ postprocessing: { enabled: true, bloomStrength: 0.35 }, particles: [emitter] });
    await change({ environment: { ambientIntensity: 0.8 }, postprocessing: { saturation: 0.9 } });
    let saved = getPack(pack.id).scenes[0]!;
    assert.deepEqual(saved.terrain, terrain);
    assert.equal(saved.water?.opacity, 0.72);
    assert.deepEqual(saved.particles, [emitter]);
    assert.deepEqual(saved.postprocessing, { enabled: true, bloomStrength: 0.35, saturation: 0.9 });
    assert.equal(saved.environment?.exposure, 1.5);
    assert.equal(saved.environment?.ambientIntensity, 0.8);
    await change({ background: "sky", environment: { backgroundColor: "#778899" } });
    saved = getPack(pack.id).scenes[0]!;
    assert.equal(saved.environment?.backgroundColor, "#778899");
    assert.equal(saved.environment?.groundColor, undefined);
    assert.equal(saved.environment?.skyTopColor, undefined);
    assert.equal(saved.environment?.fogDensity, undefined);
    assert.equal(saved.environment?.exposure, 1.5);
    await change({ lighting: "dusk" });
    assert.deepEqual(getPack(pack.id).scenes[0]!.environment, { backgroundColor: "#778899" });
    const before = getPack(pack.id).scenes[0]!;
    assert.throws(() => setScene(pack.id, { ...before, terrain: { ...terrain, width: -1 } }));
    assert.deepEqual(getPack(pack.id).scenes[0], before);
    assert.throws(() => setScene(pack.id, { ...before, postprocessing: { bloomStrength: 5 } }));
    assert.throws(() =>
      setScene(pack.id, { ...before, particles: [{ ...emitter, count: 10000 }] }),
    );
    assert.deepEqual(getPack(pack.id).scenes[0], before);
    await change({
      terrain: null,
      water: null,
      environment: null,
      postprocessing: null,
      particles: null,
    });
    saved = getPack(pack.id).scenes[0]!;
    assert.equal(saved.terrain, undefined);
    assert.equal(saved.water, undefined);
    assert.equal(saved.particles, undefined);
    assert.equal(saved.postprocessing, undefined);
    assert.equal(saved.environment, undefined);
    assert.equal(saved.lighting, "dusk");
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("renderer preserves legacy light defaults, applies custom stage, and disposes replaced terrain", () => {
  const world = new THREE.Scene();
  const renderer = { toneMappingExposure: 1 };
  const environment = createViewportEnvironment(world, renderer);
  environment.transition(scene, "playground")(1);
  const sun = world.children.find(
    (item): item is THREE.DirectionalLight => item instanceof THREE.DirectionalLight,
  )!;
  assert.ok(sun.position.distanceTo(new THREE.Vector3(-4, 9, 6)) < 1e-10);
  assert.equal(sun.intensity, 2);
  assert.equal((world.background as THREE.Color).getHexString(), "f2efe6");
  assert.equal(environment.bounds().isEmpty(), true);
  const custom = {
    ...scene,
    terrain,
    environment: {
      sunAzimuth: 90,
      sunElevation: 45,
      sunIntensity: 3,
      exposure: 1.25,
      backgroundColor: "#778899",
    },
  };
  environment.transition(custom, "playground")(1);
  const box = environment.bounds();
  assert.deepEqual(box.min.toArray(), [-3, -0.5, -6]);
  assert.deepEqual(box.max.toArray(), [9, 0, 2]);
  assert.equal(renderer.toneMappingExposure, 1.25);
  assert.equal(sun.intensity, 3);
  assert.ok(sun.position.x > terrain.center[0]);
  assert.ok(Math.abs(sun.position.z - terrain.center[1]) < 1e-10);
  const pad = world.children.find(
    (item): item is THREE.Mesh =>
      item instanceof THREE.Mesh && item.geometry instanceof THREE.BoxGeometry,
  )!;
  let disposed = 0;
  pad.geometry.addEventListener("dispose", () => {
    disposed++;
  });
  environment.transition({ ...custom, terrain: { ...terrain, shape: "disc" } }, "playground")(1);
  assert.equal(disposed, 1);
  assert.ok(environment.bounds().max.distanceTo(new THREE.Vector3(9, 0, 2)) < 1e-6);
  environment.transition(custom, "model")(1);
  assert.equal(environment.bounds().isEmpty(), true, "terrain is absent in individual asset view");
  environment.dispose();
  assert.deepEqual(world.children, []);
});

test("an environment map replaces the hemisphere fill and follows its colour and intensity", () => {
  const world = new THREE.Scene();
  const texture = new THREE.Texture();
  const fills: string[] = [];
  let disposed = 0;
  const environment = createViewportEnvironment(world, { toneMappingExposure: 1 }, {
    update(light: THREE.HemisphereLight) {
      fills.push(
        `${light.color.getHexString()} ${light.groundColor.getHexString()} ${light.intensity}`,
      );
      return texture;
    },
    dispose() {
      disposed++;
    },
  } as never);
  assert.equal(world.environment, texture);
  assert.equal(
    world.children.some((item) => item instanceof THREE.HemisphereLight),
    false,
    "the fill must not light the world twice",
  );
  environment.transition({ ...scene, environment: { ambientIntensity: 0.8 } }, "playground")(0.5);
  const midway = fills.length;
  environment.transition({ ...scene, environment: { ambientIntensity: 0.8 } }, "playground")(1);
  assert.equal(fills.length, midway + 1, "the map is rebuilt once the transition settles");
  assert.match(fills.at(-1)!, / 0\.8$/);
  environment.dispose();
  assert.equal(world.environment, null);
  assert.equal(disposed, 1);
});

test("terrain grounding matches rendered triangles, including narrow hills and elliptical rims", () => {
  for (const shape of ["rectangle", "disc"] as const) {
    const settings = {
      ...terrain,
      shape,
      width: 14,
      depth: 7,
      hillHeight: 2.7,
      hillScale: 0.7,
      hillSeed: 21,
    };
    const world = new THREE.Scene();
    const stage = createViewportEnvironment(world, {
      toneMappingExposure: 1,
    });
    stage.transition({ ...scene, terrain: settings }, "playground")(1);
    world.updateMatrixWorld(true);
    const ray = new THREE.Raycaster();
    for (let index = 0; index < 100; index++) {
      const angle = index * 2.399963;
      const radius = 0.98 * Math.sqrt((index + 0.5) / 100);
      const x = settings.center[0] + (Math.cos(angle) * radius * settings.width) / 2;
      const z = settings.center[1] + (Math.sin(angle) * radius * settings.depth) / 2;
      ray.set(new THREE.Vector3(x, 5, z), new THREE.Vector3(0, -1, 0));
      const hit = ray.intersectObjects(stage.surfaces(), false)[0];
      assert.ok(hit, "terrain should receive placement rays");
      assert.ok(
        Math.abs(hit.point.y - terrainHeightAt(settings, x, z)) < 0.00002,
        `${shape} point ${index} must match triangles`,
      );
    }
    stage.dispose();
  }
});

test("water owns and disposes its reflection target and updates light and fog", () => {
  const world = new THREE.Scene();
  const stage = createViewportEnvironment(world, { toneMappingExposure: 1 });
  const custom = {
    ...scene,
    environment: { fogColor: "#778899", fogDensity: 0.03, sunColor: "#ffcc99" },
    water: {
      shape: "disc" as const,
      width: 8,
      depth: 5,
      center: [2, 3] as [number, number],
      level: 0.2,
      color: "#337788",
      opacity: 0.8,
    },
  };
  stage.transition(custom, "playground")(1);
  const water = world.children.find((child) => child.userData.isWater) as THREE.Mesh;
  assert.ok(water);
  const uniforms = water.userData.uniforms as { fogDensity: { value: number } };
  assert.equal(uniforms.fogDensity.value, 0.03);
  let disposed = 0;
  (water.material as THREE.Material).addEventListener("dispose", () => disposed++);
  stage.transition(scene, "playground")(1);
  assert.equal(disposed, 1);
  assert.equal(world.children.includes(water), false);
  stage.dispose();
});

test("ground contact follows the visible studio floor outside finite terrain", () => {
  for (const settings of [
    undefined,
    terrain,
    { ...terrain, shape: "disc" as const, hillHeight: 2 },
  ]) {
    const world = new THREE.Scene();
    const stage = createViewportEnvironment(world, {
      toneMappingExposure: 1,
    });
    stage.transition({ ...scene, ...(settings ? { terrain: settings } : {}) }, "playground")(1);
    world.updateMatrixWorld(true);
    const ray = new THREE.Raycaster();
    const halfStep = Math.PI / 128;
    const points = [
      [3, -2],
      [-4, -2],
      [3, 4],
      [10, -2],
      [80, 80],
      // Inside the mathematical ellipse, outside the actual polygon's chord.
      [3 + 6 * Math.cos(halfStep) * 0.9999, -2 + 4 * Math.sin(halfStep) * 0.9999],
    ];
    for (const [x, z] of points) {
      ray.set(new THREE.Vector3(x!, 5, z!), new THREE.Vector3(0, -1, 0));
      const hit = ray.intersectObjects(stage.surfaces(), false)[0]!;
      assert.ok(hit);
      assert.ok(Math.abs(hit.point.y - groundSurfaceHeightAt(settings, x!, z!)) < 0.00002);
    }
    stage.dispose();
  }
});

test("clouds and stars show the painted sky, follow the sun, and reset with the background preset", () => {
  const world = new THREE.Scene();
  const renderer = { toneMappingExposure: 1 };
  const environment = createViewportEnvironment(world, renderer);
  const cloudy: PlaygroundScene = {
    ...scene,
    environment: { clouds: 0.6, cloudSeed: 12, stars: 0.5, sunAzimuth: 90, sunElevation: 30 },
  };
  environment.transition(cloudy, "playground")(1);
  const sky = world.children.find(
    (item): item is THREE.Mesh<THREE.BufferGeometry, SkyMaterial> =>
      item instanceof THREE.Mesh && "uniforms" in item.material,
  )!;
  const uniforms = sky.material.uniforms;
  assert.equal(sky.visible, true);
  assert.equal(uniforms.clouds.value, 0.6);
  assert.equal(uniforms.stars.value, 0.5);
  const sun = uniforms.sunDirection.value;
  assert.ok(sun.distanceTo(new THREE.Vector3(Math.cos(Math.PI / 6), 0.5, 0)) < 1e-10);
  const seed = uniforms.seed.value.clone();
  environment.transition(
    { ...cloudy, environment: { ...cloudy.environment, cloudSeed: 13 } },
    "playground",
  )(1);
  assert.notDeepEqual(uniforms.seed.value.toArray(), seed.toArray());
  const reset = structuredClone(cloudy);
  applySceneEnvironment(reset, { background: "sky" });
  assert.equal(reset.environment?.clouds, undefined);
  assert.equal(reset.environment?.stars, undefined);
  environment.transition(reset, "playground")(1);
  assert.equal(sky.visible, false);
  assert.equal(environmentSchema.safeParse({ clouds: 1.5 }).success, false);
  assert.equal(environmentSchema.safeParse({ cloudSeed: 0.5 }).success, false);
});
