import * as THREE from "three";
import { castFromEveryLayer, softenShadow } from "./viewport-shadows.ts";
import type { PlaygroundScene } from "../shared/pack.ts";
import { sceneLightsSchema, type SceneLight } from "../shared/scene-lights.ts";

type LocalLight = THREE.PointLight | THREE.SpotLight;
/** Local lights illuminate the real model materials and terrain in every render/capture path. */
export function createViewportLights(world: THREE.Scene) {
  const lights = new Map<string, LocalLight>();
  const remove = (id: string, light: LocalLight) => {
    world.remove(light);
    if (light instanceof THREE.SpotLight) world.remove(light.target);
    light.dispose();
    lights.delete(id);
  };
  const apply = (light: LocalLight, settings: SceneLight) => {
    light.name = settings.name;
    light.position.set(...settings.position);
    light.color.set(settings.color);
    light.intensity = settings.intensity;
    light.distance = settings.distance;
    light.decay = settings.decay;
    const shadows = settings.castShadow && settings.enabled !== false;
    if (light.castShadow && !shadows) {
      light.shadow.dispose();
      light.shadow.map = null;
      light.shadow.mapPass = null;
    }
    light.castShadow = shadows;
    light.visible = settings.enabled !== false;
    light.shadow.mapSize.set(512, 512);
    light.shadow.camera.near = 0.05;
    light.shadow.camera.far = settings.distance;
    light.shadow.camera.updateProjectionMatrix();
    light.shadow.bias = -0.0002;
    light.shadow.normalBias = 0.008;
    light.shadow.radius = 2;
    if (light instanceof THREE.SpotLight && settings.type === "spot") {
      light.target.position.set(...settings.target);
      light.angle = settings.angle;
      light.penumbra = settings.penumbra;
    }
  };
  return {
    update(scene: PlaygroundScene, mode: string) {
      // Validate before allocating GPU resources, including for imported packs.
      const settings = mode === "playground" ? sceneLightsSchema.parse(scene.lights ?? []) : [];
      const ids = new Set(settings.map((light) => light.id));
      for (const [id, light] of lights) if (!ids.has(id)) remove(id, light);
      for (const settingsLight of settings) {
        let light = lights.get(settingsLight.id);
        if (light && light instanceof THREE.SpotLight !== (settingsLight.type === "spot")) {
          remove(settingsLight.id, light);
          light = undefined;
        }
        if (!light) {
          light = settingsLight.type === "spot" ? new THREE.SpotLight() : new THREE.PointLight();
          // Point lights keep three's cube-map filter.
          if (light instanceof THREE.SpotLight) softenShadow(light.shadow);
          else castFromEveryLayer(light.shadow);
          lights.set(settingsLight.id, light);
          world.add(light);
          if (light instanceof THREE.SpotLight) world.add(light.target);
        }
        apply(light, settingsLight);
      }
    },
    dispose() {
      for (const [id, light] of lights) remove(id, light);
    },
  };
}
