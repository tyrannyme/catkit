import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { kitTemplate } from "./kit-template.ts";
import { createGLTFLoader } from "./gltf-loader.ts";
import { selectedRevision, type Pack, type PlaygroundScene } from "@shared/pack.ts";
import type { PlaygroundResult } from "@shared/playground-agent.ts";
import { disposeModel } from "./model-thumbnail.tsx";
import { readModelBytes } from "./model-turnaround.ts";
import { createTerrainMeshes } from "./viewport-environment.ts";
import { applyInstanceColors, clearInstanceColors } from "./instance-colors.ts";
import { palettesFor } from "@shared/instance-colors.ts";
import { showcasePicture } from "@shared/store-pack.ts";
import { offscreenPlayground } from "./playground-runner.ts";

/**
 * Assembles a scene as it stands in the playground, terrain and water included, into
 * one GLB with no editing helpers, lights or camera. Hidden instances and scene support stay out.
 * Instances of a piece share its meshes, and its materials unless their colours
 * differ, so each is stored once.
 */
export async function assembleShowcaseScene(
  pack: Pack,
  scene: PlaygroundScene,
): Promise<ArrayBuffer> {
  const root = new THREE.Scene();
  root.name = scene.name;
  const kitIds = new Set(scene.objects.filter((o) => o.part).map((o) => o.modelId));
  const kits = new Map<string, ReturnType<typeof kitTemplate>>();
  const loaded = new Map<string, THREE.Group>();
  // Recoloured copies of a piece, by piece and colours: they own their materials.
  const recolored = new Map<string, THREE.Group>();
  try {
    for (const object of scene.objects) {
      if (object.hidden) continue;
      const model = pack.models.find((item) => item.id === object.modelId);
      const revision = model && selectedRevision(model);
      if (!model || model.role === "scene-support" || !revision) continue;
      let source = loaded.get(model.id);
      if (!source) {
        const bytes = await readModelBytes(pack.id, revision.path);
        const gltf = await createGLTFLoader().parseAsync(bytes.slice().buffer, "");
        source = gltf.scene;
        if (kitIds.has(model.id)) kits.set(model.id, kitTemplate(gltf));
        loaded.set(model.id, source);
      }
      if (object.part) source = kits.get(model.id)!(object.part).group;
      if (object.colors) {
        const key = JSON.stringify([model.id, object.part, object.colors]);
        let variant = recolored.get(key);
        if (!variant) {
          variant = cloneSkinned(source) as THREE.Group;
          const copies = new Map<THREE.Material, THREE.Material>();
          const own = (material: THREE.Material) =>
            copies.get(material) ?? copies.set(material, material.clone()).get(material)!;
          variant.traverse((node) => {
            if (node instanceof THREE.Mesh)
              node.material = Array.isArray(node.material)
                ? node.material.map(own)
                : own(node.material);
          });
          applyInstanceColors(
            variant,
            object.colors,
            palettesFor(pack.palettes, revision.paletteId),
          );
          recolored.set(key, variant);
        }
        source = variant;
      }
      const instance = cloneSkinned(source) as THREE.Group;
      instance.name = model.name;
      instance.position.fromArray(object.position);
      instance.rotation.set(...object.rotation);
      instance.scale.setScalar(object.scale);
      root.add(instance);
    }
    if (scene.terrain)
      for (const [index, mesh] of createTerrainMeshes(scene.terrain).entries()) {
        mesh.name = index ? "Terrain hills" : "Terrain";
        root.add(mesh);
      }
    if (scene.water) {
      const { water } = scene;
      const geometry =
        water.shape === "rectangle"
          ? new THREE.PlaneGeometry(water.width, water.depth)
          : new THREE.CircleGeometry(0.5, 96).scale(water.width, water.depth, 1);
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: water.color,
          roughness: 0.08,
          transparent: water.opacity < 1,
          opacity: water.opacity,
        }),
      );
      mesh.name = "Water";
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(water.center[0], water.level, water.center[1]);
      root.add(mesh);
    }
    return (await new GLTFExporter().parseAsync(root, { binary: true, trs: true })) as ArrayBuffer;
  } finally {
    for (const variant of recolored.values()) {
      clearInstanceColors(variant);
      variant.traverse((node) => {
        if (node instanceof THREE.Mesh)
          for (const material of [node.material].flat()) material.dispose();
      });
    }
    for (const source of loaded.values()) disposeModel(source);
    for (const child of root.children)
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        for (const material of [child.material].flat()) material.dispose();
      }
  }
}

/** The scene's GLB and its picture from the saved camera as base64, as the studio's window sends them. */
export async function exportShowcaseScene(
  pack: Pack,
  scene: PlaygroundScene,
): Promise<{ glb: string; picture: string }> {
  const draw = offscreenPlayground();
  if (!draw) throw new Error("The playground is not ready.");
  const drawn = (await draw(
    {
      requestId: crypto.randomUUID(),
      packId: pack.id,
      sceneId: scene.id,
      command: { type: "capture", ...showcasePicture },
    },
    new AbortController().signal,
  )) as PlaygroundResult;

  const bytes = new Uint8Array(await assembleShowcaseScene(pack, scene));
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return { glb: btoa(binary), picture: drawn.base64 };
}
