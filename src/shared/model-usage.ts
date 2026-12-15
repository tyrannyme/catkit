import type { Pack } from "./pack.ts";

export type SceneUsage = { sceneId: string; sceneName: string; count: number };

/**
 * Where the models are placed: each scene that uses any of them and how many of its
 * objects do, most used first. Deleting the models removes those objects too.
 */
export function sceneUsage(pack: Pick<Pack, "scenes">, modelIds: Iterable<string>): SceneUsage[] {
  const ids = new Set(modelIds);
  return pack.scenes
    .map((scene) => ({
      sceneId: scene.id,
      sceneName: scene.name,
      count: scene.objects.filter((object) => ids.has(object.modelId)).length,
    }))
    .filter((usage) => usage.count > 0)
    .sort((a, b) => b.count - a.count);
}
