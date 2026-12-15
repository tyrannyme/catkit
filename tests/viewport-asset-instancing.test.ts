import { createModelWireframeOverlay } from "../src/renderer/viewport-model-wireframe.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  createViewportAssetInstancing,
  registerInstanceMaterial,
} from "../src/renderer/viewport-asset-instancing.ts";
import { createViewportAssetLoader } from "../src/renderer/viewport-asset-loader.ts";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";

/** What `renderer.compileAsync` leaves on a template's materials (RenderObject's dispose listener). */
const compile = (material: THREE.Material) => material.addEventListener("dispose", () => {});

function fixture(
  count = 4,
  source: THREE.Material = new THREE.MeshStandardMaterial({ color: "#69913f" }),
) {
  const world = new THREE.Scene();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  geometry.clearGroups();
  const roots = Array.from({ length: count }, (_, index) => {
    const root = new THREE.Group();
    const appearance = new THREE.Group();
    root.add(appearance);
    const material = source.clone() as THREE.MeshStandardMaterial;
    registerInstanceMaterial(material, source);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    appearance.add(mesh);
    root.position.x = index * 2;
    world.add(root);
    return { root, appearance, mesh };
  });
  const instances = createViewportAssetInstancing(world);
  return {
    world,
    geometry,
    source,
    roots,
    instances,
    sync: () => instances.sync(roots.map((item) => item.root)),
  };
}

test("repeated cached meshes use one GPU draw while originals retain picking and bounds", () => {
  const f = fixture();
  const before = new THREE.Box3().setFromObject(f.roots[1]!.root);
  assert.deepEqual(f.sync(), { batches: 1, instances: 4, drawsSaved: 3, matrixUploads: 4 });
  const batch = f.world.children.find(
    (item): item is THREE.InstancedMesh => item instanceof THREE.InstancedMesh,
  )!;
  assert.equal(batch.geometry, f.geometry);
  assert.equal(batch.count, 4);
  assert.equal(batch.castShadow, true);
  assert.ok(f.roots.every(({ mesh }) => !mesh.visible));
  assert.ok(before.equals(new THREE.Box3().setFromObject(f.roots[1]!.root)));
  const ray = new THREE.Raycaster(new THREE.Vector3(2, 0, 5), new THREE.Vector3(0, 0, -1));
  assert.equal(ray.intersectObject(f.roots[1]!.root, true)[0]!.object, f.roots[1]!.mesh);
  assert.equal(f.sync().matrixUploads, 0, "idle sync never reuploads matrices");
  f.roots[1]!.appearance.scale.set(0.8, 1.2, 0.8);
  f.roots[1]!.root.rotation.y = 0.6;
  assert.equal(f.sync().matrixUploads, 1, "only the moving/pop-animation pose is uploaded");
  const matrix = new THREE.Matrix4();
  batch.getMatrixAt(1, matrix);
  matrix.elements.forEach((value, index) =>
    assert.ok(Math.abs(value - f.roots[1]!.mesh.matrixWorld.elements[index]!) < 1e-6),
  );
  f.instances.dispose();
  assert.ok(f.roots.every(({ mesh }) => mesh.visible));
});

for (const transparent of [true, false]) {
  test(`repeated frames keep their ${transparent ? "transparent" : "opaque"} panes across syncs`, () => {
    const f = fixture(2);
    const pane = new THREE.MeshStandardMaterial({ transparent });
    for (const { mesh } of f.roots) {
      const material = pane.clone();
      registerInstanceMaterial(material, pane);
      mesh.add(new THREE.Mesh(f.geometry, material));
    }
    for (let sync = 1; sync <= 2; sync++) {
      f.sync();
      let visible = 0;
      f.world.traverseVisible((object) => {
        if (object instanceof THREE.InstancedMesh) visible += object.count;
        else if (object instanceof THREE.Mesh) visible++;
      });
      assert.equal(visible, 4, `two frames and two panes on sync ${sync}`);
    }
    f.instances.dispose();
  });
}

test("unsupported or independently edited copies fall back without changing appearance", () => {
  const f = fixture(5);
  f.sync();
  f.roots[0]!.root.scale.x = -1;
  f.roots[1]!.mesh.material.transparent = true;
  f.roots[2]!.mesh.material.color.set("#ff0000");
  assert.deepEqual(f.sync(), { batches: 1, instances: 2, drawsSaved: 1, matrixUploads: 2 });
  assert.ok(f.roots.slice(0, 3).every(({ mesh }) => mesh.visible));
  f.roots[3]!.root.visible = false;
  assert.equal(f.sync().batches, 0);
  assert.ok(f.roots.every(({ mesh }) => mesh.visible));
  const ordinary = new THREE.Mesh(f.geometry, f.source);
  const root = new THREE.Group();
  root.add(ordinary);
  f.world.add(root);
  assert.equal(
    f.instances.sync([root]).batches,
    0,
    "unregistered animated/custom import path is untouched",
  );
  assert.equal(ordinary.visible, true);
  f.instances.dispose();
});

test("hiding and revealing a repeated root updates the shared GPU draw", () => {
  const f = fixture(3);
  assert.equal(f.sync().instances, 3);
  const batch = f.world.children.find(
    (item): item is THREE.InstancedMesh => item instanceof THREE.InstancedMesh,
  )!;
  f.roots[0]!.root.visible = false;
  assert.equal(f.sync().instances, 2);
  assert.equal(batch.count, 2);
  assert.equal(f.roots[0]!.mesh.visible, true, "the hidden hierarchy retains its source mesh");
  f.roots[0]!.root.visible = true;
  assert.equal(f.sync().instances, 3);
  assert.equal(batch.count, 3);
  f.instances.dispose();
});

test("instance retirement owns only its buffers/material, never cached geometry or textures", () => {
  const f = fixture(2);
  f.sync();
  const batch = f.world.children.find(
    (item): item is THREE.InstancedMesh => item instanceof THREE.InstancedMesh,
  )!;
  let batchDisposed = 0,
    materialDisposed = 0,
    geometryDisposed = 0;
  batch.addEventListener("dispose", () => batchDisposed++);
  (batch.material as THREE.Material).addEventListener("dispose", () => materialDisposed++);
  f.geometry.addEventListener("dispose", () => geometryDisposed++);
  f.instances.remove(f.roots[0]!.root);
  assert.ok(!f.world.children.includes(batch), "out of the scene at once");
  assert.equal(batchDisposed, 0, "kept for when the scene wants it back");
  assert.equal(geometryDisposed, 0);
  assert.ok(f.roots.every(({ mesh }) => mesh.visible));
  f.world.remove(f.roots[0]!.root);
  assert.equal(f.instances.sync([f.roots[1]!.root]).batches, 0);
  f.instances.dispose();
  assert.equal(batchDisposed, 1);
  assert.equal(materialDisposed, 1);
  assert.equal(geometryDisposed, 0);
});

test("a retired batch comes back as itself, shaders and all, when it still fits", () => {
  const f = fixture(2);
  f.sync();
  const batch = f.world.children.find(
    (item): item is THREE.InstancedMesh => item instanceof THREE.InstancedMesh,
  )!;
  f.instances.remove(f.roots[0]!.root);
  f.sync();
  assert.ok(f.world.children.includes(batch));
  assert.equal(f.instances.batches()[0], batch);
  f.instances.dispose();
});

test("a retired batch too small for the group is replaced", () => {
  const f = fixture(2);
  f.sync();
  const batch = f.world.children.find(
    (item): item is THREE.InstancedMesh => item instanceof THREE.InstancedMesh,
  )!;
  let disposed = 0;
  batch.addEventListener("dispose", () => disposed++);
  f.instances.remove(f.roots[0]!.root);
  const copy = f.roots[0]!.root.clone();
  f.world.add(copy);
  const copies = [f.roots[0]!.root, f.roots[1]!.root, copy];
  assert.equal(f.instances.sync(copies).instances, 3);
  assert.equal(disposed, 1);
  assert.notEqual(f.instances.batches()[0], batch);
  f.instances.dispose();
});

test("a model's textures stay sharp where one direction is squeezed more than the other", async () => {
  const loader = createViewportAssetLoader(
    async () => new Uint8Array(1),
    async () => {
      const root = new THREE.Group();
      const strip = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
      root.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 0.5), strip));
      return { scene: root, animations: [] } as unknown as GLTF;
    },
  );
  const root = await loader.load("pack", "sign.glb");
  const { material } = root.children[0] as THREE.Mesh<
    THREE.PlaneGeometry,
    THREE.MeshStandardMaterial
  >;
  assert.ok(material.map!.anisotropy >= 8);
  loader.dispose(root);
  loader.destroy();
});

test("cached GLB loader copies opt in to instancing with one parse and separate editable materials", async () => {
  let parses = 0;
  const loader = createViewportAssetLoader(
    async () => new Uint8Array(1),
    async () => {
      parses++;
      const root = new THREE.Group();
      const geometry = new THREE.BoxGeometry();
      geometry.clearGroups();
      root.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
      return { scene: root, animations: [] } as unknown as GLTF;
    },
  );
  const roots = await Promise.all([
    loader.load("pack", "tree.glb"),
    loader.load("pack", "tree.glb"),
  ]);
  assert.equal(parses, 1);
  const world = new THREE.Scene();
  world.add(...roots);
  const instances = createViewportAssetInstancing(world);
  assert.equal(instances.sync(roots).drawsSaved, 1);
  instances.dispose();
  for (const root of roots) loader.dispose(root);
  loader.destroy();
});

test("copies of a template whose shaders were compiled still share one draw", async () => {
  const loader = createViewportAssetLoader(
    async () => new Uint8Array(1),
    async () => {
      const root = new THREE.Group();
      const geometry = new THREE.BoxGeometry();
      geometry.clearGroups();
      root.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
      return { scene: root, animations: [] } as unknown as GLTF;
    },
    // As the viewport's compile step does, through renderer.compileAsync.
    async (template) =>
      template.traverse((object) => {
        if (object instanceof THREE.Mesh) compile(object.material);
      }),
  );
  const roots = await Promise.all([1, 2, 3].map(() => loader.load("pack", "rock.glb")));
  const world = new THREE.Scene();
  world.add(...roots);
  const instances = createViewportAssetInstancing(world);
  assert.deepEqual(instances.sync(roots), {
    batches: 1,
    instances: 3,
    drawsSaved: 2,
    matrixUploads: 3,
  });
  // A copy the renderer drew on its own gets a listener too; that is no edit either.
  for (const root of roots)
    root.traverse((object) => {
      if (object instanceof THREE.Mesh) compile(object.material);
    });
  assert.equal(instances.sync(roots).instances, 3);
  instances.dispose();
  for (const root of roots) loader.dispose(root);
  loader.destroy();
});

test("a change to any drawn field of a copy's material takes it out of its batch", () => {
  const changed = (value: unknown): unknown => {
    if (value === null) return 1;
    if (value instanceof THREE.Color) return new THREE.Color(value.r === 0.3 ? 0.6 : 0.3, 0.2, 0.1);
    if (value instanceof THREE.Vector2) return value.clone().addScalar(1);
    if (value instanceof THREE.Euler) return value.clone().set(1, 0, 0);
    if (Array.isArray(value)) return [...value, 1];
    if (typeof value === "number") return Number.isFinite(value) ? value + 1 : 1;
    if (typeof value === "boolean") return !value;
    if (typeof value === "string") return `${value}x`;
    if (value && typeof value === "object") return { ...value, CHANGED: "" };
    throw new Error(`No change for ${String(value)}`);
  };
  const skipped = new Set(["uuid", "name", "version", "userData", "_listeners"]);
  for (const Material of [
    THREE.MeshBasicMaterial,
    THREE.MeshStandardMaterial,
    THREE.MeshPhysicalMaterial,
  ]) {
    const template = new Material();
    compile(template);
    const fields = Object.keys(template).filter(
      (key) => !skipped.has(key) && !/^is[A-Z]/.test(key),
    );
    assert.ok(fields.length > 60, `${Material.name} lists its fields`);
    for (const field of fields) {
      const f = fixture(3, template);
      f.sync();
      const material = f.roots[0]!.mesh.material as unknown as Record<string, unknown>;
      material[field] = changed(material[field]);
      const stats = f.instances.sync(f.roots.map((item) => item.root));
      assert.equal(stats.instances, 2, `${Material.name}.${field} edited leaves the batch`);
      assert.equal(f.roots[0]!.mesh.visible, true, `${Material.name}.${field} draws on its own`);
      f.instances.dispose();
    }
  }
});

test("a compiled template's copy leaves its batch when its colour changes", () => {
  const source = new THREE.MeshStandardMaterial({ color: "#69913f" });
  compile(source);
  const f = fixture(3, source);
  assert.equal(f.sync().instances, 3);
  f.roots[1]!.mesh.material.color.set("#ff0000");
  assert.equal(f.sync().instances, 2);
  assert.equal(f.roots[1]!.mesh.visible, true);
  f.roots[1]!.mesh.material.color.set("#69913f");
  assert.equal(f.sync().instances, 3, "back in once it matches again");
  f.instances.dispose();
});

test("hiding a copy's parent takes its instance out of the batch", () => {
  const f = fixture(3);
  const batch = (f.sync(), f.instances.batches()[0]!);
  f.roots[2]!.appearance.visible = false;
  assert.equal(f.sync().instances, 2);
  assert.equal(batch.count, 2);
  assert.equal(f.roots[2]!.mesh.visible, true, "the source keeps its own visibility");
  f.instances.dispose();
});

test("moving a copy updates its instance matrix and only its", () => {
  const f = fixture(3);
  f.sync();
  const batch = f.instances.batches()[0]!;
  f.roots[2]!.root.position.set(5, 1, -3);
  assert.equal(f.sync().matrixUploads, 1);
  const matrix = new THREE.Matrix4();
  batch.getMatrixAt(2, matrix);
  assert.ok(matrix.equals(f.roots[2]!.mesh.matrixWorld));
  f.instances.dispose();
});

test("wireframe includes instanced source triangles and restores their visibility", () => {
  const f = fixture(2);
  f.sync();
  const { root, mesh } = f.roots[0]!;
  assert.equal(mesh.visible, false);
  const overlay = createModelWireframeOverlay(root, f.instances);
  assert.equal(overlay.overlays.length, 1);
  assert.equal(overlay.overlays[0]!.geometry, mesh.geometry);
  assert.equal(overlay.overlays[0]!.visible, true);
  assert.equal(mesh.visible, false);
  assert.equal(f.instances.batches()[0]!.visible, true);
  overlay.dispose();
  f.instances.dispose();
});
