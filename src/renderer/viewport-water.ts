import * as THREE from "three/webgpu";
import { tsl, type ShaderNode } from "./tsl.ts";
import type { SceneWater } from "../shared/scene-environment.ts";

const {
  Fn,
  cameraPosition,
  clamp,
  cos,
  dot,
  exp,
  float,
  max,
  mix,
  normalize,
  positionView,
  positionWorld,
  pow,
  reflector,
  screenUV,
  uniform,
  vec2,
  vec3,
  vec4,
} = tsl;

type Node = ShaderNode;

/** A single planar reflection pass. Ripples are stable so saved captures are repeatable. */
export function createWater(settings: SceneWater) {
  const geometry =
    settings.shape === "rectangle"
      ? new THREE.PlaneGeometry(settings.width, settings.depth)
      : new THREE.CircleGeometry(0.5, 96).scale(settings.width, settings.depth, 1);
  // Once per frame, not once per render that draws the water.
  const reflection = reflector({ resolutionScale: 0.5, bounces: false }) as unknown as Node & {
    target: THREE.Object3D;
    reflector: { getVirtualCamera(camera: THREE.Camera): THREE.Camera; dispose(): void };
    uvNode: Node;
  };
  const uniforms = {
    color: uniform(new THREE.Color(settings.color)),
    alpha: uniform(settings.opacity),
    sunDirection: uniform(new THREE.Vector3(-4, 9, 6).normalize()),
    sunColor: uniform(new THREE.Color(1, 1, 1)),
    illumination: uniform(new THREE.Color(1, 1, 1)),
    fogColor: uniform(new THREE.Color()),
    fogDensity: uniform(0),
  };
  const u = uniforms as unknown as Record<keyof typeof uniforms, Node>;
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: settings.opacity < 1,
    depthWrite: false,
    fog: false,
  });
  // The ripple slope, shared by the colour and the reflection lookup.
  const p = (positionWorld as Node).xz as Node;
  const slope = vec2(
    cos(dot(p, vec2(3.1, 1.7)))
      .mul(0.042)
      .add(cos(dot(p, vec2(7.3, -3.1))).mul(0.018)),
    cos(dot(p, vec2(1.7, 4.1)))
      .mul(0.036)
      .add(cos(dot(p, vec2(-4.1, 8.3))).mul(0.016)),
  ) as Node;
  // Small, overlapping wave trains break up reflections without displacing the shore.
  reflection.uvNode = clamp((screenUV as Node).flipX().add(slope.mul(0.012)), 0.001, 0.999);
  const shaded = Fn(() => {
    const normal = normalize(vec3(slope.x.negate(), 1, slope.y.negate())) as Node;
    const eye = normalize((cameraPosition as Node).sub(positionWorld)) as Node;
    const facing = clamp(dot(eye, normal), 0, 1) as Node;
    const fresnel = pow(facing.oneMinus(), 5).mul(0.965).add(0.035) as Node;
    const light = max(dot(normal, u.sunDirection), 0).mul(0.35).add(0.65);
    const halfVector = normalize(eye.add(u.sunDirection));
    const glint = pow(max(dot(normal, halfVector), 0), 220).mul(0.75);
    const water = mix(u.color.mul(u.illumination).mul(light), reflection.rgb, fresnel).add(
      u.sunColor.mul(glint),
    );
    const depth = (positionView as Node).z.negate();
    const fog = exp(u.fogDensity.mul(u.fogDensity).mul(depth).mul(depth).negate()).oneMinus();
    return vec4(mix(water, u.fogColor, fog), mix(u.alpha, float(1), fresnel));
  })() as Node;
  material.colorNode = shaded.rgb;
  material.opacityNode = shaded.a;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "Water";
  mesh.userData.isWater = true;
  mesh.userData.uniforms = uniforms;
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(settings.center[0], settings.level + 0.004, settings.center[1]);
  mesh.renderOrder = 2;
  // The mirror plane faces +Z in the mesh's own space, which is up once rotated.
  mesh.add(reflection.target);
  return {
    mesh,
    /** The camera the reflection is drawn with, to keep its layers in step with the view's. */
    reflectionCamera: (camera: THREE.Camera) => reflection.reflector.getVirtualCamera(camera),
    light(sun: THREE.DirectionalLight, fog: THREE.FogExp2 | null, ambient: THREE.HemisphereLight) {
      uniforms.sunDirection.value.subVectors(sun.position, sun.target.position).normalize();
      uniforms.sunColor.value.copy(sun.color).multiplyScalar(sun.intensity / 2);
      // Scattered water color follows the scene illumination; only reflected light
      // contributes when the world is dark. Exposure remains the renderer's job.
      uniforms.illumination.value
        .copy(ambient.color)
        .multiplyScalar(ambient.intensity * 0.35)
        .add(new THREE.Color().copy(sun.color).multiplyScalar(sun.intensity * 0.25));
      uniforms.fogDensity.value = fog?.density ?? 0;
      if (fog) uniforms.fogColor.value.copy(fog.color);
    },
    uniforms,
    dispose() {
      geometry.dispose();
      material.dispose();
      reflection.reflector.dispose();
    },
  };
}
