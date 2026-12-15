import assert from "node:assert/strict";
import { test } from "node:test";
import { glb } from "../../tests/glb-builder.ts";
import { parseGlb } from "../shared/glb.ts";
import { orderTextureSets } from "./glb-texture-sets.ts";

const corners = { POSITION: [0, 0, 0, 1, 0, 0, 0, 1, 0] };
const palette = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
const light = [0, 0, 1, 0, 0, 1];
/** What Blender writes for a UV map nobody filled in. */
const empty = [0, 1, 0, 1, 0, 1];

type Part = { material?: number; sets: number[][] };

/** A GLB of one triangle per part, whose data lies in the file in the order it is named. */
function model(materials: unknown[], parts: Part[], extra: object = {}): Uint8Array {
  const data: number[][] = [];
  const add = (values: number[]) => data.push(values) - 1;
  const primitives = parts.map(({ material, sets }) => ({
    attributes: {
      ...Object.fromEntries(sets.map((values, set) => [`TEXCOORD_${set}`, add(values)])),
      POSITION: add(corners.POSITION),
    },
    ...(material !== undefined && { material }),
  }));
  const at = (index: number) => data.slice(0, index).reduce((sum, item) => sum + item.length, 0);
  return glb(
    {
      asset: { version: "2.0" },
      materials,
      meshes: primitives.map((primitive) => ({ primitives: [primitive] })),
      accessors: data.map((values, bufferView) => ({
        bufferView,
        componentType: 5126,
        count: 3,
        type: values.length === 9 ? "VEC3" : "VEC2",
      })),
      bufferViews: data.map((values, index) => ({
        buffer: 0,
        byteOffset: at(index) * 4,
        byteLength: values.length * 4,
      })),
      buffers: [{ byteLength: at(data.length) * 4 }],
      ...extra,
    },
    new Uint8Array(new Float32Array(data.flat()).buffer),
  );
}

/** Each part's attributes with the values behind them, and the materials. */
function read(bytes: Uint8Array) {
  const { document, binary } = parseGlb(bytes) as { document: any; binary: Uint8Array };
  const values = (index: number) => {
    const { bufferView, count, type } = document.accessors[index];
    const { byteOffset } = document.bufferViews[bufferView];
    const from = binary.byteOffset + byteOffset;
    const floats = new Float32Array(
      binary.buffer.slice(from, from + count * 4 * (type === "VEC3" ? 3 : 2)),
    );
    return [...floats].map((value) => Math.round(value * 1e4) / 1e4);
  };
  return {
    parts: document.meshes.map(({ primitives: [{ attributes }] }: any) =>
      Object.fromEntries(
        Object.entries(attributes).map(([name, index]) => [name, values(index as number)]),
      ),
    ),
    materials: document.materials,
    bytes: binary.length,
    document,
  };
}

const coloured = (texCoord: number) => ({
  pbrMetallicRoughness: { baseColorTexture: { index: 0, texCoord } },
});

test("a palette's set comes first, and the empty one before it leaves the file", () => {
  const given = model(
    [coloured(1)],
    [
      { material: 0, sets: [empty, palette] },
      { material: 0, sets: [light, palette] },
    ],
  );
  const { parts, materials, bytes, document } = read(orderTextureSets(given));
  assert.deepEqual(parts, [
    { ...corners, TEXCOORD_0: palette },
    // Nothing reads the second's other set, but someone filled it in.
    { ...corners, TEXCOORD_0: palette, TEXCOORD_1: light },
  ]);
  assert.deepEqual(materials, [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }]);
  assert.equal(bytes, read(given).bytes - empty.length * 4);
  assert.equal(document.buffers[0].byteLength, bytes);
  assert.equal(document.accessors.length, 5);
});

test("every texture of a material moves with its sets, in extensions and transforms too", () => {
  const given = model(
    [
      {
        normalTexture: { index: 1, texCoord: 3 },
        extensions: {
          KHR_materials_clearcoat: {
            clearcoatTexture: {
              index: 2,
              texCoord: 1,
              extensions: { KHR_texture_transform: { texCoord: 3, scale: [2, 2] } },
            },
          },
        },
        extras: { index: 5, texCoord: 1 },
      },
    ],
    [{ material: 0, sets: [light, palette, empty, light] }],
    { extensionsUsed: ["KHR_materials_clearcoat", "KHR_texture_transform"] },
  );
  const { parts, materials } = read(orderTextureSets(given));
  assert.deepEqual(parts, [
    { ...corners, TEXCOORD_0: palette, TEXCOORD_1: light, TEXCOORD_2: light },
  ]);
  assert.deepEqual(materials, [
    {
      normalTexture: { index: 1, texCoord: 1 },
      extensions: {
        KHR_materials_clearcoat: {
          clearcoatTexture: {
            index: 2,
            extensions: { KHR_texture_transform: { texCoord: 1, scale: [2, 2] } },
          },
        },
      },
      extras: { index: 5, texCoord: 1 },
    },
  ]);
});

test("a set is empty only where nothing reads it", () => {
  // One flat colour of a palette is one point of it.
  const flat = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
  const { parts } = read(
    orderTextureSets(
      model(
        [coloured(1), {}],
        [{ material: 0, sets: [empty, flat] }, { material: 1, sets: [empty] }, { sets: [light] }],
      ),
    ),
  );
  assert.deepEqual(parts, [
    { ...corners, TEXCOORD_0: flat },
    corners,
    { ...corners, TEXCOORD_0: light },
  ]);
});

test("a GLB that is in order, or that can't be changed safely, comes back as it is", () => {
  const same = (bytes: Uint8Array) => assert.equal(orderTextureSets(bytes), bytes);
  same(model([coloured(0)], [{ material: 0, sets: [palette, light] }]));
  // The second mesh has nothing under the number both would have to change.
  same(
    model(
      [coloured(1)],
      [
        { material: 0, sets: [light, palette] },
        { material: 0, sets: [light] },
      ],
    ),
  );
  for (const name of ["KHR_materials_variants", "KHR_draco_mesh_compression", "ACME_anything"])
    same(
      model([coloured(1)], [{ material: 0, sets: [empty, palette] }], { extensionsUsed: [name] }),
    );
});
