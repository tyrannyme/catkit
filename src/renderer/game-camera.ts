import * as THREE from "three";
import { gameSheetSize, type GameCameraInput } from "../shared/playground-agent.ts";
import { createGLTFLoader } from "./gltf-loader.ts";
import { disposeModel } from "./model-thumbnail.tsx";
import { viewportHost } from "./viewport-host.ts";
import { assertDevice, canvasFrame, createRenderer, gpuIdle } from "./viewport-renderer.ts";

/** The GLB's own maps, at their original resolution even when a texel is smaller than a pixel. */
function nearest(object: THREE.Object3D) {
  if (object instanceof THREE.Light) object.visible = false;
  if (!(object instanceof THREE.Mesh)) return;
  for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
    for (const map of Object.values(material)) {
      if (!(map instanceof THREE.Texture)) continue;
      map.minFilter = map.magFilter = THREE.NearestFilter;
      map.generateMipmaps = false;
      map.needsUpdate = true;
    }
  }
}

export async function renderGameCamera(input: GameCameraInput, signal: AbortSignal) {
  const { packId, paths, command } = input;
  const { width, height, fov, distances } = command;
  const sheet = Object.assign(document.createElement("canvas"), gameSheetSize(input));
  const context = sheet.getContext("2d");
  if (!context) throw new Error("Could not create the game camera sheet.");
  context.imageSmoothingEnabled = false;
  const renderer = createRenderer({ antialias: false });
  await renderer.init();
  try {
    renderer.setSize(width, height, false);
    renderer.setClearColor("#777777", 1);
    const scene = new THREE.Scene();
    const key = new THREE.DirectionalLight(0xffffff, 2);
    key.position.set(-1, 1.5, 1);
    scene.add(key, new THREE.HemisphereLight(0xffffff, 0x9ca3af, 1.6));
    const loader = createGLTFLoader();
    for (const [row, path] of paths.entries()) {
      signal.throwIfAborted();
      const bytes = await viewportHost().readAssetBytes(packId, path);
      const { scene: model } = await loader.parseAsync(bytes.slice().buffer, "");
      try {
        model.traverse(nearest);
        scene.add(model);
        const bounds = new THREE.Box3().setFromObject(model, true);
        if (bounds.isEmpty()) throw new Error("Model has no visible geometry.");
        const centre = bounds.getCenter(new THREE.Vector3());
        const depth = bounds.max.z - centre.z;
        for (const [column, distance] of distances.entries()) {
          signal.throwIfAborted();
          // glTF faces +Z. Keep the camera level and never auto-fit a clipped model.
          const camera = new THREE.PerspectiveCamera(
            fov,
            width / height,
            Math.min(0.01, distance / 10),
            distance + depth + 1,
          );
          camera.position.copy(centre);
          camera.position.z += distance;
          renderer.render(scene, camera);
          const image = await canvasFrame(renderer);
          context.drawImage(image, column * width, row * height);
          image.close();
        }
      } finally {
        scene.remove(model);
        disposeModel(model);
      }
    }
    await gpuIdle(renderer);
    assertDevice(renderer);
    return { base64: sheet.toDataURL("image/png").split(",")[1]! };
  } finally {
    renderer.dispose();
  }
}
