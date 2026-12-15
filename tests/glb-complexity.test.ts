import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { inspectGlbComplexity } from "../src/shared/glb-complexity.ts";

function glb(document: unknown, binary = new Uint8Array()): Uint8Array {
  const json = Buffer.from(JSON.stringify(document));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const binaryLength = Math.ceil(binary.length / 4) * 4;
  const total = 12 + 8 + jsonLength + (binary.length ? 8 + binaryLength : 0);
  const bytes = Buffer.alloc(total);
  bytes.write("glTF", 0);
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(total, 8);
  bytes.writeUInt32LE(jsonLength, 12);
  bytes.write("JSON", 16);
  json.copy(bytes, 20);
  bytes.fill(0x20, 20 + json.length, 20 + jsonLength);
  if (binary.length) {
    bytes.writeUInt32LE(binaryLength, 20 + jsonLength);
    bytes.write("BIN\0", 24 + jsonLength);
    Buffer.from(binary).copy(bytes, 28 + jsonLength);
  }
  return bytes;
}

test("counts scene mesh uses, triangle modes, and exported POSITION vertices", () => {
  const result = inspectGlbComplexity(
    glb({
      scene: 0,
      scenes: [{ nodes: [0, 1] }],
      nodes: [
        { name: "Two copies", mesh: 0, children: [2] },
        { name: "Strip", mesh: 1 },
        { name: "Another copy", mesh: 0 },
        { name: "Orphan", mesh: 2 },
      ],
      meshes: [
        { primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] },
        { primitives: [{ attributes: { POSITION: 2 }, mode: 5, material: 1 }] },
        { primitives: [{ attributes: { POSITION: 3 } }] },
      ],
      accessors: [{ count: 8 }, { count: 12 }, { count: 6 }, { count: 900 }],
      materials: [{}, {}],
    }),
  );
  assert.equal(result.triangles, 12); // Two indexed copies and one triangle strip.
  assert.equal(result.exportedVertices, 14);
  assert.equal(result.primitivePasses, 3);
  assert.equal(result.meshInstances, 3);
  assert.equal(result.uniqueMaterials, 2);
  assert.deepEqual(
    result.parts.map((part) => part.name),
    ["Two copies", "Another copy", "Strip"],
  );
});

test("counts embedded image data and identifies instancing limits", () => {
  const result = inspectGlbComplexity(
    glb(
      {
        scenes: [{ nodes: [0] }],
        nodes: [
          { mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 2 } } } },
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
        accessors: [{ count: 3 }, { count: 3 }, { count: 4 }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 5 }],
        images: [{ bufferView: 0, mimeType: "image/png" }],
      },
      Uint8Array.of(1, 2, 3, 4, 5),
    ),
  );
  assert.equal(result.triangles, 1);
  assert.equal(result.embeddedImageBytes, 5);
  assert.equal(result.images, 1);
  assert.match(result.warnings.join(" "), /GPU instance repetitions/);
});

test("applies node transforms to exported accessor bounds", () => {
  const result = inspectGlbComplexity(
    glb({
      scenes: [{ nodes: [0] }],
      nodes: [{ translation: [10, 0, 0], scale: [2, 3, 4], mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ count: 3, min: [-1, -2, 0], max: [1, 2, 5] }],
    }),
  );
  assert.deepEqual(result.dimensions, [4, 12, 20]);
});

test("places skinned meshes by their joints, ignoring the mesh node's transform", () => {
  // Two vertices 1 m apart, bound to one joint. As Blender exports a Mixamo rig, the
  // mesh and joint sit under a centimetre armature node scaled 0.01, the vertices are
  // already in metres and the inverse bind matrix undoes the joint's placement and scale.
  const positions = new Float32Array([0, 0, 0, 0, 1, 0]);
  const joints = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]);
  const weights = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0]);
  const inverseBind = new Float32Array([100, 0, 0, 0, 0, 100, 0, 0, 0, 0, 100, 0, 0, -50, 0, 1]);
  const binary = new Uint8Array(24 + 8 + 8 + 64);
  binary.set(new Uint8Array(positions.buffer), 0);
  binary.set(joints, 24);
  binary.set(weights, 32);
  binary.set(new Uint8Array(inverseBind.buffer), 40);
  const document = (jointTranslation: number[]) => ({
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "Armature", scale: [0.01, 0.01, 0.01], children: [1, 2] },
      { name: "Body", mesh: 0, skin: 0 },
      { name: "Hips", translation: jointTranslation },
    ],
    skins: [{ joints: [2], inverseBindMatrices: 3 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        type: "VEC3",
        count: 2,
        min: [0, 0, 0],
        max: [0, 1, 0],
      },
      { bufferView: 1, componentType: 5121, type: "VEC4", count: 2 },
      { bufferView: 2, componentType: 5121, type: "VEC4", count: 2, normalized: true },
      { bufferView: 3, componentType: 5126, type: "MAT4", count: 1 },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 24 },
      { buffer: 0, byteOffset: 24, byteLength: 8 },
      { buffer: 0, byteOffset: 32, byteLength: 8 },
      { buffer: 0, byteOffset: 40, byteLength: 64 },
    ],
  });
  const atBind = inspectGlbComplexity(glb(document([0, 50, 0]), binary));
  assert.deepEqual(atBind.dimensions, [0, 1, 0]);
  assert.deepEqual(atBind.bounds, { min: [0, 0, 0], max: [0, 1, 0] });
  // A joint resting 1 m (100 armature units) above its bind place carries the mesh with it.
  const raised = inspectGlbComplexity(glb(document([0, 150, 0]), binary));
  assert.ok(
    Math.abs(raised.bounds!.min[1] - 1) < 1e-6 && Math.abs(raised.bounds!.max[1] - 2) < 1e-6,
  );
});

test("measures a skinned mesh about as fast as a plain one", () => {
  // 200,000 vertices on two joints; the renderer measures models while the person waits.
  const count = 200_000;
  const positions = new Float32Array(count * 3).map((_, i) => (i % 3 === 1 ? (i % 997) / 997 : 0));
  const joints = new Uint8Array(count * 4).map((_, i) => (i % 4 === 1 ? 1 : 0));
  const weights = new Float32Array(count * 4).map((_, i) =>
    i % 4 === 0 ? 0.6 : i % 4 === 1 ? 0.4 : 0,
  );
  const inverseBind = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ]);
  const chunks = [positions, joints, weights, inverseBind].map(
    (array) => new Uint8Array(array.buffer),
  );
  const binary = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  const bufferViews = [];
  let offset = 0;
  for (const chunk of chunks) {
    binary.set(chunk, offset);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: chunk.length });
    offset += chunk.length;
  }
  const position = {
    bufferView: 0,
    componentType: 5126,
    type: "VEC3",
    count,
    min: [0, 0, 0],
    max: [0, 1, 0],
  };
  const plain = glb(
    {
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [position],
      bufferViews,
    },
    binary,
  );
  const skinned = glb(
    {
      scenes: [{ nodes: [0] }],
      nodes: [{ children: [1, 2, 3] }, { mesh: 0, skin: 0 }, {}, {}],
      skins: [{ joints: [2, 3], inverseBindMatrices: 3 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
      accessors: [
        position,
        { bufferView: 1, componentType: 5121, type: "VEC4", count },
        { bufferView: 2, componentType: 5126, type: "VEC4", count },
        { bufferView: 3, componentType: 5126, type: "MAT4", count: 2 },
      ],
      bufferViews,
    },
    binary,
  );
  const median = (bytes: Uint8Array) => {
    const times = [0, 1, 2, 3, 4].map(() => {
      const start = performance.now();
      inspectGlbComplexity(bytes);
      return performance.now() - start;
    });
    return times.sort((a, b) => a - b)[2]!;
  };
  median(plain);
  median(skinned);
  assert.ok(median(skinned) < 5 * median(plain) + 5, "skinned measuring is far slower than plain");
  assert.deepEqual(inspectGlbComplexity(skinned).bounds, inspectGlbComplexity(plain).bounds);
});

test("measures bounds from vertices, so rotated parts do not inflate them", () => {
  // A triangle with corners on the unit circle, turned 45° about Y.
  const positions = new Float32Array([1, 0, 0, -1, 0, 0, 0, 1, 1]);
  const turn = Math.sin(Math.PI / 8);
  const result = inspectGlbComplexity(
    glb(
      {
        scenes: [{ nodes: [0] }],
        nodes: [{ rotation: [0, turn, 0, Math.cos(Math.PI / 8)], mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            type: "VEC3",
            count: 3,
            min: [-1, 0, 0],
            max: [1, 1, 1],
          },
        ],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
        materials: [{}],
      },
      new Uint8Array(positions.buffer),
    ),
  );
  const round = (values: number[]) => values.map((value) => Math.round(value * 1000) / 1000 || 0);
  // The accessor box's corners reach √2 from the axis once turned; the vertices do not.
  assert.deepEqual(round(result.dimensions!), [2.121, 1, 2.121]);
  assert.deepEqual(round(result.bounds!.min), [-0.707, 0, -0.707]);
  assert.deepEqual(round(result.bounds!.max), [0.707, 1, 0.707]);
  assert.equal(result.untexturedMaterials, 1);
});

test("only flags missing UVs on primitives whose material requests a texture", () => {
  const result = inspectGlbComplexity(
    glb({
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0 }, { mesh: 1 }],
      meshes: [
        { primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
        { primitives: [{ attributes: { POSITION: 0 }, material: 1 }] },
      ],
      accessors: [{ count: 3 }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, {}],
    }),
  );
  assert.equal(result.warnings.filter((warning) => warning.includes("UV")).length, 1);
  assert.match(result.warnings.join(" "), /1 textured mesh part lacks/);
});

test("a texture that repeats over a surface isn't counted with the atlases", () => {
  const scaled = { KHR_texture_transform: { scale: [0.5, 0.5] } };
  const result = inspectGlbComplexity(
    glb({
      meshes: [
        { primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 0 }, material: 0 }] },
        { primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 0 }, material: 1 }] },
      ],
      accessors: [{ count: 3 }],
      materials: [
        { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
        { pbrMetallicRoughness: { baseColorTexture: { index: 1, extensions: scaled } } },
      ],
    }),
  );
  assert.deepEqual(
    [result.uniqueMaterials, result.tilingMaterials, result.colorTextures],
    [2, 1, 1],
  );
});

test("reads a project GLB fixture without rendering it", () => {
  const fixture = fs.readFileSync(new URL("../fixtures/cart.glb", import.meta.url));
  const result = inspectGlbComplexity(fixture);
  assert.equal(result.triangles, 608);
  assert.equal(result.primitivePasses, 3);
  assert.equal(result.uniqueMaterials, 1);
  assert.equal(result.images, 1);
  assert.ok(result.embeddedImageBytes > 0);
});
