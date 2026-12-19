import * as THREE from "three/webgpu";
import { tsl } from "./tsl.ts";
import { softenShadow } from "./viewport-shadows.ts";
import { createWater } from "./viewport-water.ts";
import { cloudSeedOffset, createSkyMaterial } from "./viewport-sky.ts";
import { sunRadiusForSoftness } from "./viewport-trace-environment.ts";
import type { LoadedHdri } from "./viewport-hdri.ts";
import type { PlaygroundScene } from "../shared/pack.ts";
import {
  resolveEnvironment,
  sceneFloorHeight,
  terrainVertexHeight,
  terrainResolution,
  terrainDiscRings,
  terrainDiscSegments,
  type SceneHdri,
  type SceneTerrain,
  type SceneWater,
} from "../shared/scene-environment.ts";

const { clamp, mix, normalize, positionLocal, uniform } = tsl;

function hillSurface(settings: SceneTerrain): THREE.BufferGeometry {
  const resolution = (length: number) => terrainResolution(settings, length);
  const geometry: THREE.BufferGeometry =
    settings.shape === "rectangle"
      ? new THREE.PlaneGeometry(
          settings.width,
          settings.depth,
          resolution(settings.width),
          resolution(settings.depth),
        )
      : new THREE.BufferGeometry();
  if (settings.shape === "rectangle") {
    geometry.rotateX(-Math.PI / 2);
    const positions = geometry.getAttribute("position");
    for (let index = 0; index < positions.count; index++) {
      const x = positions.getX(index);
      const z = positions.getZ(index);
      positions.setY(
        index,
        terrainVertexHeight(settings, x + settings.center[0], z + settings.center[1]),
      );
    }
  } else {
    const rings = terrainDiscRings(settings);
    const segments = terrainDiscSegments;
    const positions: number[] = [0, terrainVertexHeight(settings, ...settings.center), 0];
    const indices: number[] = [];
    for (let ring = 1; ring <= rings; ring++) {
      const radius = ring / rings;
      for (let step = 0; step < segments; step++) {
        const angle = (step / segments) * Math.PI * 2;
        const x = Math.cos(angle) * settings.width * 0.5 * radius;
        const z = Math.sin(angle) * settings.depth * 0.5 * radius;
        positions.push(
          x,
          terrainVertexHeight(settings, x + settings.center[0], z + settings.center[1]),
          z,
        );
        if (ring === 1) indices.push(0, 1 + ((step + 1) % segments), 1 + step);
        else {
          const previous = 1 + (ring - 2) * segments + step;
          const previousNext = 1 + (ring - 2) * segments + ((step + 1) % segments);
          const current = 1 + (ring - 1) * segments + step;
          const currentNext = 1 + (ring - 1) * segments + ((step + 1) % segments);
          indices.push(previous, previousNext, current, previousNext, currentNext, current);
        }
      }
    }
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** The terrain base, and its hills when it has any. The top of the base is Y=0. */
export function createTerrainMeshes(settings: SceneTerrain): THREE.Mesh[] {
  const top = new THREE.MeshStandardMaterial({ color: settings.topColor, roughness: 0.95 });
  const side = new THREE.MeshStandardMaterial({ color: settings.sideColor, roughness: 1 });
  let base: THREE.Mesh;
  if (settings.shape === "rectangle") {
    base = new THREE.Mesh(
      new THREE.BoxGeometry(settings.width, settings.thickness, settings.depth),
      [side, side, top, side, side, side],
    );
  } else {
    // Cylinder groups are side, top, bottom. Scale its round footprint into an ellipse.
    base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 0.5, settings.thickness, terrainDiscSegments),
      [side, top, side],
    );
    base.scale.set(settings.width, 1, settings.depth);
  }
  base.position.set(settings.center[0], -settings.thickness / 2, settings.center[1]);
  base.castShadow = base.receiveShadow = true;
  if (!settings.hillHeight) return [base];
  const surface = new THREE.Mesh(
    hillSurface(settings),
    new THREE.MeshStandardMaterial({
      color: settings.topColor,
      roughness: 0.96,
      side: THREE.DoubleSide,
    }),
  );
  surface.position.set(settings.center[0], 0, settings.center[1]);
  surface.castShadow = surface.receiveShadow = true;
  return [base, surface];
}

/**
 * The ambient fill as an environment map, so metal and gloss have a sky and
 * ground to reflect. Its radiance is the hemisphere light's colours times
 * intensity / π: Three's hemisphere light lights a diffuse surface with
 * colour × intensity × albedo / π, and a uniform environment of radiance L
 * lights it with L × albedo, so matte surfaces keep the brightness the
 * hemisphere gave them. The gradient is steeper than the hemisphere's
 * per-normal blend because the cosine-weighted average flattens it by about 2/3.
 */
export function createAmbientEnvironment(renderer: THREE.WebGPURenderer) {
  const sky = uniform(new THREE.Color());
  const ground = uniform(new THREE.Color());
  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false });
  material.colorNode = mix(ground, sky, clamp(normalize(positionLocal).y.mul(0.75).add(0.5), 0, 1));
  const geometry = new THREE.SphereGeometry(1, 32, 16);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const pmrem = new THREE.PMREMGenerator(renderer);
  let target: THREE.RenderTarget | undefined;
  let key = "";
  return {
    /** Re-render only when the light changed; PMREM filtering is not free. */
    update(light: THREE.HemisphereLight) {
      const next = [
        light.color.getHexString(),
        light.groundColor.getHexString(),
        light.intensity.toFixed(3),
      ].join();
      if (next === key && target) return target.texture;
      key = next;
      const scale = light.intensity / Math.PI;
      sky.value.copy(light.color).multiplyScalar(scale);
      ground.value.copy(light.groundColor).multiplyScalar(scale);
      target?.dispose();
      target = pmrem.fromScene(scene, 0, 0.1, 10);
      return target.texture;
    },
    dispose() {
      target?.dispose();
      pmrem.dispose();
      material.dispose();
      geometry.dispose();
      scene.clear();
    },
  };
}

export type AmbientEnvironment = ReturnType<typeof createAmbientEnvironment>;

/**
 * Extends beyond the camera far plane so low-angle captures never reveal a square stage
 * edge, with cells from 3 m in the middle to kilometres at the rim: a software renderer
 * places points centimetres off across one 20 km quad, and the shadows with them.
 */
function createFloorGeometry(): THREE.PlaneGeometry {
  const geometry = new THREE.PlaneGeometry(2, 2, 10, 10);
  const position = geometry.getAttribute("position");
  const spread = (value: number) => Math.sign(value) * Math.abs(value) ** 5 * 10_000;
  for (let index = 0; index < position.count; index++)
    position.setXY(index, spread(position.getX(index)), spread(position.getY(index)));
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Own the visible stage so normal rendering and agent captures use identical state.
 * With `ambientEnvironment` the fill lights the world as an environment map and
 * the hemisphere light only carries its colour and intensity for transitions and
 * the water shader; without it, the hemisphere light itself lights the world.
 */
export function createViewportEnvironment(
  world: THREE.Scene,
  renderer: Pick<THREE.WebGPURenderer, "toneMappingExposure">,
  ambientEnvironment?: AmbientEnvironment,
) {
  const background = new THREE.Color();
  world.background = background;
  const ambient = new THREE.HemisphereLight(0xffffff, 0xc3c4c7, 1.3);
  /** An HDRI replaces the ambient fill's map, and the painted sky when it is the backdrop. */
  let hdri: { map: LoadedHdri; settings: SceneHdri; backdrop: boolean } | null = null;
  const applyAmbient = () => {
    if (hdri) world.environment = hdri.map.environment;
    else if (ambientEnvironment) world.environment = ambientEnvironment.update(ambient);
  };
  const applyBackdrop = () => {
    world.background = hdri?.backdrop ? hdri.map.texture : background;
  };
  if (!ambientEnvironment) world.add(ambient);
  applyAmbient();
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(-4, 9, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.015;
  sun.shadow.camera.near = 0.1;
  sun.shadow.camera.far = 150;
  softenShadow(sun.shadow);
  const floorMaterial = new THREE.MeshStandardMaterial({ roughness: 0.95 });
  const floor = new THREE.Mesh(createFloorGeometry(), floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  const grid = new THREE.GridHelper(40, 40, 0x9aa5a5, 0x9aa5a5);
  const gridMaterial = grid.material as THREE.Material;
  gridMaterial.transparent = true;
  gridMaterial.depthWrite = false;
  grid.position.y = 0.002;
  const skyMaterial = createSkyMaterial(sun.color);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), skyMaterial);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  sky.visible = false;
  world.add(sun, sun.target, floor, grid, sky);

  let terrain: THREE.Mesh[] = [];
  let terrainKey = "";
  let water: ReturnType<typeof createWater> | undefined;
  let waterKey = "";
  const removeTerrain = () => {
    for (const mesh of terrain) {
      world.remove(mesh);
      mesh.geometry.dispose();
      for (const material of new Set(
        Array.isArray(mesh.material) ? mesh.material : [mesh.material],
      ))
        material.dispose();
    }
    terrain = [];
  };
  const setTerrain = (settings: SceneTerrain | undefined) => {
    const key = JSON.stringify(settings ?? null);
    if (key === terrainKey) return;
    terrainKey = key;
    removeTerrain();
    floor.position.y = sceneFloorHeight(settings);
    floor.position.x = settings?.center[0] ?? 0;
    floor.position.z = settings?.center[1] ?? 0;
    if (!settings) return;
    terrain = createTerrainMeshes(settings);
    world.add(...terrain);
  };
  const setWater = (settings: SceneWater | undefined) => {
    const key = JSON.stringify(settings ?? null);
    if (key === waterKey) return;
    waterKey = key;
    if (water) {
      world.remove(water.mesh);
      water.dispose();
      water = undefined;
    }
    if (!settings) return;
    water = createWater(settings);
    world.add(water.mesh);
  };
  return {
    bounds: () => {
      const box = new THREE.Box3();
      for (const mesh of [...terrain, ...(water ? [water.mesh] : [])]) box.expandByObject(mesh);
      return box;
    },
    surfaces: (): THREE.Object3D[] => [
      ...terrain.slice().reverse(),
      ...(floor.visible ? [floor] : []),
    ],
    /** Reflections draw with a copy of the view's camera; keep its layers the view's own. */
    followCamera(camera: THREE.Camera) {
      if (water) water.reflectionCamera(camera).layers.mask = camera.layers.mask;
    },
    /**
     * For a film, whose camera may leave the middle of the scene: casts the sun's shadows
     * `extent` metres around the point given to `move`, until `restore`. The point moves by
     * whole texels of the shadow map, so that edges don't shimmer. A scene on terrain keeps the
     * shadows that cover it.
     */
    shadeAround(extent: number) {
      const { camera } = sun.shadow;
      const before = { position: sun.position.clone(), target: sun.target.position.clone() };
      const reach = {
        left: camera.left,
        right: camera.right,
        top: camera.top,
        bottom: camera.bottom,
      };
      const resize = (to: typeof reach) => {
        Object.assign(camera, to);
        camera.updateProjectionMatrix();
      };
      const follows = terrain.length === 0;
      const around = Math.max(camera.right, extent);
      if (follows) resize({ left: -around, right: around, top: around, bottom: -around });
      const direction = before.position.clone().sub(before.target).normalize();
      const turn = new THREE.Matrix4().lookAt(direction, new THREE.Vector3(), sun.up);
      const back = turn.clone().transpose();
      const texel = (2 * around) / sun.shadow.mapSize.x;
      const point = new THREE.Vector3();
      return {
        move([x, y, z]: readonly [number, number, number]) {
          if (!follows) return;
          point.set(x, y, z).applyMatrix4(back);
          point.x = Math.round(point.x / texel) * texel;
          point.y = Math.round(point.y / texel) * texel;
          sun.target.position.copy(point.applyMatrix4(turn));
          sun.position.copy(point).addScaledVector(direction, around * 2 + 10);
        },
        restore() {
          if (follows) resize(reach);
          sun.position.copy(before.position);
          sun.target.position.copy(before.target);
        },
      };
    },
    /** The painted sky, drawn behind everything. */
    backdrop: (): THREE.Object3D[] => [sky],
    /**
     * Light with an HDRI, or go back to the generated fill with null. `backdrop`
     * shows it behind the scene; otherwise the painted sky or colour stays.
     */
    setHdri(map: LoadedHdri | null, settings?: SceneHdri, backdrop = false) {
      hdri = map && settings ? { map, settings, backdrop } : null;
      const rotation = THREE.MathUtils.degToRad(settings?.rotation ?? 0);
      const intensity = hdri ? (settings?.intensity ?? 1) : 1;
      world.environmentRotation.set(0, hdri ? rotation : 0, 0);
      world.environmentIntensity = intensity;
      world.backgroundRotation.set(0, hdri ? rotation : 0, 0);
      world.backgroundIntensity = intensity;
      world.backgroundBlurriness = hdri?.backdrop ? (settings?.blur ?? 0) : 0;
      if (hdri?.backdrop) sky.visible = false;
      else sky.visible = skyMaterial.uniforms.strength.value > 0;
      applyAmbient();
      applyBackdrop();
    },
    /** The sun and ambient fill as the path tracer lights the scene with them. */
    traceLighting: () => ({
      ...(hdri
        ? {
            hdri: {
              key: hdri.map.key,
              image: hdri.map.trace,
              rotation: hdri.settings.rotation ?? 0,
              intensity: hdri.settings.intensity ?? 1,
            },
          }
        : {}),
      sky: ambient.color,
      ground: ambient.groundColor,
      ambientIntensity: ambient.intensity,
      sunColor: sun.color,
      sunIntensity: sun.intensity,
      sunDirection: new THREE.Vector3().subVectors(sun.position, sun.target.position),
      sunRadius: sunRadiusForSoftness(sun.shadow.radius),
      sun,
    }),
    /** Return a transition callback to join the viewport's existing settling queue. */
    transition(scene: PlaygroundScene, mode: string) {
      const to = resolveEnvironment(scene);
      const settings = mode === "playground" ? scene.terrain : undefined;
      setTerrain(settings);
      setWater(mode === "playground" ? scene.water : undefined);
      const center = new THREE.Vector3(settings?.center[0] ?? 0, 0, settings?.center[1] ?? 0);
      sun.target.position.copy(center);
      const extent = Math.max(15, (settings?.width ?? 0) / 2 + 5, (settings?.depth ?? 0) / 2 + 5);
      Object.assign(sun.shadow.camera, {
        left: -extent,
        right: extent,
        top: extent,
        bottom: -extent,
      });
      sun.shadow.camera.updateProjectionMatrix();
      const colorTargets = [
        [background, new THREE.Color(to.background)],
        [floorMaterial.color, new THREE.Color(to.ground)],
        [ambient.color, new THREE.Color(to.ambientSkyColor)],
        [ambient.groundColor, new THREE.Color(to.ambientGroundColor)],
        [sun.color, new THREE.Color(to.sunColor)],
        [skyMaterial.uniforms.topColor.value, new THREE.Color(to.skyTop)],
        [skyMaterial.uniforms.horizonColor.value, new THREE.Color(to.skyHorizon)],
        [skyMaterial.uniforms.baseColor.value, new THREE.Color(to.background)],
      ].map(([current, target]) => ({
        current: current!,
        target: target!,
        start: current!.clone(),
      }));
      const fromSun = sun.position.clone();
      const toSun = new THREE.Vector3(...to.sunPosition);
      if (settings) toSun.normalize().multiplyScalar(extent * 2 + 10);
      toSun.add(center);
      const fromIntensity = sun.intensity;
      const fromAmbient = ambient.intensity;
      const fromExposure = renderer.toneMappingExposure;
      const fromGrid = gridMaterial.opacity;
      const fromShadow = sun.shadow.radius;
      const fromSky = skyMaterial.uniforms.strength.value;
      const fromClouds = skyMaterial.uniforms.clouds.value;
      const fromStars = skyMaterial.uniforms.stars.value;
      cloudSeedOffset(to.cloudSeed, skyMaterial.uniforms.seed.value);
      const toSky = mode === "playground" && to.showSkyGradient ? 1 : 0;
      sky.visible = (fromSky > 0 || toSky > 0) && !hdri?.backdrop;
      const currentFog =
        world.fog instanceof THREE.FogExp2 ? world.fog : new THREE.FogExp2(to.fogColor, 0);
      world.fog = currentFog;
      const fogStart = currentFog.color.clone();
      const fogTarget = new THREE.Color(to.fogColor);
      const fromFog = currentFog.density;
      const toFog = mode === "playground" ? to.fogDensity : 0;
      const toGrid = mode === "playground" && scene.ground === "grid" ? 0.26 : 0;
      floor.visible = mode !== "playground" || scene.ground !== "none";
      return (progress: number) => {
        for (const { current, start, target } of colorTargets)
          current.lerpColors(start, target, progress);
        sun.position.lerpVectors(fromSun, toSun, progress);
        sun.intensity = THREE.MathUtils.lerp(fromIntensity, to.sunIntensity, progress);
        ambient.intensity = THREE.MathUtils.lerp(fromAmbient, to.ambientIntensity, progress);
        renderer.toneMappingExposure = THREE.MathUtils.lerp(fromExposure, to.exposure, progress);
        gridMaterial.opacity = THREE.MathUtils.lerp(fromGrid, toGrid, progress);
        sun.shadow.radius = THREE.MathUtils.lerp(fromShadow, to.shadowSoftness, progress);
        skyMaterial.uniforms.strength.value = THREE.MathUtils.lerp(fromSky, toSky, progress);
        skyMaterial.uniforms.clouds.value = THREE.MathUtils.lerp(fromClouds, to.clouds, progress);
        skyMaterial.uniforms.stars.value = THREE.MathUtils.lerp(fromStars, to.stars, progress);
        skyMaterial.uniforms.sunDirection.value
          .subVectors(sun.position, sun.target.position)
          .normalize();
        sky.visible = skyMaterial.uniforms.strength.value > 0 && !hdri?.backdrop;
        currentFog.color.lerpColors(fogStart, fogTarget, progress);
        currentFog.density = THREE.MathUtils.lerp(fromFog, toFog, progress);
        if (progress >= 1 && toFog === 0) world.fog = null;
        if (progress >= 1) applyAmbient();
        water?.light(sun, world.fog instanceof THREE.FogExp2 ? world.fog : null, ambient);
      };
    },
    dispose() {
      removeTerrain();
      setWater(undefined);
      world.remove(ambient, sun, sun.target, floor, grid, sky);
      world.fog = null;
      world.environment = null;
      world.background = null;
      hdri = null;
      ambientEnvironment?.dispose();
      sun.dispose();
      floor.geometry.dispose();
      floorMaterial.dispose();
      grid.geometry.dispose();
      gridMaterial.dispose();
      sky.geometry.dispose();
      skyMaterial.dispose();
    },
  };
}
