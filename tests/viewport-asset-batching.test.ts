import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { batchStaticAsset } from "../src/renderer/viewport-asset-batching.ts";
import { createViewportAssetLoader } from "../src/renderer/viewport-asset-loader.ts";

function triangle(uvOffset = 0): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3),
  );
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setAttribute(
    "uv",
    new THREE.Float32BufferAttribute([uvOffset, 0, uvOffset + 1, 0, uvOffset, 1], 2),
  );
  return geometry;
}

function verticesByMaterial(root: THREE.Object3D): string[] {
  const result: string[] = [];
  root.updateWorldMatrix(true, true);
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || !object.visible) return;
    const position = object.geometry.getAttribute("position");
    const normal = object.geometry.getAttribute("normal");
    const uv = object.geometry.getAttribute("uv");
    const index = object.geometry.index;
    for (let i = 0; i < (index?.count ?? position.count); i++) {
      const j = index?.getX(i) ?? i;
      const point = new THREE.Vector3()
        .fromBufferAttribute(position, j)
        .applyMatrix4(object.matrixWorld);
      const direction = new THREE.Vector3()
        .fromBufferAttribute(normal, j)
        .applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(object.matrixWorld));
      const values = [...point.toArray(), ...direction.toArray(), uv.getX(j), uv.getY(j)]
        .map((value) => value.toFixed(5))
        .join(",");
      result.push(`${(object.material as THREE.Material).name}:${values}`);
    }
  });
  return result.sort();
}

test("batching preserves positions, normals, UVs, materials, and world bounds", () => {
  const root = new THREE.Group();
  const nested = new THREE.Group();
  nested.rotation.z = Math.PI / 6;
  nested.position.set(3, 2, -1);
  root.add(nested);
  const oak = new THREE.MeshStandardMaterial({ color: "#876442" });
  oak.name = "oak";
  const iron = new THREE.MeshStandardMaterial({ color: "#303338" });
  iron.name = "iron";
  for (let i = 0; i < 3; i++) {
    const mesh = new THREE.Mesh(triangle(i), i === 2 ? iron : oak);
    mesh.position.x = i * 2;
    nested.add(mesh);
  }
  const firstSource = nested.children[0] as THREE.Mesh;
  let sourceDisposed = 0;
  firstSource.geometry.addEventListener("dispose", () => sourceDisposed++);
  const before = verticesByMaterial(root);
  const bounds = new THREE.Box3().setFromObject(root);
  assert.deepEqual(batchStaticAsset(root), { before: 3, after: 2 });
  assert.deepEqual(verticesByMaterial(root), before);
  const afterBounds = new THREE.Box3().setFromObject(root);
  assert.ok(afterBounds.min.distanceTo(bounds.min) < 1e-6);
  assert.ok(afterBounds.max.distanceTo(bounds.max) < 1e-6);
  assert.equal(sourceDisposed, 1);
  assert.equal(firstSource.geometry.getAttribute("position"), undefined);
  assert.equal(firstSource.layers.test(new THREE.Raycaster().layers), false);
});

test("unsafe meshes remain separate", () => {
  const root = new THREE.Group();
  const opaque = new THREE.MeshStandardMaterial();
  const transparent = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
  const transmissive = new THREE.MeshPhysicalMaterial({ transmission: 0.7 });
  const a = new THREE.Mesh(triangle(), opaque);
  const b = new THREE.Mesh(triangle(), opaque);
  b.scale.x = -1;
  const c = new THREE.Mesh(triangle(), transparent);
  const d = new THREE.Mesh(triangle(), transparent);
  const e = new THREE.Mesh(triangle(), transmissive);
  const f = new THREE.Mesh(triangle(), transmissive);
  root.add(a, b, c, d, e, f);
  assert.deepEqual(batchStaticAsset(root), { before: 6, after: 6 });
  assert.deepEqual(root.children, [a, b, c, d, e, f]);
});

test("batching retains children of mesh nodes", () => {
  const root = new THREE.Group();
  const material = new THREE.MeshStandardMaterial();
  const parent = new THREE.Mesh(triangle(), material);
  const child = new THREE.Mesh(triangle(), material);
  child.position.z = 2;
  parent.add(child);
  root.add(parent, new THREE.Mesh(triangle(), material));
  assert.deepEqual(batchStaticAsset(root), { before: 3, after: 3 });
  assert.equal(parent.children[0], child);
  assert.equal(parent.parent, root);
});

test("cached copies share geometry but isolate preview materials and disposal", async () => {
  const source = new THREE.Group();
  const material = new THREE.MeshStandardMaterial();
  source.add(new THREE.Mesh(triangle(), material), new THREE.Mesh(triangle(1), material));
  let reads = 0;
  let parseCount = 0;
  const loader = createViewportAssetLoader(
    async () => {
      reads++;
      return new Uint8Array(1);
    },
    async () => {
      parseCount++;
      return { scene: source, animations: [] } as never;
    },
  );
  const first = await loader.load("pack", "model.glb");
  const second = await loader.load("pack", "model.glb");
  assert.equal(reads, 1);
  assert.equal(parseCount, 1);
  const firstMesh = first.children.find(
    (child) => child instanceof THREE.Mesh && child.visible,
  ) as THREE.Mesh;
  const secondMesh = second.children.find(
    (child) => child instanceof THREE.Mesh && child.visible,
  ) as THREE.Mesh;
  assert.equal(
    first.children.filter((child) => child instanceof THREE.Mesh && child.visible).length,
    1,
  );
  assert.equal(firstMesh.geometry, secondMesh.geometry);
  assert.notEqual(firstMesh.material, secondMesh.material);
  (firstMesh.material as THREE.Material).opacity = 0.45;
  assert.equal((secondMesh.material as THREE.Material).opacity, 1);
  let geometryDisposed = 0;
  firstMesh.geometry.addEventListener("dispose", () => geometryDisposed++);
  const wrapper = new THREE.Group();
  wrapper.add(first);
  loader.dispose(wrapper);
  assert.equal(geometryDisposed, 0);
  loader.dispose(second);
  loader.destroy();
  await Promise.resolve();
  assert.equal(geometryDisposed, 1);
});

test("templates are prepared once before any copy loads, with frozen part matrices", async () => {
  const source = new THREE.Group();
  const part = new THREE.Mesh(triangle(), new THREE.MeshStandardMaterial());
  part.position.set(1, 2, 3);
  source.add(part);
  const prepared: THREE.Group[] = [];
  let release!: () => void;
  const loader = createViewportAssetLoader(
    async () => new Uint8Array(1),
    async () => ({ scene: source, animations: [] }) as never,
    (template) => {
      prepared.push(template);
      return new Promise<void>((resolve) => (release = resolve));
    },
  );
  let loaded = false;
  const copies = Promise.all([loader.load("pack", "a.glb"), loader.load("pack", "a.glb")]).then(
    (value) => ((loaded = true), value),
  );
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(prepared, [source]);
  assert.equal(loaded, false);
  release();
  const [first] = await copies;
  const copy = first.children[0]!;
  assert.equal(copy.matrixAutoUpdate, false);
  assert.deepEqual(copy.matrix.elements.slice(12, 15), [1, 2, 3]);
  assert.equal(first.matrixAutoUpdate, true, "the asset root still moves");

  const failing = createViewportAssetLoader(
    async () => new Uint8Array(1),
    async () => ({ scene: new THREE.Group(), animations: [] }) as never,
    async () => {
      throw new Error("No parallel shader compile.");
    },
  );
  assert.ok(await failing.load("pack", "b.glb"), "preparation failures do not block loading");
  loader.destroy();
  failing.destroy();
});

test("animated assets are loaded independently without batching", async () => {
  let parses = 0;
  const loader = createViewportAssetLoader(
    async () => new Uint8Array(1),
    async () => {
      parses++;
      const scene = new THREE.Group();
      scene.add(new THREE.Mesh(triangle(), new THREE.MeshStandardMaterial()));
      return { scene, animations: [new THREE.AnimationClip("move", 1, [])] } as never;
    },
  );
  const first = await loader.load("pack", "animated.glb");
  const second = await loader.load("pack", "animated.glb");
  assert.notEqual(first, second);
  assert.notEqual(
    (first.children[0] as THREE.Mesh).geometry,
    (second.children[0] as THREE.Mesh).geometry,
  );
  assert.equal(first.children.length, 1);
  assert.equal(second.children.length, 1);
  assert.equal(parses, 3);
  loader.dispose(first);
  loader.dispose(second);
  loader.destroy();
});

test("a viewport that moves to another pack frees the previous pack's templates once unused", async () => {
  const parsed: THREE.Group[] = [];
  const loader = createViewportAssetLoader(
    async () => new Uint8Array(1),
    async () => {
      const scene = new THREE.Group();
      scene.add(new THREE.Mesh(triangle(), new THREE.MeshStandardMaterial()));
      parsed.push(scene);
      return { scene, animations: [] } as never;
    },
  );
  const disposed = (root: THREE.Group) => {
    let freed = false;
    root.traverse((object) => {
      if (object instanceof THREE.Mesh)
        object.geometry.addEventListener("dispose", () => (freed = true));
    });
    return () => freed;
  };
  loader.retainPack("golems", ["helm.glb"]);
  const helm = await loader.load("golems", "helm.glb");
  const helmFreed = disposed(parsed[0]!);
  loader.retainPack("props", ["wand.glb"]);
  // Still shown, so its template stays.
  assert.equal(helmFreed(), false);
  const second = await loader.load("golems", "helm.glb");
  assert.equal(parsed.length, 1, "still cached while a copy is shown");
  loader.dispose(helm);
  await Promise.resolve();
  assert.equal(helmFreed(), false, "another copy still shows it");
  loader.dispose(second);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(helmFreed(), true, "freed once nothing shows it");
  await loader.load("golems", "helm.glb");
  assert.equal(parsed.length, 2, "loaded again when shown again");
  const wand = await loader.load("props", "wand.glb");
  loader.dispose(wand);
  assert.equal(parsed.length, 3);
  // The current pack's templates stay cached when nothing shows them.
  await loader.load("props", "wand.glb");
  assert.equal(parsed.length, 3);
  loader.destroy();
});

test("a pack's templates that nothing shows or selects are freed past the few most recent", async () => {
  const parsed = new Map<string, number>();
  const freed = new Set<string>();
  const loader = createViewportAssetLoader(
    async (_pack, path) => new TextEncoder().encode(path),
    async (bytes) => {
      const path = new TextDecoder().decode(bytes);
      parsed.set(path, (parsed.get(path) ?? 0) + 1);
      const geometry = triangle();
      geometry.addEventListener("dispose", () => freed.add(path));
      const scene = new THREE.Group();
      scene.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
      return { scene, animations: [] } as never;
    },
  );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  loader.retainPack("pack", ["rock.glb"]);
  loader.dispose(await loader.load("pack", "rock.glb"));
  const shown = await loader.load("pack", "rock-1.glb");
  // The agent's earlier versions of a model, each shown and then replaced.
  for (let version = 2; version <= 20; version++)
    loader.dispose(await loader.load("pack", `rock-${version}.glb`));
  await settle();
  assert.deepEqual([...freed].sort(), ["rock-2.glb", "rock-3.glb", "rock-4.glb"]);
  // A selected template stays however long ago it was shown, and a shown one stays.
  assert.equal(freed.has("rock.glb"), false);
  assert.equal(freed.has("rock-1.glb"), false);
  loader.dispose(await loader.load("pack", "rock-20.glb"));
  assert.equal(parsed.get("rock-20.glb"), 1, "a recent version is still cached");
  // Selecting another version lets the old one go like any other.
  loader.retainPack("pack", ["rock-20.glb"]);
  await settle();
  assert.equal(freed.has("rock.glb"), false, "the most recent of the unselected");
  assert.equal(freed.has("rock-5.glb"), true, "the oldest unselected makes room");
  loader.dispose(shown);
  await settle();
  assert.equal(freed.has("rock-1.glb"), false, "no longer shown: idle, and the most recent");
  loader.dispose(await loader.load("pack", "rock-2.glb"));
  assert.equal(parsed.get("rock-2.glb"), 2, "a freed version loads again when shown");
  loader.destroy();
});
