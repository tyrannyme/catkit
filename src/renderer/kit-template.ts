import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { sceneKit } from "../shared/scene-kit.ts";

/** Keep the loader's node indices. Three sanitises names and splits multi-material meshes. */
export function kitTemplate(gltf: GLTF) {
  const nodes = new Map<number, THREE.Object3D>();
  gltf.scene.traverse((child) => {
    const index = gltf.parser.associations.get(child)?.nodes;
    if (index !== undefined) nodes.set(index, child);
  });
  const kit = sceneKit(gltf.parser.json);
  const templates = new Map<string, THREE.Group>();
  return (name: string) => {
    const piece = kit.part(name);
    let group = templates.get(name);
    if (!group) {
      const branch = nodes.get(piece.root)?.clone();
      if (!branch) throw new Error("Missing kit part: " + name);
      branch.position.set(0, 0, 0);
      branch.updateMatrix();
      group = new THREE.Group().add(branch);
      templates.set(name, group);
    }
    return { group, spots: piece.spots };
  };
}
