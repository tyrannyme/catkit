import type { PlaygroundScene } from "./pack.ts";

export function createEmptyScene(name: string): PlaygroundScene {
  return {
    id: crypto.randomUUID(),
    name,
    objects: [],
    background: "cream",
    ground: "plain",
    lighting: "studio",
    camera: [5.5, 4.5, 7],
  };
}

export function duplicateScene(source: PlaygroundScene, name: string): PlaygroundScene {
  const scene = structuredClone(source);
  scene.id = crypto.randomUUID();
  scene.name = name;
  return scene;
}
