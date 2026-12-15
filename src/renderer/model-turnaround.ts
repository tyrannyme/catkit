import * as THREE from "three";
import { createGLTFLoader } from "./gltf-loader.ts";
import { assertDevice, canvasFrame, gpuIdle, offscreenRenderer } from "./viewport-renderer.ts";
import type { ModelRevision } from "@shared/pack.ts";
import { disposeModel } from "./model-thumbnail.tsx";
import { viewportHost } from "./viewport-host.ts";

const TILE = 512;
const BACKGROUND = "#f2f0ea";

/** glTF faces +Z. Top is seen from above with the front at the bottom. */
const VIEWS = [
  { label: "Front", direction: [0, 0, 1], up: [0, 1, 0] },
  { label: "Side", direction: [1, 0, 0], up: [0, 1, 0] },
  { label: "Back", direction: [0, 0, -1], up: [0, 1, 0] },
  { label: "Top", direction: [0, 1, 0], up: [0, 0, -1] },
] as const;

/** Orange guides through the origin show where the base and footprint centre should sit. */
function originGuides(length: number): THREE.LineSegments {
  const geometry = new THREE.BufferGeometry().setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [-length, 0, 0, length, 0, 0, 0, 0, -length, 0, 0, length, 0, 0, 0, 0, length, 0],
      3,
    ),
  );
  const material = new THREE.LineBasicMaterial({
    color: 0xd9480f,
    depthTest: false,
    transparent: true,
    opacity: 0.75,
  });
  const lines = new THREE.LineSegments(geometry, material);
  lines.renderOrder = 1;
  return lines;
}

/**
 * Renders front, side, back and top orthographic views at one shared scale in a
 * 2 × 2 sheet, and returns the PNG as base64.
 */
export async function renderTurnaround(bytes: Uint8Array): Promise<string> {
  const gltf = await createGLTFLoader().parseAsync(bytes.slice().buffer, "");
  const guides = originGuides(1);
  try {
    gltf.scene.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(gltf.scene, true);
    if (bounds.isEmpty()) throw new Error("Model has no visible geometry.");
    const centre = bounds.getCenter(new THREE.Vector3());
    const distance = Math.max(bounds.getSize(new THREE.Vector3()).length(), 1) * 2;
    const corners = [bounds.min, bounds.max].flatMap((x) =>
      [bounds.min, bounds.max].flatMap((y) =>
        [bounds.min, bounds.max].map((z) => new THREE.Vector3(x.x, y.y, z.z)),
      ),
    );

    const cameras = VIEWS.map((view) => {
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, distance * 2);
      camera.up.fromArray(view.up);
      camera.position
        .copy(centre)
        .addScaledVector(new THREE.Vector3().fromArray(view.direction), distance);
      camera.lookAt(centre);
      camera.updateMatrixWorld();
      const projected = new THREE.Box3().setFromPoints(
        corners.map((corner) => corner.clone().applyMatrix4(camera.matrixWorldInverse)),
      );
      return { view, camera, projected };
    });
    // One scale for every view, so the sheet shows true proportions.
    const half =
      Math.max(
        ...cameras.flatMap(({ projected }) => [
          projected.max.x - projected.min.x,
          projected.max.y - projected.min.y,
        ]),
      ) * 0.62;
    guides.scale.setScalar(half * 4);

    const scene = new THREE.Scene();
    scene.add(gltf.scene, guides, new THREE.HemisphereLight(0xffffff, 0x9ca3af, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 2);
    scene.add(key, key.target);
    key.target.position.copy(centre);

    const renderer = await offscreenRenderer();
    assertDevice(renderer);
    renderer.setSize(TILE, TILE, false);
    renderer.toneMappingExposure = 1.15;
    renderer.setClearColor(BACKGROUND, 1);

    const sheet = document.createElement("canvas");
    sheet.width = TILE * 2;
    sheet.height = TILE * 2;
    const context = sheet.getContext("2d");
    if (!context) throw new Error("Could not create the turnaround image.");
    for (const [index, { view, camera, projected }] of cameras.entries()) {
      const x = (projected.min.x + projected.max.x) / 2;
      const y = (projected.min.y + projected.max.y) / 2;
      Object.assign(camera, { left: x - half, right: x + half, top: y + half, bottom: y - half });
      camera.updateProjectionMatrix();
      // Light from over the viewer's left shoulder in every view.
      key.position
        .copy(camera.position)
        .add(new THREE.Vector3(-1, 1.5, 0).applyQuaternion(camera.quaternion).multiplyScalar(half));
      renderer.render(scene, camera);
      const frame = canvasFrame(renderer);
      const left = (index % 2) * TILE;
      const top = Math.floor(index / 2) * TILE;
      const image = await frame;
      context.drawImage(image, left, top);
      image.close();
      context.fillStyle = "#3f3f46";
      context.font = "600 22px system-ui, sans-serif";
      context.fillText(view.label, left + 18, top + 34);
    }
    context.strokeStyle = "#d4d0c6";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(TILE, 0);
    context.lineTo(TILE, TILE * 2);
    context.moveTo(0, TILE);
    context.lineTo(TILE * 2, TILE);
    context.stroke();
    // A device lost mid-sheet leaves blank tiles; they must not be saved for the reviewer.
    await gpuIdle(renderer);
    assertDevice(renderer);
    const url = sheet.toDataURL("image/png");
    return url.slice(url.indexOf(",") + 1);
  } finally {
    disposeModel(gltf.scene);
    guides.geometry.dispose();
    (guides.material as THREE.Material).dispose();
  }
}

/** The version's saved turnaround, rendered and saved first if there isn't one yet. */
export async function ensureTurnaround(
  packId: string,
  modelId: string,
  revision: ModelRevision,
  bytes?: Uint8Array,
): Promise<string> {
  const saved = await window.catkit.findTurnaround(packId, modelId, revision.id);
  if (saved) return saved;
  bytes ??= await readModelBytes(packId, revision.path);
  return window.catkit.saveTurnaround(packId, modelId, revision.id, await renderTurnaround(bytes));
}

export function readModelBytes(packId: string, path: string): Promise<Uint8Array> {
  return viewportHost().readAssetBytes(packId, path);
}
