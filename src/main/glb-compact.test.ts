import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { validateBytes } from "gltf-validator";
import { accessorView } from "../shared/glb-complexity.ts";
import { parseGlb, writeGlb } from "../shared/glb.ts";
import { compactGlb, releaseGlb } from "./glb-compact.ts";
import { restoreGlbRig } from "./glb-parts.ts";

function sample() {
  const values: number[] = [];
  const accessors: object[] = [];
  const bufferViews: object[] = [];
  const add = (width: number, data: number[], bounds = {}) => {
    const bufferView =
      bufferViews.push({ buffer: 0, byteOffset: values.length * 4, byteLength: data.length * 4 }) -
      1;
    values.push(...data);
    return (
      accessors.push({
        bufferView,
        componentType: 5126,
        type: width === 1 ? "SCALAR" : "VEC" + width,
        count: data.length / width,
        ...bounds,
      }) - 1
    );
  };
  const primitive = (material: number) => ({
    material,
    attributes: {
      POSITION: add(3, [0, 0, 0, 0.1, 0, 0, 0, 1, 0], {
        min: [0, 0, 0],
        max: [Math.fround(0.1), 1, 0],
      }),
      NORMAL: add(3, [0, 0, 1, 0, 0, 1, 0, 0, 1]),
      COLOR_0: add(3, [1, 0, 0, 0, 1, 0, 0, 0, material]),
      TEXCOORD_0: add(2, [0, 0, 1, 0, 0, 1]),
    },
    targets: [
      {
        POSITION: add(3, [0, 0, 0, 0, material, 0, 0, 0, 0], {
          min: [0, 0, 0],
          max: [0, material, 0],
        }),
      },
    ],
  });
  const primitives = [primitive(0), primitive(1)];
  const clip = (name: string, dx: number) => {
    const input = add(1, [0, 1], { min: [0], max: [1] });
    return {
      name,
      extras: { loop: true },
      channels: ["translation", "scale"].map((path, sampler) => ({
        sampler,
        target: { node: 0, path },
      })),
      samplers: [
        { input, output: add(3, [0, 0, 0, dx, 0, 0]) },
        { input, output: add(3, [1, 1, 1, 1, 1, 1]) },
      ],
    };
  };
  const animations = [clip("Push", 1), clip("Hold", 0)];
  const binary = new Uint8Array(new Float32Array(values).buffer);
  const document = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    scene: 0,
    nodes: [{ mesh: 0, name: "Slide", extras: { grip: 1 } }],
    materials: [{ name: "Steel" }, { name: "Glass" }],
    meshes: [{ primitives, extras: { targetNames: ["Bend"] } }],
    animations,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binary.length }],
  };
  return writeGlb(document, binary);
}

test("materials share only identical vertices including colours and morph targets", async () => {
  const source = sample();
  const packed = compactGlb(source);
  assert.ok(packed.length < source.length);
  const { document: doc, binary } = parseGlb(packed) as { document: any; binary: Uint8Array };
  const [first, second] = doc.meshes[0].primitives;
  assert.deepEqual(first.attributes, second.attributes);
  assert.deepEqual(first.targets, second.targets);
  const position = doc.accessors[first.attributes.POSITION];
  assert.equal(position.count, 5);
  assert.deepEqual(position.max, [0.1, 1, 0]);
  assert.equal(doc.accessors[second.indices].componentType, 5121);
  const indices = accessorView(doc, binary, second.indices)!;
  assert.deepEqual(
    [0, 1, 2].map((i) => indices.read(i, 0)),
    [0, 3, 4],
  );
  assert.equal(accessorView(doc, binary, second.attributes.COLOR_0)!.read(4, 2), 1);
  assert.equal(accessorView(doc, binary, second.targets[0].POSITION)!.read(3, 1), 1);
  const { issues } = await validateBytes(packed);
  assert.equal(issues.numErrors, 0, JSON.stringify(issues));
});

test("a clip that resets another clip's motion keeps the channel and shares its timeline", () => {
  const packed = compactGlb(sample());
  const { document: doc, binary } = parseGlb(packed) as { document: any; binary: Uint8Array };
  assert.deepEqual(doc.nodes[0].extras, { grip: 1 });
  for (const [i, clip] of doc.animations.entries()) {
    assert.deepEqual(clip.extras, { loop: true });
    assert.deepEqual(clip.channels, [{ sampler: 0, target: { node: 0, path: "translation" } }]);
    assert.equal(clip.samplers.length, 1);
    assert.equal(clip.samplers[0].input, doc.animations[0].samplers[0].input);
    assert.equal(accessorView(doc, binary, clip.samplers[0].output)!.read(1, 0), i === 0 ? 1 : 0);
  }
});

test("compact releases keep valid skins, images, morphs and collision", async () => {
  for (const name of ["cart", "hinged-door", "expressive-head", "skinned-worm", "humanoid-adult"]) {
    const source = fs.readFileSync(new URL(`../../fixtures/${name}.glb`, import.meta.url));
    const { bytes, collision } = releaseGlb(source, name);
    assert.ok(collision);
    const { issues } = await validateBytes(bytes);
    assert.equal(issues.numErrors, 0, name + " " + JSON.stringify(issues));
  }
});

test("a compact clip shared by two parts survives import and another release", async () => {
  const { document: doc, binary } = parseGlb(sample()) as { document: any; binary: Uint8Array };
  doc.nodes.push(
    { name: "Handle", mesh: 0 },
    { name: "Rig", extras: { catkit_rig: true }, children: [0, 1] },
  );
  doc.scenes[0].nodes = [2];
  for (const clip of doc.animations)
    clip.channels.push({ sampler: 0, target: { node: 1, path: "translation" } });
  const compact = compactGlb(writeGlb(doc, binary));
  const { bytes } = releaseGlb(restoreGlbRig(compact), "drawer", "none");
  const { issues } = await validateBytes(bytes);
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages.slice(0, 3)));
  const packed = parseGlb(bytes) as { document: any; binary: Uint8Array };
  for (const [i, clip] of packed.document.animations.entries()) {
    assert.equal(clip.channels.length, 2);
    assert.equal(clip.samplers.length, 1);
    assert.equal(
      accessorView(packed.document, packed.binary, clip.samplers[0].output)!.read(1, 0),
      i === 0 ? 1 : 0,
    );
  }
});

test("transforms and material factors are written as short as binary32 allows", () => {
  const { document: doc, binary } = parseGlb(sample()) as { document: any; binary: Uint8Array };
  doc.nodes[0].translation = [Math.fround(0.3), 0, 0];
  doc.nodes[0].rotation = [0, 0, 0, 1];
  doc.nodes[0].scale = [1, 1, 1];
  doc.materials[0].pbrMetallicRoughness = {
    baseColorFactor: [0.9646862745285034, 0.28744083642959595, 0.027320891618728638, 1],
    roughnessFactor: 0.8199999928474426,
  };
  doc.materials[0].extras = { exact: 0.8199999928474426 };
  const packed = parseGlb(compactGlb(writeGlb(doc, binary))).document as any;
  assert.deepEqual(packed.nodes[0].translation, [0.3, 0, 0]);
  assert.equal("rotation" in packed.nodes[0], false);
  assert.equal("scale" in packed.nodes[0], false);
  const { baseColorFactor, roughnessFactor } = packed.materials[0].pbrMetallicRoughness;
  assert.deepEqual(baseColorFactor, [0.9646863, 0.28744084, 0.027320892, 1]);
  assert.equal(roughnessFactor, 0.82);
  assert.deepEqual(packed.materials[0].extras, { exact: 0.8199999928474426 });
});
