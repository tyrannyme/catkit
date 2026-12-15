import * as THREE from "three/webgpu";
import { tsl, type ShaderNode, type Uniform } from "./tsl.ts";
import type { PlaygroundScene } from "../shared/pack.ts";
import { sceneParticlesSchema, type SceneParticleEmitter } from "../shared/scene-particles.ts";

const {
  Fn,
  cameraProjectionMatrix,
  clamp,
  cos,
  exp,
  float,
  instancedBufferAttribute,
  length,
  mix,
  mod,
  modelViewMatrix,
  pow,
  screenDPR,
  sin,
  smoothstep,
  uniform,
  uv,
  vec3,
  vec4,
} = tsl;

type Node = ShaderNode;

/** CPU seed generation is stable across renders, platforms, and capture sizes. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function createParticleGeometry(settings: SceneParticleEmitter): THREE.BufferGeometry {
  const random = seededRandom(settings.seed);
  const positions = new Float32Array(settings.count * 3);
  const variation = new Float32Array(settings.count * 4);
  for (let index = 0; index < settings.count; index++) {
    for (let axis = 0; axis < 3; axis++)
      positions[index * 3 + axis] = (random() - 0.5) * settings.bounds[axis]!;
    for (let channel = 0; channel < 4; channel++) variation[index * 4 + channel] = random();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aRandom", new THREE.BufferAttribute(variation, 4));
  geometry.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(),
    Math.hypot(...settings.bounds) * 0.7,
  );
  return geometry;
}

type ParticleUniforms = {
  uTime: Uniform<number>;
  uSpeed: Uniform<number>;
  uSize: Uniform<number>;
  uViewportHeight: Uniform<number>;
  uBounds: Uniform<THREE.Vector3>;
  uColor: Uniform<THREE.Color>;
  uFogColor: Uniform<THREE.Color>;
  uFogDensity: Uniform<number>;
};
export type ParticleMaterial = THREE.PointsNodeMaterial & { uniforms: ParticleUniforms };

/**
 * Motion is a pure function of time and each particle's seed, so captures repeat.
 * Each particle is one instance of a screen-facing quad sized in pixels.
 */
function createParticleMaterial(
  settings: SceneParticleEmitter,
  geometry: THREE.BufferGeometry,
): ParticleMaterial {
  const preset = settings.preset;
  const uniforms: ParticleUniforms = {
    uTime: uniform(0),
    uSpeed: uniform(settings.speed),
    uSize: uniform(settings.size),
    uViewportHeight: uniform(720),
    uBounds: uniform(new THREE.Vector3(...settings.bounds)),
    uColor: uniform(new THREE.Color(settings.color)),
    uFogColor: uniform(new THREE.Color()),
    uFogDensity: uniform(0),
  };
  const u = uniforms as unknown as Record<keyof ParticleUniforms, Node>;
  const base = instancedBufferAttribute(
    new THREE.InstancedBufferAttribute(
      (geometry.getAttribute("position") as THREE.BufferAttribute).array as Float32Array,
      3,
    ),
  ) as Node;
  const random = instancedBufferAttribute(
    new THREE.InstancedBufferAttribute(
      (geometry.getAttribute("aRandom") as THREE.BufferAttribute).array as Float32Array,
      4,
    ),
  ) as Node;
  const time = u.uTime.mul(u.uSpeed) as Node;
  const bounds = u.uBounds;
  const tau = 6.28318;
  const loop = (rate: Node, direction: number) =>
    mod(base.y.add(bounds.y.mul(0.5)).add(time.mul(rate).mul(direction)), bounds.y).sub(
      bounds.y.mul(0.5),
    );
  let point: Node;
  let life: Node;
  if (preset === "fireflies") {
    // Fireflies wander in place and glow out of phase with one another.
    point = base.add(
      vec3(
        sin(time.mul(random.x.add(0.7)).add(random.y.mul(tau)))
          .mul(bounds.x)
          .mul(0.11),
        sin(time.mul(random.z.add(0.5)).add(random.x.mul(tau)))
          .mul(bounds.y)
          .mul(0.1),
        cos(time.mul(random.y.add(0.6)).add(random.w.mul(tau)))
          .mul(bounds.z)
          .mul(0.11),
      ),
    );
    life = pow(
      sin(time.mul(2.2).add(random.w.mul(tau)))
        .mul(0.5)
        .add(0.5),
      2,
    )
      .mul(0.52)
      .add(0.48);
  } else if (preset === "dust") {
    // Dust drifts slowly upward through the volume.
    point = vec3(
      base.x.add(
        sin(time.mul(0.35).add(random.y.mul(tau)))
          .mul(bounds.x)
          .mul(0.025),
      ),
      loop(random.w.mul(0.08).add(0.08), 1),
      base.z,
    );
    life = random.z.mul(0.25).add(0.38);
  } else if (preset === "embers") {
    // Embers rise and disappear before looping back to their origin.
    const y = loop(random.w.mul(0.35).add(0.4), 1);
    point = vec3(
      base.x.add(
        sin(time.mul(1.2).add(random.x.mul(tau)))
          .mul(bounds.x)
          .mul(0.07),
      ),
      y,
      base.z.add(
        cos(time.add(random.y.mul(tau)))
          .mul(bounds.z)
          .mul(0.07),
      ),
    );
    life = smoothstep(0, 0.15, float(0.5).sub(y.div(bounds.y)));
  } else {
    // Snow descends at varied speeds and drifts sideways.
    point = vec3(
      base.x.add(
        sin(time.mul(0.55).add(random.x.mul(tau)))
          .mul(bounds.x)
          .mul(0.055),
      ),
      loop(random.w.mul(0.25).add(0.25), -1),
      base.z.add(
        cos(time.mul(0.4).add(random.y.mul(tau)))
          .mul(bounds.z)
          .mul(0.025),
      ),
    );
    life = random.z.mul(0.3).add(0.7);
  }
  const glowing = preset === "fireflies" || preset === "embers";
  const material = new THREE.PointsNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    sizeAttenuation: false,
    fog: false,
    blending: glowing ? THREE.AdditiveBlending : THREE.NormalBlending,
  }) as ParticleMaterial;
  material.uniforms = uniforms;
  material.positionNode = point;
  const viewPosition = (modelViewMatrix as Node).mul(vec4(point, 1)) as Node;
  const clip = (cameraProjectionMatrix as Node).mul(viewPosition) as Node;
  // Diameter in pixels, as gl_PointSize was; the material scales by the pixel ratio.
  material.sizeNode = clamp(
    u.uSize
      .mul(random.z.mul(0.6).add(0.7))
      .mul(u.uViewportHeight)
      .mul((cameraProjectionMatrix as Node).element(1).y)
      .mul(0.5)
      .div(clip.w.max(0.01)),
    1,
    64,
  ).div(screenDPR);
  const shaded = Fn(() => {
    const radius = length((uv() as Node).mul(2).sub(1));
    const alpha = smoothstep(glowing ? 0 : 0.22, 1, radius)
      .oneMinus()
      .mul(life) as Node;
    alpha.lessThan(0.005).discard();
    const depth = viewPosition.z.negate();
    const fog = clamp(
      exp(u.uFogDensity.mul(u.uFogDensity).mul(depth).mul(depth).negate()).oneMinus(),
      0,
      1,
    ) as Node;
    const color = glowing ? u.uColor : mix(u.uColor, u.uFogColor, fog);
    return vec4(color, glowing ? alpha.mul(fog.oneMinus()) : alpha);
  })() as Node;
  material.colorNode = shaded.rgb;
  material.opacityNode = shaded.a;
  return material;
}

type Emitter = {
  key: string;
  shapeKey: string;
  points: THREE.Sprite & { material: ParticleMaterial };
  geometry: THREE.BufferGeometry;
};

/** Particle motion is a pure function of time; it never joins scene-settling motions. */
export function createViewportParticles(world: THREE.Scene) {
  const emitters = new Map<string, Emitter>();
  let active = false;
  let moving = false;
  const remove = (id: string) => {
    const emitter = emitters.get(id);
    if (!emitter) return;
    world.remove(emitter.points);
    emitter.geometry.dispose();
    emitter.points.material.dispose();
    emitters.delete(id);
  };
  return {
    update(scene: PlaygroundScene, mode: string) {
      const result = sceneParticlesSchema.safeParse(
        mode === "playground" ? (scene.particles ?? []) : [],
      );
      const settings = result.success ? result.data : [];
      const keep = new Set(settings.map((emitter) => emitter.id));
      for (const id of emitters.keys()) if (!keep.has(id)) remove(id);
      for (const setting of settings) {
        const key = JSON.stringify(setting);
        const shapeKey = JSON.stringify([
          setting.preset,
          setting.bounds,
          setting.count,
          setting.seed,
        ]);
        const existing = emitters.get(setting.id);
        if (existing?.key === key) continue;
        if (existing?.shapeKey === shapeKey) {
          existing.points.position.set(...setting.center);
          existing.points.name = `Particle emitter: ${setting.name}`;
          existing.points.material.uniforms.uSpeed.value = setting.speed;
          existing.points.material.uniforms.uSize.value = setting.size;
          existing.points.material.uniforms.uColor.value.set(setting.color);
          existing.key = key;
          continue;
        }
        remove(setting.id);
        const geometry = createParticleGeometry(setting);
        const points = new THREE.Sprite(
          createParticleMaterial(setting, geometry),
        ) as Emitter["points"];
        points.count = setting.count;
        // The sprite's own bounds are one quad; the particles fill the emitter volume.
        points.frustumCulled = false;
        points.position.set(...setting.center);
        points.name = `Particle emitter: ${setting.name}`;
        points.userData.isParticleEmitter = true;
        world.add(points);
        emitters.set(setting.id, { key, shapeKey, points, geometry });
      }
      active = emitters.size > 0;
      moving = settings.some((setting) => setting.speed > 0);
    },
    tick(timeSeconds: number, viewportHeight = 720) {
      const time = Number.isFinite(timeSeconds) ? Math.max(0, timeSeconds) : 0;
      const height = Number.isFinite(viewportHeight) ? Math.max(1, viewportHeight) : 720;
      const fog = world.fog instanceof THREE.FogExp2 ? world.fog : null;
      for (const { points } of emitters.values()) {
        const uniforms = points.material.uniforms;
        uniforms.uTime.value = time;
        uniforms.uViewportHeight.value = height;
        uniforms.uFogDensity.value = fog?.density ?? 0;
        if (fog) uniforms.uFogColor.value.copy(fog.color);
      }
    },
    active: () => active,
    moving: () => moving,
    dispose() {
      for (const id of emitters.keys()) remove(id);
      active = false;
      moving = false;
    },
  };
}
