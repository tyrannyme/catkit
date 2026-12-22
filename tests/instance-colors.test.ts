import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { afterEach, beforeEach, mock, test } from "node:test";
import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import inspect from "../agent/tools/playground_context.ts";
import { glbColorSlotReport, glbColorSlots } from "../agent/lib/glb-palette.ts";
import { modelColorSlots } from "../src/main/color-slots.ts";
import { inspectGlbComplexity } from "../src/shared/glb-complexity.ts";
import {
  addModel,
  addRevision,
  createPack,
  getPack,
  savePalette,
  setScene,
} from "../src/main/store.ts";
import {
  atlasSwatches,
  hexToHsv,
  hsvToHex,
  isPaletteEntry,
  mergeInstanceColors,
  paintSwatch,
  palettesFor,
  pickedColor,
  recolorObjects,
  sharedOverride,
  swatchName,
  swatchTones,
  type Rgb,
} from "../src/shared/instance-colors.ts";
import type { ProjectPalette } from "../src/shared/project-palette.ts";
import { applyInstanceColors, clearInstanceColors } from "../src/renderer/instance-colors.ts";
import { createViewportAssetInstancing } from "../src/renderer/viewport-asset-instancing.ts";
import { createViewportAssetLoader } from "../src/renderer/viewport-asset-loader.ts";
import { glb } from "./glb-builder.ts";
import { studioTest } from "./studio-window.ts";

const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;

const palette: ProjectPalette = {
  id: crypto.randomUUID(),
  name: "Pawn",
  colors: [
    { name: "Body", color: "#c84a3a", shadow: "#7a2a22", highlight: "#f08070" },
    { name: "Trim", color: "#2a6ad0", shadow: "#1a3a80", highlight: "#80b0f0" },
    { name: "Face", color: "#202028" },
  ],
};

/** The atlas as catkit_make_palette paints it, highlight row first as a PNG stores it. */
function atlas(colors = palette.colors, strip = 32) {
  const width = colors.length * strip;
  const data = new Uint8Array(width * 64 * 4);
  for (let y = 0; y < 64; y++) {
    const t = Math.max(0, Math.min(1, (y - 2) / 59));
    for (let x = 0; x < width; x++) {
      const entry = colors[Math.floor(x / strip)]!;
      const [low, mid, high] = [
        entry.shadow ?? entry.color,
        entry.color,
        entry.highlight ?? entry.color,
      ].map(rgb);
      const [a, b, f] = t <= 0.5 ? [low!, mid!, t * 2] : [mid!, high!, t * 2 - 1];
      const at = ((63 - y) * width + x) * 4;
      data.set([...a.map((value, c) => Math.round(value + (b[c]! - value) * f)), 255], at);
    }
  }
  return { width, height: 64, data };
}

function png({ width, height, data }: { width: number; height: number; data: Uint8Array }) {
  const chunk = (kind: string, body: Uint8Array) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length);
    head.write(kind, 4);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(kind), body])));
    return Buffer.concat([head, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    rows.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ]);
}

/** A pawn: palette faces on Body and Face (not Trim), plus a flat "Eyes" material. */
function pawnGlb(name = "Pawn", eyes = "Eyes"): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const uvs = new Float32Array([0.1, 0.5, 0.2, 0.5, 0.3, 0.5, 0.9, 0.5, 0.9, 0.2, 0.9, 0.8]);
  const image = png(atlas());
  const pad = (bytes: Uint8Array) =>
    Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
  const parts = [Buffer.from(positions.buffer), Buffer.from(uvs.buffer), pad(image)];
  const offsets = parts.map((_, index) =>
    parts.slice(0, index).reduce((sum, part) => sum + part.length, 0),
  );
  return glb(
    {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0, TEXCOORD_1: 1 }, material: 0 },
            { attributes: { POSITION: 0 }, material: 1 },
          ],
        },
      ],
      materials: [
        { name, pbrMetallicRoughness: { baseColorTexture: { index: 0, texCoord: 1 } } },
        { name: eyes, pbrMetallicRoughness: { baseColorFactor: [1, 1, 0, 1] } },
      ],
      textures: [{ source: 0 }],
      images: [{ bufferView: 2, mimeType: "image/png" }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 6, type: "VEC3" },
        { bufferView: 1, componentType: 5126, count: 6, type: "VEC2" },
      ],
      bufferViews: parts.map((part, index) => ({
        buffer: 0,
        byteOffset: offsets[index],
        byteLength: part.length,
      })),
      buffers: [{ byteLength: Buffer.concat(parts).length }],
    },
    Buffer.concat(parts),
  );
}

test("a palette atlas gives back each colour's tones, in either row order", () => {
  const image = atlas();
  const swatches = atlasSwatches(image)!;
  assert.equal(swatches.length, 3);
  assert.deepEqual(swatches[0], {
    column: 0,
    shadow: rgb("#7a2a22"),
    color: rgb("#c84a3a"),
    highlight: rgb("#f08070"),
    flipped: true,
  });
  assert.deepEqual(swatches[2]!.color, rgb("#202028"));
  // Flipped rows, as an image bitmap may hold them.
  const flipped = new Uint8Array(image.data.length);
  for (let y = 0; y < 64; y++)
    flipped.set(
      image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4),
      (63 - y) * image.width * 4,
    );
  const upright = atlasSwatches({ ...image, data: flipped })!;
  assert.equal(upright[0]!.flipped, false);
  assert.deepEqual(upright[0]!.shadow, rgb("#7a2a22"));
  // Not atlases: a different height, or a column that isn't one ramp.
  assert.equal(atlasSwatches({ width: 64, height: 32, data: new Uint8Array(64 * 32 * 4) }), null);
  const noisy = new Uint8Array(image.data);
  noisy[(10 * image.width + 5) * 4] = 0;
  assert.equal(atlasSwatches({ ...image, data: noisy }), null);
});

test("a compact 128 px atlas keeps all 32 swatches individually paintable", () => {
  const colors = Array.from({ length: 32 }, (_, i) => palette.colors[i % 3]!);
  const image = atlas(colors, 4);
  const swatches = atlasSwatches(image)!;
  assert.equal(swatches.length, 32);
  const swatch = swatches[30]!;
  const black = { name: "Ink", color: "#323242", shadow: "#111122", highlight: "#545464" };
  paintSwatch(image, swatch, swatchTones(swatch, black));
  colors[30] = black;
  assert.deepEqual(image.data, atlas(colors, 4).data);
});

test("a repainted swatch takes a palette entry's exact ramp, or keeps the original light-to-dark relation", () => {
  const image = atlas();
  const [body] = atlasSwatches(image)!;
  const black = { color: "#3f3f50", shadow: "#2a2a37", highlight: "#5c5c76" };
  paintSwatch(image, body!, swatchTones(body!, black));
  const expected = atlas([{ name: "Body", ...black }, ...palette.colors.slice(1)]);
  assert.deepEqual(image.data, expected.data, "the swatch matches an atlas built on that palette");

  const derived = swatchTones(body!, { color: "#3060d0" });
  assert.deepEqual(derived.color, rgb("#3060d0"));
  const lum = (c: Rgb) => c.reduce((sum, value) => sum + value, 0);
  assert.ok(
    lum(derived.shadow) < lum(derived.color) && lum(derived.color) < lum(derived.highlight),
  );
  const face = atlasSwatches(atlas())![2]!;
  const flat = swatchTones(face, { color: "#ffffff" });
  assert.deepEqual(
    [flat.shadow, flat.highlight],
    [rgb("#ffffff"), rgb("#ffffff")],
    "a flat swatch stays flat",
  );
});

test("colour edits merge per slot, null resets a slot or all of them, and hex values normalise", () => {
  const body = { color: "#3060d0" };
  assert.deepEqual(mergeInstanceColors(undefined, { Body: "#3060D0" }), { Body: body });
  assert.deepEqual(mergeInstanceColors({ Body: body }, { Eyes: { color: "#FF0000" } }), {
    Body: body,
    Eyes: { color: "#ff0000" },
  });
  assert.deepEqual(mergeInstanceColors({ Body: body, Eyes: body }, { Eyes: null }), { Body: body });
  assert.equal(mergeInstanceColors({ Body: body }, { Body: null }), undefined);
  assert.equal(mergeInstanceColors({ Body: body }, null), undefined);
  assert.deepEqual(mergeInstanceColors({ Body: body }, undefined), { Body: body });
  // Swatches are named from the revision's palette first, else their hex.
  const other = {
    ...palette,
    id: crypto.randomUUID(),
    colors: [{ name: "Red", color: "#c84a3a" }, palette.colors[1]!],
  };
  assert.equal(swatchName(rgb("#c84a3a"), palettesFor([other, palette], palette.id)), "Body");
  assert.equal(swatchName(rgb("#c84a3a"), palettesFor([other, palette], undefined)), "Red");
  assert.equal(swatchName(rgb("#123456"), [palette]), "#123456");
});

test("a GLB's colour slots are its used palette colours and its named materials", () => {
  assert.deepEqual(glbColorSlots(pawnGlb(), [palette]), [
    {
      name: "Body",
      kind: "palette",
      material: "Pawn",
      color: "#c84a3a",
      shadow: "#7a2a22",
      highlight: "#f08070",
    },
    {
      name: "Face",
      kind: "palette",
      material: "Pawn",
      color: "#202028",
      shadow: "#202028",
      highlight: "#202028",
    },
    { name: "Eyes", kind: "material", material: "Eyes", color: "#ffff00" },
  ]);
  assert.deepEqual(
    glbColorSlots(pawnGlb(), []).map((slot) => slot.name),
    ["#c84a3a", "#202028", "Eyes"],
  );
});

test("a painted texture is one tint slot, never palette columns, whatever its pixels", () => {
  const painted = pawnGlb("CatKit paint: Pawn");
  assert.deepEqual(
    glbColorSlots(painted, [palette]).map(({ name, kind }) => ({ name, kind })),
    [
      { name: "CatKit paint: Pawn", kind: "texture" },
      { name: "Eyes", kind: "material" },
    ],
  );
  assert.equal(inspectGlbComplexity(painted).paintedMaterials, 1);
  assert.equal(inspectGlbComplexity(pawnGlb()).paintedMaterials, 0);
});

test("picking a palette entry sets its exact tones, a material only its colour", () => {
  const body = palette.colors[0]!;
  const trim = palette.colors[1]!;
  const face = palette.colors[2]!;
  assert.deepEqual(pickedColor({ kind: "palette" }, body), {
    color: "#c84a3a",
    shadow: "#7a2a22",
    highlight: "#f08070",
  });
  assert.deepEqual(
    pickedColor({ kind: "palette" }, { ...face, color: "#202028".toUpperCase() }),
    { color: "#202028", shadow: "#202028", highlight: "#202028" },
    "a flat entry stays flat, in lowercase",
  );
  assert.deepEqual(pickedColor({ kind: "material" }, body), { color: "#c84a3a" });
  assert.deepEqual(pickedColor({ kind: "texture" }, body), { color: "#c84a3a" });
  // Exact tones paint the swatch just as an atlas built on the entry does.
  const image = atlas();
  const [swatch] = atlasSwatches(image)!;
  paintSwatch(image, swatch!, swatchTones(swatch!, pickedColor({ kind: "palette" }, trim)));
  assert.deepEqual(image.data, atlas([{ ...trim, name: "Body" }, ...palette.colors.slice(1)]).data);
  // A hex alone is a different value, so it is not taken for the entry.
  assert.equal(isPaletteEntry(pickedColor({ kind: "palette" }, trim), trim), true);
  assert.equal(isPaletteEntry({ color: trim.color }, trim), false);
  assert.equal(isPaletteEntry(undefined, trim), false);
});

test("recolouring copies edits only the chosen ones, as one change, and prunes empty colours", () => {
  const objects = [
    { id: "a", colors: { Body: { color: "#3060d0" }, Eyes: { color: "#ff0000" } } },
    { id: "b" },
    { id: "c", colors: { Body: { color: "#3060d0" } } },
  ];
  const red = recolorObjects(objects, ["a", "b"], { Body: "#FF0000" });
  assert.deepEqual(red[0]!.colors, { Body: { color: "#ff0000" }, Eyes: { color: "#ff0000" } });
  assert.deepEqual(red[1]!.colors, { Body: { color: "#ff0000" } });
  assert.equal(red[2], objects[2], "an unchosen copy is the very same object");
  assert.deepEqual(objects[0]!.colors?.Body, { color: "#3060d0" }, "the input is not changed");

  const reset = recolorObjects(objects, ["a", "c"], { Body: null });
  assert.deepEqual(reset[0]!.colors, { Eyes: { color: "#ff0000" } });
  assert.equal("colors" in reset[2]!, false, "no overrides left, so no colors key");
  assert.equal("colors" in recolorObjects(objects, ["a"], null)[0]!, false);
  assert.deepEqual(recolorObjects(objects, [], { Body: null }), objects);
});

test("copies share an override when they all have it, and are mixed when they differ", () => {
  const blue = { color: "#3060d0" };
  const withBody = (body: object) => ({ colors: { Body: body } }) as { colors: never };
  assert.deepEqual(sharedOverride([withBody(blue), withBody(blue)], "Body"), blue);
  assert.equal(sharedOverride([{}, { colors: { Eyes: blue } }], "Body"), undefined);
  assert.equal(sharedOverride([withBody(blue), {}], "Body"), "mixed");
  assert.equal(sharedOverride([withBody(blue), withBody({ color: "#ff0000" })], "Body"), "mixed");
  assert.equal(
    sharedOverride([withBody(blue), withBody({ ...blue, shadow: "#000000" })], "Body"),
    "mixed",
    "the same base with other tones is a different colour",
  );
});

test("the picker's hue, saturation and value convert to hex and back", () => {
  for (const hex of ["#c84a3a", "#2a6ad0", "#202028", "#ffffff", "#000000", "#00ff7f"])
    assert.equal(hsvToHex(hexToHsv(hex)), hex);
  assert.deepEqual(hexToHsv("#ff0000"), [0, 1, 1]);
  assert.equal(hsvToHex([120, 1, 1]), "#00ff00");
  assert.equal(hsvToHex([240, 0.5, 0.5]), "#404080");
  assert.equal(hsvToHex([360, 1, 1]), "#ff0000");
});

test("a material with no name can't be addressed, and is counted", () => {
  const report = glbColorSlotReport(pawnGlb("Pawn", ""), [palette]);
  assert.deepEqual(
    report.slots.map((slot) => slot.name),
    ["Body", "Face"],
  );
  assert.equal(report.unnamed, 1);
  assert.equal(glbColorSlotReport(pawnGlb(), [palette]).unnamed, 0);
});

let directory: string;
let previousDirectory: string | undefined;
beforeEach(() => {
  previousDirectory = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-instance-colors-"));
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  mock.restoreAll();
  if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousDirectory;
  fs.rmSync(directory, { recursive: true, force: true });
});

function pawnPack() {
  const pack = createPack("Pawns");
  savePalette(pack.id, palette);
  const model = addModel(pack.id, "Pawn");
  addRevision(pack.id, model.id, Buffer.from(pawnGlb()), "sample", "Fixture");
  return { pack: getPack(pack.id), model };
}

const run = (input: unknown) => arrange.execute!(arrangementSchema.parse(input), {} as never);

test("copies of one model keep their own colours through duplicates, updates, resets and reloads", async () => {
  const { pack, model } = pawnPack();
  const placed = await run({
    packId: pack.id,
    additions: [
      { modelId: model.id, position: [0, 0, 0] },
      { modelId: model.id, position: [1, 0, 0], colors: { Body: "#3060D0", Eyes: "#ff0000" } },
    ],
  });
  assert.ok("createdObjectIds" in placed);
  const [plain, blue] = placed.createdObjectIds as [string, string];
  const objects = () => getPack(pack.id).scenes[0]!.objects;
  const find = (id: string) => objects().find((item) => item.id === id)!;
  assert.equal(find(plain).colors, undefined, "the other copy keeps the model's colours");
  assert.deepEqual(find(blue).colors, { Body: { color: "#3060d0" }, Eyes: { color: "#ff0000" } });

  const copied = await run({
    packId: pack.id,
    duplicates: [{ objectId: blue, position: [2, 0, 0] }],
    updates: [{ objectId: blue, colors: { Eyes: null, Face: { color: "#ffffff" } } }],
  });
  assert.ok("createdObjectIds" in copied);
  const copy = copied.createdObjectIds[0]!;
  assert.deepEqual(
    find(copy).colors,
    { Body: { color: "#3060d0" }, Eyes: { color: "#ff0000" } },
    "a copy starts from its source's colours",
  );
  assert.deepEqual(find(blue).colors, { Body: { color: "#3060d0" }, Face: { color: "#ffffff" } });

  await run({ packId: pack.id, updates: [{ objectId: copy, colors: null }] });
  assert.equal(
    "colors" in find(copy),
    false,
    "colors:null puts the copy back to the model's colours",
  );

  // An unknown slot names the slots there are and saves nothing.
  const before = structuredClone(getPack(pack.id).scenes[0]);
  assert.throws(
    () => run({ packId: pack.id, updates: [{ objectId: plain, colors: { Trim: "#000000" } }] }),
    /no colour slot "Trim".*Body, Face, Eyes/,
  );
  assert.deepEqual(getPack(pack.id).scenes[0], before);
  assert.equal(
    arrangementSchema.safeParse({
      packId: pack.id,
      updates: [{ objectId: plain, colors: { Body: "blue" } }],
    }).success,
    false,
  );
  // Saved scenes refuse malformed colours.
  const scene = getPack(pack.id).scenes[0]!;
  assert.throws(() =>
    setScene(pack.id, {
      ...scene,
      objects: [{ ...scene.objects[0]!, colors: { Body: { color: "red" } } }],
    }),
  );
  // The model itself never changes.
  assert.deepEqual(getPack(pack.id).models, pack.models);
});

studioTest("playground_context lists each placed model's colour slots", async () => {
  const { pack, model } = pawnPack();
  await run({
    packId: pack.id,
    additions: [{ modelId: model.id, position: [0, 0, 0], colors: { Body: "#3060d0" } }],
  });
  const scene = getPack(pack.id).scenes[0]!;
  mock.method(globalThis, "fetch", async () =>
    Response.json({
      ok: true,
      result: {
        packId: pack.id,
        sceneId: scene.id,
        scene,
        models: [],
        captures: [],
        camera: { position: [4, 3, 6], target: [0, 1, 0], projection: "perspective", fov: 36 },
        objects: [],
        bounds: null,
        width: 96,
        height: 64,
        selectedObjectId: null,
        base64: png(atlas()).toString("base64"),
      },
    }),
  );
  const result = (await inspect.execute!({ packId: pack.id }, {} as never)) as {
    modelColors: Record<string, { name: string }[]>;
  };
  assert.deepEqual(
    result.modelColors[model.id]!.map((slot) => slot.name),
    ["Body", "Face", "Eyes"],
  );
});

/** A loaded pawn: the atlas material and a flat eye material, as GLTFLoader gives them. */
function pawnScene() {
  const image = atlas();
  const map = new THREE.DataTexture(image.data, image.width, image.height);
  map.colorSpace = THREE.SRGBColorSpace;
  map.channel = 1;
  const geometry = new THREE.BoxGeometry();
  geometry.clearGroups();
  const body = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ name: "Pawn", map }));
  const eyes = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ name: "Eyes", color: "#ffff00" }),
  );
  const scene = new THREE.Group();
  scene.add(body, eyes);
  return { scene, map };
}

function columnRow(texture: THREE.Texture, column: number, row: number) {
  const { data, width } = texture.image as { data: Uint8Array; width: number };
  const at = (row * width + column * 32 + 5) * 4;
  return [...data.subarray(at, at + 3)];
}

test("a recoloured copy owns its atlas; other copies, the model and unrelated swatches are untouched", async () => {
  const { scene, map } = pawnScene();
  const loader = createViewportAssetLoader(
    async () => new Uint8Array(4),
    async () => ({ scene, animations: [] }) as unknown as GLTF,
  );
  const [a, b, c] = await Promise.all([1, 2, 3].map(() => loader.load("pack", "pawn.glb")));
  const materials = (root: THREE.Object3D) =>
    root.children.map((mesh) => (mesh as THREE.Mesh).material as THREE.MeshStandardMaterial);
  const blue = { Body: { color: "#3060d0" }, Eyes: { color: "#ff0000" } };

  assert.equal(applyInstanceColors(a!, blue, [palette]), true);
  assert.equal(
    applyInstanceColors(a!, blue, [palette]),
    false,
    "the same colours are not reapplied",
  );
  const [pawnA, eyesA] = materials(a!);
  const [pawnB, eyesB] = materials(b!);
  assert.notEqual(pawnA!.map, map);
  assert.equal(pawnB!.map, map);
  assert.ok(
    pawnA!.map instanceof THREE.DataTexture &&
      pawnA!.map.colorSpace === THREE.SRGBColorSpace &&
      pawnA!.map.channel === 1,
  );
  // Row 31 from the top is the base colour's row; Body changes, Trim and Face don't.
  const tones = swatchTones(atlasSwatches(atlas())![0]!, { color: "#3060d0" });
  assert.deepEqual(columnRow(pawnA!.map!, 0, 0), tones.highlight.map(Math.round));
  assert.deepEqual(columnRow(pawnA!.map!, 1, 0), columnRow(map, 1, 0));
  assert.deepEqual(columnRow(pawnA!.map!, 2, 40), columnRow(map, 2, 40));
  assert.deepEqual(columnRow(map, 0, 0), rgb("#f08070"), "the model's atlas is unchanged");
  assert.equal(eyesA!.color.getHexString(), "ff0000");
  assert.equal(eyesB!.color.getHexString(), "ffff00");
  assert.equal(materials(scene)[1]!.color.getHexString(), "ffff00");

  // Copies with the same swatches share one recoloured atlas until the last lets go.
  applyInstanceColors(c!, { Body: { color: "#3060d0" } }, [palette]);
  const shared = pawnA!.map!;
  assert.equal(materials(c!)[0]!.map, shared);
  let disposed = 0;
  shared.addEventListener("dispose", () => disposed++);
  applyInstanceColors(a!, undefined, [palette]);
  assert.equal(pawnA!.map, map, "a reset copy is back on the model's atlas");
  assert.equal(eyesA!.color.getHexString(), "ffff00");
  assert.equal(disposed, 0);
  let sourceDisposed = 0;
  map.addEventListener("dispose", () => sourceDisposed++);
  loader.dispose(c!);
  assert.equal(disposed, 1, "removing the last copy frees its atlas");
  assert.equal(sourceDisposed, 0, "the model's atlas stays with its template");
  clearInstanceColors(b!);
});

test("a recoloured copy leaves the repeated-asset batch, and rejoins it once reset", async () => {
  const { scene } = pawnScene();
  const loader = createViewportAssetLoader(
    async () => new Uint8Array(4),
    async () => ({ scene, animations: [] }) as unknown as GLTF,
  );
  const world = new THREE.Scene();
  const roots = await Promise.all([1, 2, 3].map(() => loader.load("pack", "pawn.glb")));
  roots.forEach((root, index) => {
    root.position.x = index * 2;
    world.add(root);
  });
  const instancing = createViewportAssetInstancing(world);
  assert.equal(instancing.sync(roots).instances, 6);
  applyInstanceColors(roots[0]!, { Body: { color: "#3060d0" } }, [palette]);
  assert.equal(
    instancing.sync(roots).instances,
    5,
    "only the recoloured pawn body draws on its own",
  );
  assert.ok((roots[0]!.children[0] as THREE.Mesh).visible);
  applyInstanceColors(roots[0]!, undefined, [palette]);
  assert.equal(instancing.sync(roots).instances, 6);
  instancing.dispose();
});

test("a textured material's colour is scaled so its average shows the requested colour", () => {
  const data = new Uint8Array(4 * 4 * 4).fill(128);
  const map = new THREE.DataTexture(data, 4, 4);
  map.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshStandardMaterial({ name: "Wood", map });
  const root = new THREE.Mesh(new THREE.BoxGeometry(), material);
  applyInstanceColors(root, { Wood: { color: "#ff0000" } }, []);
  const mean = new THREE.Color().setRGB(128 / 255, 128 / 255, 128 / 255, THREE.SRGBColorSpace);
  assert.ok(Math.abs(material.color.r * mean.r - 1) < 1e-6);
  assert.equal(material.color.g, 0);
  assert.equal(material.map, map, "a material texture is tinted, not copied");
  clearInstanceColors(root);
  assert.equal(material.color.getHexString(), "ffffff");
});

test("a copy recoloured from the inspector is stored exactly as the agent's colors would store it", async () => {
  const { pack, model } = pawnPack();
  const trim = palette.colors[1]!;
  const placed = await run({
    packId: pack.id,
    additions: [
      { modelId: model.id, position: [0, 0, 0] },
      { modelId: model.id, position: [1, 0, 0], colors: { Eyes: "#ff0000" } },
    ],
  });
  assert.ok("createdObjectIds" in placed);
  const scene = getPack(pack.id).scenes[0]!;
  const picks = {
    Body: pickedColor({ kind: "palette" }, trim),
    Eyes: pickedColor({ kind: "material" }, trim),
    Face: { color: "#FFFFFF" },
  };
  const byHand = recolorObjects(scene.objects, placed.createdObjectIds, picks);
  await run({
    packId: pack.id,
    updates: placed.createdObjectIds.map((objectId) => ({ objectId, colors: picks })),
  });
  assert.deepEqual(getPack(pack.id).scenes[0]!.objects, byHand);
  // The agent may send a bare hex in any case; the picker always sends { color }.
  assert.deepEqual(
    mergeInstanceColors(undefined, { Body: "#FF0000" }),
    mergeInstanceColors(undefined, { Body: { color: "#ff0000" } }),
  );
});

test("a model's colour slots come from its selected version", () => {
  const { pack, model } = pawnPack();
  const report = modelColorSlots(pack, model.id);
  assert.deepEqual(
    report.slots.map((slot) => slot.name),
    ["Body", "Face", "Eyes"],
  );
  assert.equal(report.unnamed, 0);
  assert.deepEqual(modelColorSlots(pack, "missing"), { slots: [], unnamed: 0 });
});

test("a cutout's tint aims at its leaves, not the texels cut away", () => {
  // Half the texels are cut away and black; the other half are mid grey leaves.
  const data = new Uint8Array(4 * 4 * 4);
  for (let texel = 0; texel < 16; texel++)
    data.set(texel % 2 ? [128, 128, 128, 255] : [0, 0, 0, 0], texel * 4);
  const map = new THREE.DataTexture(data, 4, 4);
  map.colorSpace = THREE.SRGBColorSpace;
  const tinted = (name: string) => {
    const material = new THREE.MeshStandardMaterial({ name, map, alphaTest: 0.5 });
    applyInstanceColors(
      new THREE.Mesh(new THREE.BoxGeometry(), material),
      { [name]: { color: "#ff0000" } },
      [],
    );
    return material.color.r;
  };
  const leaf = new THREE.Color().setRGB(128 / 255, 128 / 255, 128 / 255, THREE.SRGBColorSpace);
  assert.ok(Math.abs(tinted("CatKit cards: Leaves") * leaf.r - 1) < 1e-6);
  // Any other texture is averaged whole, as before: copies already recoloured keep their look.
  assert.ok(Math.abs(tinted("PSX atlas") * (leaf.r / 2) - 1) < 1e-6);
});
