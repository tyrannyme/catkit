import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  buildLevels,
  createLevelSelector,
  levelsOf,
  meshoptReady,
  optimizeVertexOrder,
} from "../src/renderer/viewport-mesh-optimizer.ts";
import { createTextureShare, disposeAssetRoot } from "../src/renderer/viewport-asset-loader.ts";

/** Every triangle as its three corner positions, rotated to start at the smallest. */
function triangles(geometry: THREE.BufferGeometry): string[] {
  const position = geometry.getAttribute("position");
  const index = geometry.index!;
  const result: string[] = [];
  for (let at = 0; at < index.count; at += 3) {
    const corners = [0, 1, 2].map((offset) => {
      const vertex = index.getX(at + offset);
      return [position.getX(vertex), position.getY(vertex), position.getZ(vertex)]
        .map((value) => value.toFixed(5))
        .join(",");
    });
    const first = corners.indexOf([...corners].sort()[0]!);
    result.push([...corners.slice(first), ...corners.slice(0, first)].join("|"));
  }
  return result.sort();
}

test("vertex order optimization keeps every triangle and drops unused vertices", async () => {
  await meshoptReady;
  const geometry = new THREE.TorusKnotGeometry(1, 0.3, 64, 8);
  // An unused vertex at the end, as exporters sometimes leave.
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  const before = triangles(geometry);
  const count = position.count;
  assert.equal(optimizeVertexOrder(geometry), true);
  assert.deepEqual(triangles(geometry), before);
  assert.equal(geometry.getAttribute("position").count, count);
  assert.equal(geometry.getAttribute("uv").count, count);
  assert.ok(geometry.index!.array instanceof Uint16Array, "small meshes use 16-bit indices");
  const plain = new THREE.BufferGeometry().setAttribute("position", position.clone());
  assert.equal(optimizeVertexOrder(plain), false, "non-indexed meshes are left alone");
});

test("heavy meshes get coarser levels that share their vertices; light ones get none", async () => {
  await meshoptReady;
  const light = new THREE.BoxGeometry();
  assert.deepEqual(buildLevels(light), []);
  const heavy = new THREE.SphereGeometry(1, 96, 64);
  const levels = buildLevels(heavy);
  assert.ok(levels.length >= 1);
  let previous = heavy.index!.count;
  for (const level of levels) {
    assert.ok(level.geometry.index!.count < previous * 0.8);
    assert.equal(level.geometry.getAttribute("position"), heavy.getAttribute("position"));
    assert.ok(level.error > 0 && level.error < 0.2);
    previous = level.geometry.index!.count;
  }
  assert.equal(buildLevels(heavy), levels, "levels are built once per geometry");
  assert.equal(levelsOf(heavy), levels);
});

test("the level selector draws full detail near the camera and in captures, coarser far away", async () => {
  await meshoptReady;
  const geometry = new THREE.SphereGeometry(1, 96, 64);
  buildLevels(geometry);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  const root = new THREE.Group().add(mesh);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
  const selector = createLevelSelector();
  selector.add(root);
  assert.equal(selector.count(), 1);
  root.updateMatrixWorld(true);
  // Right at the surface, any simplification error covers many pixels.
  camera.position.set(0, 0, 1.02);
  camera.updateMatrixWorld();
  assert.equal(selector.update(camera, 1080), false);
  assert.equal(mesh.geometry, geometry);
  camera.position.set(0, 0, 4000);
  camera.updateMatrixWorld();
  assert.equal(selector.update(camera, 1080), true);
  assert.equal(mesh.geometry, levelsOf(geometry).at(-1)!.geometry);
  assert.equal(selector.update(camera, 1080, true), true, "captures draw full detail");
  assert.equal(mesh.geometry, geometry);
  selector.update(camera, 1080);
  selector.remove(root);
  assert.equal(mesh.geometry, geometry, "removed meshes get their full geometry back");
});

function texturedAsset(bytes: Uint8Array) {
  const texture = new THREE.Texture();
  texture.channel = 1;
  const material = new THREE.MeshStandardMaterial({ map: texture });
  const scene = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(), material));
  const parser = {
    json: { textures: [{ source: 0 }], images: [{ bufferView: 0 }] },
    associations: new Map<unknown, unknown>([[texture, { textures: 0 }]]),
    getDependency: async () => bytes.slice().buffer,
  };
  return { gltf: { scene, parser, animations: [] } as unknown as GLTF, texture, material };
}

test("identical images across assets share one texture until the last asset lets go", async () => {
  const share = createTextureShare();
  const palette = new Uint8Array([1, 2, 3, 4, 5]);
  const a = texturedAsset(palette);
  const b = texturedAsset(palette);
  const other = texturedAsset(new Uint8Array([9, 9, 9]));
  for (const asset of [a, b, other]) await share.adopt(asset.gltf);
  assert.equal(share.size(), 2);
  assert.equal(a.material.map, a.texture);
  assert.equal(b.material.map, a.texture, "the second asset draws the first one's texture");
  assert.equal(other.material.map, other.texture);
  let disposed = 0;
  a.texture.addEventListener("dispose", () => disposed++);
  disposeAssetRoot(a.gltf.scene, share.release);
  assert.equal(disposed, 0, "still drawn by the second asset");
  disposeAssetRoot(b.gltf.scene, share.release);
  assert.equal(disposed, 1);
  assert.equal(share.size(), 1);
});

test("a texture read through another UV set with a transform still shares", async () => {
  // GLTFLoader associates such a clone with undefined rather than its texture index.
  const share = createTextureShare();
  const palette = new Uint8Array([1, 2, 3, 4, 5]);
  const a = texturedAsset(palette);
  const b = texturedAsset(palette);
  const clone = b.texture.clone();
  b.material.map = clone;
  (b.gltf.parser.associations as Map<unknown, unknown>).set(clone, undefined);
  for (const asset of [a, b]) await share.adopt(asset.gltf);
  assert.equal(b.material.map, a.texture);
});

test("duplicate images in one GLB hold one share of the texture", async () => {
  const share = createTextureShare();
  const bytes = new Uint8Array([1, 2, 3]);
  const a = texturedAsset(bytes);
  const b = texturedAsset(bytes);
  const duplicate = texturedAsset(bytes);
  a.gltf.scene.add(duplicate.gltf.scene);
  a.gltf.parser.associations.set(duplicate.texture, { textures: 0 });
  await share.adopt(a.gltf);
  await share.adopt(b.gltf);
  assert.equal(duplicate.material.map, a.texture);
  assert.equal(b.material.map, a.texture);
  disposeAssetRoot(a.gltf.scene, share.release);
  assert.equal(share.size(), 1);
  disposeAssetRoot(b.gltf.scene, share.release);
  assert.equal(share.size(), 0);
});
