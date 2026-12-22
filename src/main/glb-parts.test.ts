import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AnimationMixer, Matrix4, type Object3D } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { parseGlb, writeGlb } from "../shared/glb.ts";
import { addGlbCollision } from "./glb-collision.ts";
import { mergeGlbParts, restoreGlbRig } from "./glb-parts.ts";
import { godotVersion, measureInGodot } from "./godot-check.ts";

type Manifest = {
  nodes: Array<{ name: string; children?: number[]; rotation?: number[]; scale?: number[] }>;
  skins?: unknown[];
};
const fixture = (name: string): Uint8Array =>
  fs.readFileSync(new URL(`../../fixtures/${name}.glb`, import.meta.url));
const manifest = (bytes: Uint8Array) => parseGlb(bytes).document as Manifest;

/** Where every named mesh is, at rest and through each clip. */
async function poses(bytes: Uint8Array): Promise<Map<string, Matrix4>> {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
  const { scene, animations } = await new GLTFLoader().parseAsync(buffer as ArrayBuffer, "");
  const found = new Map<string, Matrix4>();
  const look = (when: string) => {
    scene.updateMatrixWorld(true);
    scene.traverse((item: Object3D) => {
      if ("isMesh" in item) found.set(`${item.name} ${when}`, item.matrixWorld.clone());
    });
  };
  look("rest");
  for (const clip of animations) {
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(clip).play();
    for (let step = 0; step < 20; step++) {
      mixer.setTime((clip.duration * step) / 20);
      look(`${clip.name} ${step}`);
    }
    mixer.stopAllAction();
  }
  return found;
}

async function samePoses(before: Uint8Array, after: Uint8Array) {
  const [first, second] = [await poses(before), await poses(after)];
  assert.ok(first.size > 20);
  assert.deepEqual([...second.keys()].sort(), [...first.keys()].sort());
  for (const [key, matrix] of first)
    matrix.elements.forEach((value, at) => {
      const off = Math.abs(value - second.get(key)!.elements[at]!);
      assert.ok(off < 1e-5, `${key}: ${off}`);
    });
}

for (const [name, parts] of [
  ["hinged-door", ["handle", "leaf", "lintel", "post_l", "post_r"]],
  ["jointed-critter", ["body", "head", "leg_l", "leg_r"]],
] as const)
  test(`${name}: each part is one node as it was modelled, and moves as before`, async () => {
    const merged = mergeGlbParts(fixture(name));
    const { nodes, skins } = manifest(merged);
    assert.equal(skins, undefined);
    assert.deepEqual(nodes.map((node) => node.name).sort(), ["CatKit rig", ...parts].sort());
    for (const { rotation, scale } of nodes) {
      assert.deepEqual(rotation ?? [0, 0, 0, 1], [0, 0, 0, 1]);
      assert.deepEqual(scale ?? [1, 1, 1], [1, 1, 1]);
    }
    await samePoses(fixture(name), merged);
    // Back in a pack it has its joints and skin again, and leaves it the same.
    const restored = restoreGlbRig(merged);
    assert.equal(manifest(restored).skins?.length, 1);
    assert.ok(manifest(restored).nodes.some((node) => node.name === `${parts[0]}_joint`));
    await samePoses(merged, restored);
    await samePoses(merged, mergeGlbParts(restored));
  });

test("a part with a turn and a size of its own keeps them, and what hangs from it stays", async () => {
  const { document, binary } = parseGlb(fixture("hinged-door")) as {
    document: Manifest;
    binary: Uint8Array;
  };
  const turn = (name: string, change: object) =>
    Object.assign(
      document.nodes.find((node) => node.name === name)!,
      change,
    );
  // The leaf carries the handle.
  turn("leaf", { rotation: [0.5, 0.5, 0.5, 0.5], scale: [2, 2, 2] });
  turn("post_l", { rotation: [0.1, 0.3, 0.3, 0.9], scale: [1, 3, 1] });
  const source = writeGlb(document, binary);
  const merged = mergeGlbParts(source);
  assert.equal(manifest(merged).nodes.length, 6);
  await samePoses(source, merged);

  // Scaled unevenly, it would skew the handle: these two stay as they are, the rest merge.
  turn("leaf", { scale: [1, 3, 1] });
  const uneven = writeGlb(document, binary);
  const names = manifest(mergeGlbParts(uneven)).nodes.map((node) => node.name);
  assert.ok(names.includes("leaf_joint") && !names.includes("post_r_joint"), names.join());
  await samePoses(uneven, mergeGlbParts(uneven));
});

test("a skeleton that bends a mesh, and a model without clips, stay as they are", () => {
  for (const name of ["skinned-worm", "humanoid-adult", "lantern", "cart"]) {
    const bytes = fixture(name);
    assert.equal(mergeGlbParts(bytes), bytes, name);
    assert.equal(restoreGlbRig(bytes), bytes, name);
  }
});

const godot = await godotVersion().catch(() => undefined);
test(
  "Godot plays the merged parts as it did the joints, each with its collision",
  { skip: godot ? false : "Godot is not installed" },
  async (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-parts-"));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const door = fixture("hinged-door");
    const inputs = [door, mergeGlbParts(door)].map((bytes, index) => {
      const file = path.join(folder, `${index}.glb`);
      fs.writeFileSync(file, addGlbCollision(bytes).bytes);
      return { id: String(index), file };
    });
    const [before, after] = (await measureInGodot(inputs)).measurements;
    const summary = ({ clips, collision, triangles }: typeof before & object) => ({
      clips: clips!.map(({ name, move, turn, lowest }) =>
        [name, ...[move, turn, lowest].map((value) => Math.abs(value).toFixed(3))].join(" "),
      ),
      shapes: collision!.shapes.map(({ body, part, drift }) => [
        body,
        part,
        drift?.move.toFixed(3),
      ]),
      triangles,
    });
    assert.deepEqual(after!.importErrors, []);
    assert.deepEqual(summary(after!), summary(before!));
    assert.ok(after!.clips!.every((clip) => clip.turn > 90));
  },
);

test("a part named like the model leaves the model its name", async (t) => {
  const named = (bytes: Uint8Array, name: string) =>
    manifest(mergeGlbParts(bytes, name)).nodes.map((node) => node.name);
  const before = manifest(fixture("lantern")).nodes.map((node) => node.name);
  assert.ok(before.includes("lantern"));
  const after = named(fixture("lantern"), "lantern");
  assert.ok(after.includes("lantern_part"), String(after));
  assert.ok(!after.includes("lantern"));
  assert.deepEqual(named(fixture("lantern"), "lamp"), before);
  // A moving part takes its name only once it is one node.
  assert.ok(named(fixture("hinged-door"), "leaf").includes("leaf_part"));
  // A bone keeps its name: engines know a humanoid's by them.
  const humanoid = fixture("humanoid-adult");
  assert.ok(named(humanoid, "Hips").includes("Hips"));
  if (!(await godotVersion().catch(() => undefined))) return t.skip("no Godot");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-names-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const pieces = ["lantern", "cart", "hinged-door"].map((name) => {
    const file = path.join(directory, `${name}.glb`);
    fs.writeFileSync(file, addGlbCollision(mergeGlbParts(fixture(name), name)).bytes);
    return { id: name, file };
  });
  const file = path.join(directory, "kept.glb");
  fs.writeFileSync(file, addGlbCollision(mergeGlbParts(fixture("lantern"), "lantern", true)).bytes);
  pieces.push({ id: "lantern_root", file });
  for (const { id, rootName } of (await measureInGodot(pieces)).measurements)
    assert.equal(rootName, id);
});
