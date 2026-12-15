import { useEffect, useState } from "react";
import { Box } from "@/icons.tsx";
import * as THREE from "three";
import { createGLTFLoader } from "./gltf-loader.ts";
import { assertDevice, canvasBlob, gpuIdle, offscreenRenderer } from "./viewport-renderer.ts";
import type { PackModel } from "@shared/pack.ts";
import { selectedRevision } from "@shared/pack.ts";

interface ModelThumbnailProps {
  packId: string;
  model: PackModel;
  className?: string;
}

const THUMBNAIL_SIZE = 256;
// Object URLs of small WebP images, one per model file shown this session.
const thumbnailCache = new Map<string, Promise<string>>();
// The ones that have finished, so a card shown again has its image in its first render:
// no flash of the placeholder, no effects and no second render.
const finished = new Map<string, string>();
let renderQueue: Promise<void> = Promise.resolve();
// How many mounted thumbnails are on screen and waiting for each image.
const waiting = new Map<string, number>();

class Skipped extends Error {}

// Thumbnails are decoration; let the playground and other visible work go first.
const idle = () =>
  new Promise<void>((resolve) => requestIdleCallback(() => resolve(), { timeout: 2000 }));

/** Free a model's GPU resources. With `keepMaterials`, materials are returned undisposed. */
export function disposeModel(root: THREE.Object3D, keepMaterials = false): THREE.Material[] {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value);
      }
    }
  });

  for (const geometry of geometries) geometry.dispose();
  for (const texture of textures) texture.dispose();
  if (keepMaterials) return [...materials];
  for (const material of materials) material.dispose();
  return [];
}

function frameModel(camera: THREE.OrthographicCamera, bounds: THREE.Box3): void {
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const distance = Math.max(size.length(), 1);
  camera.position
    .copy(center)
    .add(new THREE.Vector3(1.8, 1.35, 2.2).normalize().multiplyScalar(distance));
  camera.lookAt(center);
  camera.updateMatrixWorld();

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const point = new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse);
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
      }
    }
  }

  const halfExtent = Math.max((maxX - minX) / 2, (maxY - minY) / 2, 0.01) * 1.18;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  camera.left = centerX - halfExtent;
  camera.right = centerX + halfExtent;
  camera.top = centerY + halfExtent;
  camera.bottom = centerY - halfExtent;
  camera.near = Math.max(0.001, distance * 0.001);
  camera.far = distance * 5 + 1;
  camera.updateProjectionMatrix();
}

// three.js deletes a shader program once no material uses it, so disposing each model
// right after its render recompiled the same shaders for every thumbnail. Geometry and
// textures go at once; the materials stay until the next render, keeping the programs.
let previousMaterials: THREE.Material[] = [];

async function renderThumbnail(packId: string, path: string): Promise<Blob> {
  await idle();
  const bytes = await window.catkit.readAssetBytes(packId, path);
  const gltf = await createGLTFLoader().parseAsync(bytes.slice().buffer, "");
  let rendered = false;
  try {
    gltf.scene.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(gltf.scene);
    if (bounds.isEmpty()) throw new Error("Model has no visible geometry.");

    const scene = new THREE.Scene();
    scene.add(gltf.scene);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x9ca3af, 1.8));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
    keyLight.position.set(-3, 7, 6);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.7);
    fillLight.position.set(5, 2, -4);
    scene.add(fillLight);

    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
    frameModel(camera, bounds);
    const renderer = await offscreenRenderer();
    assertDevice(renderer);
    renderer.setSize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, false);
    renderer.toneMappingExposure = 1.2;
    renderer.setClearColor(0x000000, 0);
    renderer.render(scene, camera);
    rendered = true;
    const image = canvasBlob(renderer);
    void image.catch(() => undefined);
    // A device lost mid-render leaves a blank image; it must not be cached as the model.
    await gpuIdle(renderer);
    assertDevice(renderer);
    return await image;
  } finally {
    for (const material of previousMaterials) material.dispose();
    previousMaterials = disposeModel(gltf.scene, rendered);
  }
}

async function loadThumbnail(packId: string, path: string, key: string): Promise<string> {
  const saved = await window.catkit.readThumbnail(packId, path);
  if (saved) return URL.createObjectURL(new Blob([saved], { type: "image/webp" }));

  const job = renderQueue.then(() => {
    // Scrolled away before its turn: draw it when it shows again instead.
    if (!waiting.get(key)) throw new Skipped();
    return renderThumbnail(packId, path);
  });
  renderQueue = job.then(
    () => undefined,
    () => undefined,
  );
  const image = await job;
  void window.catkit
    .saveThumbnail(packId, path, new Uint8Array(await image.arrayBuffer()))
    .catch(() => undefined);
  return URL.createObjectURL(image);
}

function getThumbnail(packId: string, path: string): Promise<string> {
  const key = `${packId}\0${path}`;
  const cached = thumbnailCache.get(key);
  if (cached) return cached;

  const job = loadThumbnail(packId, path, key);
  thumbnailCache.set(key, job);
  void job.then(
    (image) => finished.set(key, image),
    () => {
      if (thumbnailCache.get(key) === job) thumbnailCache.delete(key);
    },
  );
  return job;
}

// One observer for every thumbnail: only the ones on screen load.
const visibilityListeners = new WeakMap<Element, (visible: boolean) => void>();
let visibilityObserver: IntersectionObserver | undefined;

function observeVisibility(element: Element, listener: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    listener(true);
    return () => undefined;
  }
  visibilityObserver ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) visibilityListeners.get(entry.target)?.(entry.isIntersecting);
    },
    { rootMargin: "200px" },
  );
  visibilityListeners.set(element, listener);
  visibilityObserver.observe(element);
  return () => {
    visibilityObserver?.unobserve(element);
    visibilityListeners.delete(element);
  };
}

function ThumbnailImage({ image, classNames }: { image: string; classNames: string }) {
  return (
    <div className={`${classNames} model-thumbnail--ready`}>
      <img src={image} alt="" decoding="async" draggable={false} />
    </div>
  );
}

/** A thumbnail not drawn yet: it loads once on screen, then shows the image. */
function PendingThumbnail({
  packId,
  path,
  classNames,
}: {
  packId: string;
  path: string;
  classNames: string;
}) {
  const key = `${packId}\0${path}`;
  const [image, setImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const loaded = failed || image !== null;

  useEffect(() => {
    if (!element || loaded) return;
    const stop = observeVisibility(element, setVisible);
    return () => {
      stop();
      setVisible(false);
    };
  }, [element, loaded]);

  useEffect(() => {
    if (!visible || loaded) return;
    let current = true;
    waiting.set(key, (waiting.get(key) ?? 0) + 1);
    void getThumbnail(packId, path).then(
      (result) => {
        if (current) setImage(result);
      },
      (error: unknown) => {
        if (!current) return;
        // Skipped just as this one came back on screen: ask again.
        if (error instanceof Skipped) setAttempt((count) => count + 1);
        else setFailed(true);
      },
    );
    return () => {
      current = false;
      const count = (waiting.get(key) ?? 1) - 1;
      if (count > 0) waiting.set(key, count);
      else waiting.delete(key);
    };
  }, [attempt, key, loaded, packId, path, visible]);

  if (image) return <ThumbnailImage image={image} classNames={classNames} />;
  if (failed) {
    return (
      <div
        className={`${classNames} model-thumbnail--error`}
        role="img"
        aria-label="3D preview unavailable"
      >
        <span>Preview unavailable</span>
      </div>
    );
  }
  return (
    <div
      ref={setElement}
      className={`${classNames} model-thumbnail--loading`}
      role="img"
      aria-label="Loading 3D preview"
    />
  );
}

export function ModelThumbnail({ packId, model, className }: ModelThumbnailProps) {
  const path = selectedRevision(model)?.path;
  const classNames = ["model-thumbnail", className].filter(Boolean).join(" ");
  if (!path) {
    return (
      <div
        className={`${classNames} model-thumbnail--empty`}
        role="img"
        aria-label="No 3D file added"
      >
        <Box size={22} strokeWidth={1.5} aria-hidden="true" />
        <span>No 3D file</span>
      </div>
    );
  }
  const key = `${packId}\0${path}`;
  const image = finished.get(key);
  if (image) return <ThumbnailImage image={image} classNames={classNames} />;
  return <PendingThumbnail key={key} packId={packId} path={path} classNames={classNames} />;
}
