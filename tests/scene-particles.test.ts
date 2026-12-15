import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  createParticleGeometry,
  createViewportParticles,
  type ParticleMaterial,
} from "../src/renderer/viewport-particles.ts";
import type { PlaygroundScene } from "../src/shared/pack.ts";
import {
  defaultParticleEmitter,
  particleEmitterSchema,
  sceneParticlesSchema,
} from "../src/shared/scene-particles.ts";

const id = "00000000-0000-4000-8000-000000000001";
const fireflies = defaultParticleEmitter("fireflies", id);
const scene: PlaygroundScene = {
  id,
  name: "Particles",
  objects: [],
  background: "slate",
  lighting: "dusk",
  ground: "plain",
  camera: [4, 3, 5],
  particles: [fireflies],
};

test("particle settings reject oversized or nonfinite emitters and scene totals", () => {
  assert.equal(particleEmitterSchema.safeParse(fireflies).success, true);
  for (const invalid of [
    { ...fireflies, count: 1001 },
    { ...fireflies, speed: Infinity },
    { ...fireflies, bounds: [8, -1, 8] },
    { ...fireflies, size: 0 },
    { ...fireflies, color: "white" },
    { ...fireflies, unknown: true },
  ])
    assert.equal(particleEmitterSchema.safeParse(invalid).success, false);
  assert.equal(sceneParticlesSchema.safeParse([fireflies, fireflies]).success, false);
  const tooMany = Array.from({ length: 5 }, (_, index) => ({
    ...fireflies,
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    count: 1000,
  }));
  assert.equal(sceneParticlesSchema.safeParse(tooMany).success, false);
});

test("seeded positions stay inside emitter bounds and change with seed", () => {
  const one = createParticleGeometry(fireflies);
  const two = createParticleGeometry(fireflies);
  const three = createParticleGeometry({ ...fireflies, seed: 2 });
  try {
    const positions = one.getAttribute("position") as THREE.BufferAttribute;
    assert.equal(positions.count, fireflies.count);
    assert.deepEqual(
      positions.array,
      (two.getAttribute("position") as THREE.BufferAttribute).array,
    );
    assert.notDeepEqual(
      positions.array,
      (three.getAttribute("position") as THREE.BufferAttribute).array,
    );
    for (let index = 0; index < positions.count; index++) {
      assert.ok(Math.abs(positions.getX(index)) <= fireflies.bounds[0] / 2);
      assert.ok(Math.abs(positions.getY(index)) <= fireflies.bounds[1] / 2);
      assert.ok(Math.abs(positions.getZ(index)) <= fireflies.bounds[2] / 2);
    }
  } finally {
    one.dispose();
    two.dispose();
    three.dispose();
  }
});

test("viewport particles update, hide outside playground, and follow explicit capture time", () => {
  const world = new THREE.Scene();
  const particles = createViewportParticles(world);
  particles.update(scene, "playground");
  assert.equal(particles.active(), true);
  assert.equal(particles.moving(), true);
  assert.equal(world.children.length, 1);
  const points = world.children[0] as THREE.Sprite & { material: ParticleMaterial };
  assert.equal(points.count, fireflies.count, "one instance per particle");
  particles.tick(5, 900);
  assert.equal(points.material.uniforms.uTime.value, 5);
  assert.equal(points.material.uniforms.uViewportHeight.value, 900);
  particles.update(scene, "playground");
  assert.equal(world.children[0], points);
  particles.update(
    { ...scene, particles: [{ ...fireflies, color: "#ff0000", speed: 1.25 }] },
    "playground",
  );
  assert.equal(world.children[0], points);
  assert.equal(points.material.uniforms.uSpeed.value, 1.25);
  particles.update({ ...scene, particles: [{ ...fireflies, speed: 0 }] }, "playground");
  assert.equal(particles.active(), true);
  assert.equal(particles.moving(), false);
  particles.update(scene, "model");
  assert.equal(particles.active(), false);
  assert.equal(particles.moving(), false);
  assert.equal(world.children.length, 0);
  particles.dispose();
});
