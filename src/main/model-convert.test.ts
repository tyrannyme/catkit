import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { inspectGlbComplexity } from "../shared/glb-complexity.ts";
import { parseGlb } from "../shared/glb.ts";
import { convertFbxBatch, convertModel, convertModelFile } from "./model-convert.ts";
import {
  addModel,
  addRevision,
  createPack,
  getPack,
  importConverted,
  makeFbxCopies,
  prepareStorePack,
  setScene,
  updateModel,
  updatePack,
} from "./store.ts";
import { planStorePack } from "../shared/store-pack.ts";
import { writeStorePack } from "./store-pack.ts";

// The textured lantern, a single palette-textured mesh.
const fixture = fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));
// The study copy references colormap.png beside it instead of embedding it.
const externalTexture = new URL("../../fixtures/studies/cart.glb", import.meta.url);
const critter = new URL("../../fixtures/jointed-critter.glb", import.meta.url);
const worm = new URL("../../fixtures/skinned-worm.glb", import.meta.url);
const expressiveHead = new URL("../../fixtures/expressive-head.glb", import.meta.url);
const mushroom = new URL("../../fixtures/voxel-mushroom.vox", import.meta.url);
const blender = process.env.CATKIT_BLENDER || "blender";
const skip = spawnSync(blender, ["--version"]).status === 0 ? false : "Blender is not installed";
let directory: string;
let previous: string | undefined;

beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-convert-test-"));
  process.env.CATKIT_DATA_DIR = directory;
});

afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

test(
  "FBX copies in a release round-trip through import with scale and textures intact",
  { skip },
  async () => {
    const pack = createPack("FBX release");
    const lantern = addModel(pack.id, "Lantern");
    addRevision(pack.id, lantern.id, fixture, "blender", "Kenney lantern", {
      blend: Buffer.from("BLENDER lantern"),
    });
    updateModel(pack.id, lantern.id, { status: "ready" });
    updatePack(pack.id, { license: "CC0" });
    const scene = getPack(pack.id).scenes[0]!;
    const objects = [
      { id: "lantern-1", modelId: lantern.id, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
    ] satisfies typeof scene.objects;
    setScene(pack.id, { ...scene, objects });
    const revision = getPack(pack.id).models[0]!.revisions[0]!;
    // The turnaround is rendered by the renderer; a stand-in keeps this test to Blender.
    fs.writeFileSync(
      path.join(directory, "packs", pack.id, revision.path.replace(/\.glb$/, ".turnaround.png")),
      "PNG",
    );

    // The release converts the missing FBX copy with headless Blender.
    await makeFbxCopies(pack.id, planStorePack(getPack(pack.id)).pieces, async () => {});
    const { files, pieces } = await prepareStorePack(
      pack.id,
      { glb: fixture, picture: Buffer.from([0x89, 0x50]) },
      "1.0",
    );
    const destination = path.join(directory, "FbxRelease_v1.0.zip");
    await writeStorePack(files, pieces, destination);
    const fbx = unzipSync(fs.readFileSync(destination))["FBX/lantern.fbx"]!;
    assert.equal(Buffer.from(fbx.subarray(0, 18)).toString(), "Kaydara FBX Binary");

    const fbxFile = path.join(directory, "lantern.fbx");
    fs.writeFileSync(fbxFile, fbx);
    const { pack: imported, missingTextures } = await importConverted(
      pack.id,
      null,
      "Lantern FBX",
      fbxFile,
    );
    assert.deepEqual(missingTextures, []);
    const model = imported.models.find((item) => item.name === "Lantern FBX")!;
    assert.equal(model.revisions[0]!.note, "Imported FBX");
    const roundTrip = inspectGlbComplexity(
      fs.readFileSync(path.join(directory, "packs", pack.id, model.revisions[0]!.path)),
    );
    const original = inspectGlbComplexity(fixture);
    assert.equal(roundTrip.triangles, original.triangles);
    assert.equal(roundTrip.images, 1);
    roundTrip.dimensions!.forEach((size, axis) =>
      assert.ok(Math.abs(size - original.dimensions![axis]!) < 1e-3, `axis ${axis}: ${size}`),
    );
  },
);

/** The bytes of each material's colour, glow and normal texture. */
function texturesOf(glb: Uint8Array) {
  const { document, binary } = parseGlb(glb) as {
    document: Record<string, any>;
    binary: Uint8Array;
  };
  const bytes = (texture?: { index: number }) => {
    if (!texture) return undefined;
    const image = document.images[document.textures[texture.index].source];
    const { byteOffset = 0, byteLength } = document.bufferViews[image.bufferView];
    return Buffer.from(binary.subarray(byteOffset, byteOffset + byteLength)).toString("base64");
  };
  return Object.fromEntries(
    document.materials.map(({ name, ...material }: any) => [
      name,
      {
        colour: bytes(material.pbrMetallicRoughness?.baseColorTexture),
        glow: bytes(material.emissiveTexture),
        normal: bytes(material.normalTexture),
      },
    ]),
  );
}

test(
  "an FBX keeps every texture on its own material, and a wrong one is noticed",
  { skip },
  async () => {
    const script = fileURLToPath(new URL("../../tests/blender_convert_test.py", import.meta.url));
    const made = spawnSync(
      blender,
      [
        "--background",
        "--factory-startup",
        "--python-exit-code",
        "1",
        "--python",
        script,
        "--",
        directory,
      ],
      { encoding: "utf8" },
    );
    assert.equal(made.status, 0, `${made.stdout}\n${made.stderr}`);
    for (const name of ["two", "maps"]) {
      const glb = path.join(directory, `${name}.glb`);
      const fbx = path.join(directory, `${name}.fbx`);
      const { leftOut } = await convertModelFile(glb, fbx);
      assert.deepEqual(leftOut, name === "maps" ? ["Lamp: Metallic, Roughness"] : []);
      assert.ok(!fs.readFileSync(fbx).includes("catkit-convert-"), "It names its folder.");
      const back = path.join(directory, `${name}-back.glb`);
      await convertModelFile(fbx, back);
      const textures = texturesOf(fs.readFileSync(glb));
      assert.deepEqual(texturesOf(fs.readFileSync(back)), textures);
      assert.notEqual(textures.Red!.colour, textures.Green!.colour);
    }
  },
);

test("FBX import records textures Blender could not find", { skip }, async () => {
  const pack = createPack("FBX textures");
  const glb = path.join(directory, "cart.glb");
  const fbx = path.join(directory, "cart.fbx");
  fs.copyFileSync(externalTexture, glb);
  assert.deepEqual((await convertModel(glb, fbx)).missingTextures, ["colormap.png"]);
  const { pack: imported, missingTextures } = await importConverted(pack.id, null, "Cart", fbx);
  assert.deepEqual(missingTextures, ["colormap.png"]);
  assert.equal(
    imported.models[0]!.revisions[0]!.note,
    "Imported FBX · missing textures: colormap.png",
  );
});

test("FBX import rejects unreadable files without creating a model", { skip }, async () => {
  const pack = createPack("FBX errors");
  const broken = path.join(directory, "broken.fbx");
  fs.writeFileSync(broken, "not an fbx");
  await assert.rejects(
    importConverted(pack.id, null, "Broken", broken),
    /could not convert broken\.fbx/,
  );
  await assert.rejects(
    importConverted(pack.id, null, "Wrong", path.join(directory)),
    /Choose an FBX/,
  );
  assert.equal(getPack(pack.id).models.length, 0);
});

test("VOX import builds one voxel mesh and keeps the .vox beside it", { skip }, async () => {
  const pack = createPack("VOX import");
  const vox = fileURLToPath(mushroom);
  const { pack: imported, missingTextures } = await importConverted(pack.id, null, "Mushroom", vox);
  assert.deepEqual(missingTextures, []);
  const revision = imported.models[0]!.revisions[0]!;
  assert.equal(revision.note, "Imported VOX · 12×12×14 voxels · 6 colours");
  assert.equal(revision.voxPath, revision.path.replace(/\.glb$/, ".vox"));
  const saved = path.join(directory, "packs", pack.id);
  assert.deepEqual(fs.readFileSync(path.join(saved, revision.voxPath!)), fs.readFileSync(vox));
  // 1/16 m voxels standing on the origin, one palette strip texture.
  const glb = inspectGlbComplexity(fs.readFileSync(path.join(saved, revision.path)));
  assert.deepEqual(
    glb.dimensions!.map((size) => Math.round(size * 16)),
    [12, 14, 12],
  );
  assert.equal(glb.images, 1);

  const broken = path.join(directory, "broken.vox");
  fs.writeFileSync(broken, "not a vox");
  await assert.rejects(
    importConverted(pack.id, null, "Broken", broken),
    /could not convert broken\.vox: Not a MagicaVoxel/,
  );
  assert.equal(getPack(pack.id).models.length, 1);
});

test("FBX import explains a missing Blender executable", async () => {
  const pack = createPack("No Blender");
  const file = path.join(directory, "model.fbx");
  fs.writeFileSync(file, "placeholder");
  const old = process.env.CATKIT_BLENDER;
  process.env.CATKIT_BLENDER = path.join(directory, "missing-blender");
  try {
    await assert.rejects(importConverted(pack.id, null, "Model", file), /Blender was not found/);
  } finally {
    if (old === undefined) delete process.env.CATKIT_BLENDER;
    else process.env.CATKIT_BLENDER = old;
  }
});

/** The lantern with a clip that slides its first node, an object rather than a rig joint. */
function slidingLantern(): Buffer {
  const { document, binary } = parseGlb(fixture) as {
    document: {
      animations?: object[];
      accessors: object[];
      bufferViews: object[];
      buffers: Array<{ byteLength: number }>;
    };
    binary: Uint8Array;
  };
  const keys = Buffer.from(new Float32Array([0, 1, 0, 0, 0, 0, 0.5, 0]).buffer);
  const offset = binary.length;
  document.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: keys.length });
  const view = document.bufferViews.length - 1;
  document.accessors.push(
    { bufferView: view, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
    { bufferView: view, byteOffset: 8, componentType: 5126, count: 2, type: "VEC3" },
  );
  const input = document.accessors.length - 2;
  document.animations = [
    {
      name: "slide",
      samplers: [{ input, output: input + 1 }],
      channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
    },
  ];
  document.buffers[0]!.byteLength = offset + keys.length;
  const json = Buffer.from(JSON.stringify(document));
  const chunk = (bytes: Buffer, kind: string, pad: string) => {
    const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4, pad)]);
    const header = Buffer.alloc(8);
    header.writeUInt32LE(padded.length, 0);
    header.write(kind, 4, "latin1");
    return Buffer.concat([header, padded]);
  };
  const body = Buffer.concat([
    chunk(json, "JSON", " "),
    chunk(Buffer.concat([Buffer.from(binary), keys]), "BIN\0", "\0"),
  ]);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([header, body]);
}

test("a jointed model's FBX has one take per clip", { skip }, async () => {
  const fbx = path.join(directory, "critter.fbx");
  const { clips } = await convertModelFile(fileURLToPath(critter), fbx);
  assert.deepEqual(clips, ["die", "hit", "walk"]);
  assert.equal(fs.readFileSync(fbx).subarray(0, 18).toString(), "Kaydara FBX Binary");
});

test("a skinned model's FBX has one take per clip", { skip }, async () => {
  const fbx = path.join(directory, "worm.fbx");
  const { clips } = await convertModelFile(fileURLToPath(worm), fbx);
  assert.deepEqual(clips, ["die", "sway"]);
});

test("an FBX keeps clips that only key expressions, as takes", { skip }, async () => {
  const fbx = path.join(directory, "head.fbx");
  const { clips } = await convertModelFile(fileURLToPath(expressiveHead), fbx);
  assert.deepEqual(clips, ["blink", "grin", "nod", "talk"]);
});

test("an FBX that would lose a clip is not written", { skip }, async () => {
  const glb = path.join(directory, "sliding.glb");
  const fbx = path.join(directory, "sliding.fbx");
  fs.writeFileSync(glb, slidingLantern());
  await assert.rejects(convertModelFile(glb, fbx), /would lose the slide clip/);
  assert.equal(fs.existsSync(fbx), false);
});

test("one Blender converts several GLBs and checks the clips of each", { skip }, async () => {
  const sliding = path.join(directory, "sliding.glb");
  fs.writeFileSync(sliding, slidingLantern());
  const sources = [fileURLToPath(critter), fileURLToPath(worm), sliding];
  const saved: number[] = [];
  await assert.rejects(
    convertFbxBatch(sources, (index, glb, fbx, version) => {
      assert.deepEqual(glb, fs.readFileSync(sources[index]!));
      assert.equal(fbx.subarray(0, 18).toString(), "Kaydara FBX Binary");
      assert.ok(version);
      saved.push(index);
    }),
    /would lose the slide clip/,
  );
  assert.deepEqual(saved, [0, 1]);
});

test("a file that appears while Blender converts a model stays", { skip }, async () => {
  const input = path.join(directory, "lantern.glb");
  const output = path.join(directory, "lantern.fbx");
  fs.copyFileSync(new URL("../../fixtures/lantern.glb", import.meta.url), input);
  const converting = convertModelFile(input, output);
  fs.writeFileSync(output, "yours");
  await assert.rejects(converting, { code: "conflict", message: /already exists/ });
  assert.equal(fs.readFileSync(output, "utf8"), "yours");
});

test("a model brings in only files from its own folder or below", { skip }, async () => {
  const script = fileURLToPath(new URL("../../tests/blender_outside_test.py", import.meta.url));
  const options = ["--background", "--factory-startup", "--python-exit-code", "1"];
  const made = spawnSync(blender, [...options, "--python", script, "--", directory], {
    encoding: "utf8",
  });
  assert.equal(made.status, 0, `${made.stdout}\n${made.stderr}`);
  const shop = path.join(directory, "shop");
  /** Converts a model as an import does, and returns which pictures the result holds. */
  const convert = async (name: string) => {
    const output = path.join(directory, name.endsWith(".fbx") ? "out.glb" : "out.blend");
    const { missingTextures } = await convertModelFile(path.join(shop, name), output, true);
    const bytes = fs.readFileSync(output);
    const held = ["private/secret.png", "shop/beside.png", "shop/maps/below.png"].filter(
      (picture) => bytes.includes(fs.readFileSync(path.join(directory, picture))),
    );
    return { missingTextures, held };
  };
  for (const name of [
    "absolute.fbx",
    "relative.fbx",
    "absolute.blend",
    "relative.blend",
    "library-beside.blend",
  ]) {
    // Except on Windows, Blender looks for an FBX's absolute path below the model, where nothing is.
    const missing = name === "absolute.fbx" && process.platform !== "win32";
    const why = missing ? "" : " (outside the model's folder)";
    const missingTextures = [`secret.png${why}`];
    assert.deepEqual(await convert(name), { missingTextures, held: [] }, name);
  }
  const held = ["shop/beside.png", "shop/maps/below.png"];
  for (const name of ["beside.fbx", "beside.blend"])
    assert.deepEqual(await convert(name), { missingTextures: [], held }, name);
  // Nor does the copy say which folders the file and its pictures were in, not even the end of a
  // path that a shorter one was written over.
  const copy = fs.readFileSync(path.join(directory, "out.blend"), "latin1");
  const folders = new RegExp(`.{0,80}(?:shop|${path.basename(directory)})[\\\\/].{0,40}`, "g");
  assert.deepEqual(copy.match(folders) ?? [], []);
  await assert.rejects(convert("outside-library.blend"), /reads library\.blend from outside/);
  await assert.rejects(convert("cache.blend"), /reads shape\.mdd from outside/);
  if (fs.existsSync(path.join(shop, "nodes.blend")))
    await assert.rejects(convert("nodes.blend"), /geometry nodes \(Reads a file\) read a file/);
});

test("a GLB that points at another file is refused before Blender opens it", async () => {
  const glb = path.join(directory, "cart.glb");
  fs.copyFileSync(externalTexture, glb);
  const old = process.env.CATKIT_BLENDER;
  process.env.CATKIT_BLENDER = path.join(directory, "missing-blender");
  try {
    await assert.rejects(
      convertModelFile(glb, path.join(directory, "cart.fbx")),
      /cart\.glb points at files outside itself: .*colormap\.png/,
    );
  } finally {
    if (old === undefined) delete process.env.CATKIT_BLENDER;
    else process.env.CATKIT_BLENDER = old;
  }
});
