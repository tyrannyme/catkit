import * as THREE from "three/webgpu";
import { MeshBVH, SAH, SkinnedMeshBVH } from "three-mesh-bvh";
import { PathtracerBVHComputeData } from "three-gpu-pathtracer/src/webgpu/nodes/PathtracerBVHComputeData.js";
import { EquirectHdrInfoNode } from "three-gpu-pathtracer/src/webgpu/EquirectHdrInfoNode.js";
import { LightsInfoNode } from "three-gpu-pathtracer/src/webgpu/LightsInfoNode.js";
import { GltfCompliantMaterial } from "three-gpu-pathtracer/src/webgpu/materials/GltfCompliantMaterial.js";
import { setCommonAttributes } from "three-gpu-pathtracer/src/core/utils/GeometryPreparationUtils.js";
import { getLights } from "three-gpu-pathtracer/src/core/utils/sceneUpdateUtils.js";
import { createTraceEnvironmentTexture, type TraceLighting } from "./viewport-trace-environment.ts";
import {
  createHash,
  separateSharedIndices,
  shownInWorld,
  traceable,
  traceView,
  type TraceSources,
} from "./viewport-path-tracing.ts";

/** The sun, sampled as a cone of directions rather than found in the sky texture. */
export type LiveSun = {
  /** Towards the sun. */
  direction: THREE.Vector3;
  /** Cosine of its angular radius. */
  cosMax: number;
  /** Radiance of the disc: its irradiance spread over the cone's solid angle. */
  radiance: THREE.Color;
};

export type LiveScene = ReturnType<typeof createLiveScene>;

/**
 * The live trace's scene data: the same packed BVH, materials, texture atlas, sky and
 * lights the progressive tracer builds (three-gpu-pathtracer's `PathtracerBVHComputeData`,
 * `EquirectHdrInfoNode`, `LightsInfoNode`), without its `WebGPUPathTracer`. The sky
 * texture leaves the sun out; the kernel samples the sun directly. For now any change
 * rebuilds all of it, as the progressive tracer does.
 */
export function createLiveScene(
  renderer: THREE.WebGPURenderer,
  world: THREE.Scene,
  sources: TraceSources,
) {
  const meshes = new Set<THREE.Mesh>();
  /**
   * Traced meshes with some alpha-blended materials among opaque ones, which the G-buffer
   * dithers. A mesh whose every material is blended (water, glows) and none transmissive
   * stays out of the G-buffer instead: raster draws it over the traced image, depth tested,
   * as it draws node-material water and particles. It stays in the traced scene, so rays
   * that bounce still find it.
   */
  const blended: THREE.Mesh[] = [];
  const overlaid = new Set<THREE.Mesh>();
  const backdrop = new Set<THREE.Object3D>();
  const hash = createHash();
  const hdriIds = new Map<string, number>();
  const hdriId = (key: string) => {
    let value = hdriIds.get(key);
    if (value === undefined) hdriIds.set(key, (value = hdriIds.size));
    return value;
  };

  const envInfo = new EquirectHdrInfoNode();
  const lightsInfo = new LightsInfoNode();
  const material = new GltfCompliantMaterial();
  let materialReady = false;
  /** One atlas across rebuilds, so an unchanged texture set isn't packed again. */
  let atlas: PathtracerBVHComputeData["textureAtlas"] | null = null;
  let data: PathtracerBVHComputeData | null = null;
  let environment: THREE.DataTexture | undefined;
  let environmentKey = -1;
  const sun: LiveSun = {
    direction: new THREE.Vector3(0, 1, 0),
    cosMax: 1,
    radiance: new THREE.Color(0, 0, 0),
  };

  /** The sky without the sun: the HDRI or fill gradient, which the sun doesn't change. */
  const skyKey = (lighting: TraceLighting) =>
    hash
      .reset()
      .add(lighting.hdri ? hdriId(lighting.hdri.key) : -1)
      .add(lighting.hdri?.rotation ?? 0)
      .add(lighting.hdri?.intensity ?? 1)
      .color(lighting.sky)
      .color(lighting.ground)
      .add(lighting.ambientIntensity)
      .value();

  const lightingKey = (lighting: TraceLighting) =>
    hash
      .reset()
      .add(skyKey(lighting))
      .color(lighting.sunColor)
      .add(lighting.sunIntensity)
      .add(lighting.sunDirection.x)
      .add(lighting.sunDirection.y)
      .add(lighting.sunDirection.z)
      .add(lighting.sunRadius)
      .value();

  /** Find the traced meshes and the backdrop; called when the scene may have changed. */
  const classify = () => {
    meshes.clear();
    backdrop.clear();
    for (const root of sources.roots())
      root.traverse((object) => {
        if (traceable(object)) meshes.add(object);
      });
    for (const object of sources.standIns())
      if (traceable(object)) meshes.add(object as THREE.Mesh);
    for (const object of sources.backdrop()) backdrop.add(object);
    blended.length = 0;
    overlaid.clear();
    for (const mesh of meshes) {
      const materials = [mesh.material].flat();
      if (!materials.some((item) => item.transparent)) continue;
      const seeThrough = materials.every(
        (item) => item.transparent && !((item as THREE.MeshPhysicalMaterial).transmission > 0),
      );
      if (seeThrough) overlaid.add(mesh);
      else blended.push(mesh);
    }
  };

  /** Everything the traced image depends on apart from the camera, as the progressive tracer hashes it. */
  const key = () => {
    const lighting = sources.lighting();
    hash.reset().add(lightingKey(lighting));
    for (const mesh of meshes) {
      if (!shownInWorld(mesh)) continue;
      hash.add(mesh.id).add(mesh.geometry.id).addAll(mesh.matrixWorld.elements);
      const position = mesh.geometry.getAttribute("position");
      if (position)
        hash.add(
          position instanceof THREE.BufferAttribute ? position.version : position.data.version,
        );
      if (mesh instanceof THREE.InstancedMesh)
        hash.add(mesh.count).add(mesh.instanceMatrix.version);
      if (mesh instanceof THREE.SkinnedMesh)
        for (const bone of mesh.skeleton.bones) hash.addAll(bone.matrixWorld.elements);
      if (mesh.morphTargetInfluences) hash.addAll(mesh.morphTargetInfluences);
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const item of materials as THREE.MeshStandardMaterial[])
        hash
          .add(item.version)
          .color(item.color)
          .color(item.emissive)
          .add(item.emissiveIntensity)
          .add(item.roughness)
          .add(item.metalness)
          .add(item.opacity)
          .add(item.map ? item.map.id : -1)
          .add(item.normalMap ? item.normalMap.id : -1)
          .add(item.emissiveMap ? item.emissiveMap.id : -1)
          .add(item.roughnessMap ? item.roughnessMap.id : -1)
          .add(item.alphaMap ? item.alphaMap.id : -1)
          .add((item as THREE.MeshPhysicalMaterial).transmission ?? 0);
    }
    world.traverseVisible((object) => {
      if (!(object instanceof THREE.Light) || object === lighting.sun) return;
      if (object instanceof THREE.HemisphereLight) return;
      hash.addAll(object.matrixWorld.elements).color(object.color).add(object.intensity);
      if (object instanceof THREE.PointLight || object instanceof THREE.SpotLight)
        hash.add(object.distance).add(object.decay);
      if (object instanceof THREE.SpotLight)
        hash.addAll(object.target.matrixWorld.elements).add(object.angle).add(object.penumbra);
    });
    return hash.value();
  };

  const traceScene = new THREE.Scene();
  const posed = new WeakMap<
    THREE.BufferGeometry,
    { weights: string; geometry: THREE.BufferGeometry }
  >();
  const indexOwners = new WeakMap<THREE.BufferAttribute, THREE.BufferGeometry>();

  /** Rebuild everything from the scene as it is; returns the times it took, in ms. */
  const build = () => {
    const begun = performance.now();
    if (!materialReady) {
      material.init(renderer);
      materialReady = true;
    }
    const lighting = sources.lighting();
    const sky = skyKey(lighting);
    if (!environment || sky !== environmentKey) {
      environment?.dispose();
      environment = createTraceEnvironmentTexture(lighting, { includeSun: false });
      environmentKey = sky;
      envInfo.updateFrom(environment);
    }
    sun.direction.copy(lighting.sunDirection).normalize();
    sun.cosMax = Math.cos(lighting.sunRadius);
    const solidAngle = 2 * Math.PI * (1 - sun.cosMax);
    sun.radiance
      .copy(lighting.sunColor)
      .multiplyScalar(solidAngle > 0 ? lighting.sunIntensity / solidAngle : 0);

    traceScene.clear();
    separateSharedIndices(
      [...meshes].map((mesh) => mesh.geometry),
      indexOwners,
    );
    const glass = new Set<THREE.MeshPhysicalMaterial>();
    for (const mesh of meshes) {
      if (!shownInWorld(mesh) || !mesh.geometry.getAttribute("position")) continue;
      for (const item of [mesh.material].flat())
        if ((item as THREE.MeshPhysicalMaterial).transmission > 0)
          glass.add(item as THREE.MeshPhysicalMaterial);
      traceScene.add(traceView(mesh, posed));
    }
    world.traverseVisible((object) => {
      if (!(object instanceof THREE.PointLight || object instanceof THREE.SpotLight)) return;
      const light = object.clone(false);
      light.matrixAutoUpdate = false;
      light.matrix.copy(object.matrixWorld);
      if (light instanceof THREE.SpotLight && object instanceof THREE.SpotLight) {
        light.target = new THREE.Object3D();
        light.target.position.setFromMatrixPosition(object.target.matrixWorld);
        traceScene.add(light.target);
      }
      traceScene.add(light);
    });
    traceScene.updateMatrixWorld(true);

    const packing = performance.now();
    // Each geometry's BVH, as WebGPUPathTracer.setScene builds them; kept on the geometry.
    traceScene.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      setCommonAttributes(mesh.geometry, ["normal", "tangent"]);
      if (mesh instanceof THREE.SkinnedMesh) {
        const skinned = mesh as THREE.SkinnedMesh & { boundsTree?: SkinnedMeshBVH };
        if (!skinned.boundsTree)
          skinned.boundsTree = new SkinnedMeshBVH(skinned, {
            strategy: SAH,
            targetLeafSize: 5,
            indirect: true,
          } as never);
        else skinned.boundsTree.refit();
        skinned.boundingBox ??= new THREE.Box3();
        skinned.boundsTree.getBoundingBox(skinned.boundingBox);
      } else {
        const geometry = mesh.geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH };
        geometry.boundsTree ??= new MeshBVH(geometry, { strategy: SAH, targetLeafSize: 5 });
      }
    });
    // Vertex colour and UV sets join the attributes only when some geometry has them.
    const next = new PathtracerBVHComputeData(traceScene, {
      attributes: { position: "vec4f", normal: "vec4f", tangent: "vec4f" },
    });
    if (atlas) {
      next.textureAtlas.dispose();
      next.textureAtlas = atlas;
    } else atlas = next.textureAtlas;
    try {
      // Glass casts no shadow, so sunlight reaches a room through its windows.
      for (const item of glass) Object.assign(item, { castShadow: false });
      next.update();
    } finally {
      for (const item of glass) delete (item as { castShadow?: boolean }).castShadow;
    }
    atlas.setTextures(renderer, next.textures);
    const previous = data;
    data = next;
    lightsInfo.updateFrom(renderer, getLights(traceScene));
    const done = performance.now();
    return { previous, buildMs: done - begun, setSceneMs: done - packing };
  };

  return {
    meshes,
    blended,
    overlaid,
    backdrop,
    classify,
    key,
    build,
    data: () => data,
    envInfo,
    lightsInfo,
    material,
    sun,
    /** The traced scene, for the denoiser's guides. */
    traceScene,
    dispose() {
      data?.dispose();
      atlas?.dispose();
      envInfo.dispose();
      lightsInfo.dispose();
      material.turquinTexture.dispose?.();
      environment?.dispose();
    },
  };
}
