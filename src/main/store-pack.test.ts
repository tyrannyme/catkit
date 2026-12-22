import { Vector3 } from "three";
import { playEffect } from "../shared/effect-player.ts";
import { effectSetSchema } from "../shared/effects.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import crypto from "node:crypto";
import { selectedRevision } from "../shared/pack.ts";
import { parseGlb, writeGlb } from "../shared/glb.ts";
import { inspectGlbComplexity, type GlbDocument } from "../shared/glb-complexity.ts";
import { licenseFile, writeStorePack } from "./store-pack.ts";
import { bank, ramp } from "../../tests/ground-fixture.ts";
import { tinyHdr } from "../../tests/hdri-fixture.ts";
import { spawnSync } from "node:child_process";
import starter from "../../guide/examples/starter.fx.json" with { type: "json" };
import { saveEffects, readAssetBytes } from "./store.ts";
import {
  nextReleaseVersion,
  releaseChanges,
  planStorePack,
  storePackFileName,
  validReleaseVersion,
  type StoreRelease,
} from "../shared/store-pack.ts";
import {
  addModel,
  addRevision,
  createPack,
  getPack,
  importHdri,
  importModel,
  makeFbxCopies,
  prepareStorePack as prepareFiles,
  recordRelease,
  releaseCheck,
  releaseFile,
  reviewRelease,
  setScene,
  updateModel,
  updateModelReviews,
  updatePack,
} from "./store.ts";
import { fileOperations } from "../engine/operations/files.ts";
import { releaseOperations } from "../engine/operations/release.ts";
import { knownLicense } from "../shared/licenses.ts";

const fixtures = path.join(import.meta.dirname, "..", "..", "fixtures");
const glb = (name: string) => fs.readFileSync(path.resolve(fixtures, name));
let dataDirectory: string;
let previousDirectory: string | undefined;

beforeEach(() => {
  previousDirectory = process.env.CATKIT_DATA_DIR;
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-store-pack-test-"));
  process.env.CATKIT_DATA_DIR = dataDirectory;
});

afterEach(() => {
  if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousDirectory;
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

/**
 * An accepted piece with a Blend file. Its FBX copy and turnaround are written
 * beside the GLB, where CatKit caches them, so the test needs neither Blender nor WebGL.
 */
function acceptedPiece(
  packId: string,
  name: string,
  fixture: string,
  folder?: string,
  vox?: Buffer,
) {
  const model = addModel(packId, name);
  addRevision(packId, model.id, glb(fixture), "blender", "Built", {
    script: "import bpy\n",
    blend: Buffer.from(`BLENDER ${name}`),
    ...(vox && { vox }),
  });
  updateModel(packId, model.id, { status: "ready", ...(folder ? { folder } : {}) });
  const revision = selectedRevision(getPack(packId).models.find((item) => item.id === model.id)!)!;
  const file = path.join(dataDirectory, "packs", packId, revision.path);
  fs.writeFileSync(file.replace(/\.glb$/, ".checked.fbx"), `FBX ${name}`);
  fs.writeFileSync(file.replace(/\.glb$/, ".turnaround.png"), `PNG ${name}`);
  return model;
}

function willowMarket() {
  const pack = createPack("Willow Market");
  const cart = acceptedPiece(pack.id, "Market Cart", "cart.glb");
  acceptedPiece(pack.id, "Street Lantern", "lantern.glb", "Props");
  updatePack(pack.id, { license: "Placeholder terms from the studio." });
  stage(pack.id, cart.id);
  return pack;
}

/** Places a model in the pack's first scene, so there is something to showcase. */
function stage(packId: string, modelId: string) {
  const scene = getPack(packId).scenes[0]!;
  setScene(packId, {
    ...scene,
    name: "Market Square",
    shots: [
      {
        id: "gate",
        name: "Gate",
        width: 640,
        height: 360,
        camera: { position: [0, 2, 6], target: [0, 1, 0], projection: "perspective", fov: 50 },
        film: { seconds: 4, fps: 30 },
      },
    ],
    objects: [{ id: "cart-1", modelId, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }],
  });
}

/** The renderer makes the showcase scene; any GLB and the start of a PNG stand in for it here. */
const showcase = () => ({
  glb: glb("tree.glb"),
  picture: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
});

/** A prepared release with its files' contents read, and as the writer takes them in `stored`. */
async function prepareStorePack(...input: Parameters<typeof prepareFiles>) {
  const { files: stored, pieces } = await prepareFiles(...input);
  const read = (contents: Uint8Array | string) =>
    typeof contents === "string" ? fs.readFileSync(contents) : contents;
  const files: Record<string, Uint8Array> = Object.fromEntries(
    Object.entries(stored).map(([name, file]) => [name, read(file.open())]),
  );
  return { files, stored, pieces };
}

test("a model that changes while its release is packed stops the release", async () => {
  const pack = willowMarket();
  const { files, pieces } = await prepareFiles(pack.id, showcase());
  const cart = getPack(pack.id).models.find((model) => model.name === "Market Cart")!;
  const revision = path.join(dataDirectory, "packs", pack.id, selectedRevision(cart)!.path);
  const folder = path.join(dataDirectory, "saved");
  fs.mkdirSync(folder);
  fs.writeFileSync(revision, glb("tree.glb"));
  await assert.rejects(
    writeStorePack(files, pieces, path.join(folder, "a.zip")),
    /market-cart.* changed while the release was being built/,
  );
  assert.deepEqual(fs.readdirSync(folder), []);
});

test("a broken showcase stops even a draft release", async () => {
  const pack = willowMarket();
  const broken = { ...showcase(), glb: showcase().glb.subarray(0, 24) };
  await assert.rejects(prepareStorePack(pack.id, broken, "1.0", { wip: true }), /showcase scene/i);
});

test("a scene that can't be used stops a release, a flaw in a model's data doesn't", async () => {
  const pack = willowMarket();
  const scene = (change: (document: any) => void) => {
    const { document, binary } = parseGlb(showcase().glb);
    change(document);
    return { ...showcase(), glb: Buffer.from(writeGlb(document, binary)) };
  };
  const skewed = scene(({ nodes }) => {
    nodes[0].matrix = [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (const key of ["translation", "rotation", "scale"]) delete nodes[0][key];
  });
  await prepareStorePack(pack.id, skewed);
  const boneless = scene((document) => {
    document.skins = [{ joints: [null] }];
    document.nodes[0].skin = 0;
  });
  await assert.rejects(prepareStorePack(pack.id, boneless), /showcase scene.*skins/);
});

test("a release's GLBs carry collision, and the revisions stay as they were", async () => {
  const pack = willowMarket();
  const cart = getPack(pack.id).models.find((model) => model.name === "Market Cart")!;
  const revision = path.join(dataDirectory, "packs", pack.id, selectedRevision(cart)!.path);
  const before = fs.readFileSync(revision);
  const { files, pieces } = await prepareStorePack(pack.id, showcase());
  assert.deepEqual(fs.readFileSync(revision), before);

  const shipped = parseGlb(files["GLB/market-cart.glb"]!).document as {
    extensionsUsed?: string[];
    nodes: Array<{ name?: string }>;
  };
  assert.ok(shipped.extensionsUsed?.includes("OMI_physics_shape"));
  assert.equal(shipped.nodes.at(-1)?.name, "Collision");
  // What the buyer sees is the same model: the same triangles and materials.
  const original = inspectGlbComplexity(before);
  const release = inspectGlbComplexity(files["GLB/market-cart.glb"]!);
  assert.equal(release.triangles, original.triangles);
  assert.equal(release.uniqueMaterials, original.uniqueMaterials);

  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  const entry = manifest.pieces.find((piece: { name: string }) => piece.name === "Market Cart");
  assert.deepEqual(
    entry.collision,
    pieces.find((piece) => piece.name === "Market Cart")!.collision,
  );
  assert.ok(entry.collision.shape);
  assert.equal(entry.triangles, original.triangles);
  assert.equal(entry.materials, original.uniqueMaterials);
  assert.deepEqual(entry.parts, ["cart", "Group", "Group"]);
  const listed = manifest.files.find(
    (file: { path: string }) => file.path === "GLB/market-cart.glb",
  );
  assert.equal(
    listed.sha256,
    crypto.createHash("sha256").update(files["GLB/market-cart.glb"]!).digest("hex"),
  );
  const readme = strFromU8(files["README.txt"]!);
  assert.match(readme, /OMI_physics_shape/);
  assert.doesNotMatch(readme, /Sync to Physics/);
  assert.match(readme, /Market Cart — collision: (Box|Convex hull|Triangle mesh)\n/);

  const again = await prepareStorePack(pack.id, showcase());
  assert.deepEqual(again.files["GLB/market-cart.glb"], files["GLB/market-cart.glb"]);
});

test("GLB exports match the release bytes with or without collision", async () => {
  const pack = willowMarket();
  const [cart, lantern] = getPack(pack.id).models;
  updateModel(pack.id, lantern!.id, { collision: "none" });
  const to = path.join(dataDirectory, "exports");
  const operation = fileOperations.find(({ name }) => name === "export_models")!;
  const { data } = await operation.run(
    { packId: pack.id, models: [cart!.id, lantern!.id], format: "glb", to } as never,
    { path: path.resolve, signal: new AbortController().signal, progress() {} } as never,
  );
  const { files } = await prepareStorePack(pack.id, showcase());
  const exported = (data as { files: { file: string; releaseBytes: number }[] }).files;
  assert.equal(exported[0]!.releaseBytes, files["GLB/market-cart.glb"]!.length);
  assert.deepEqual(fs.readFileSync(exported[0]!.file), Buffer.from(files["GLB/market-cart.glb"]!));
  assert.equal(exported[1]!.releaseBytes, files["GLB/Props/street-lantern.glb"]!.length);
  assert.deepEqual(
    fs.readFileSync(exported[1]!.file),
    Buffer.from(files["GLB/Props/street-lantern.glb"]!),
  );
});

test("the manifest gives an exact tile grid or explains why it has no heights", async () => {
  const pack = willowMarket();
  const cart = getPack(pack.id).models[0]!;
  const pathInPack = path.join(dataDirectory, "packs", pack.id, selectedRevision(cart)!.path);
  updateModelReviews(pack.id, cart.id, { acceptance: bank });
  const manifest = async (bytes: Uint8Array) => {
    fs.writeFileSync(pathInPack, bytes);
    const { files } = await prepareStorePack(pack.id, showcase());
    const [ground, ordinary] = JSON.parse(strFromU8(files["manifest.json"]!)).pieces;
    assert.equal(ordinary.tileOmission, undefined);
    assert.equal(ground.collision.shape, "trimesh");
    return ground;
  };
  const even = await manifest(ramp());
  assert.deepEqual(even.tile.heights, [
    [0, 0],
    [16, 16],
  ]);
  assert.equal(even.tileOmission, undefined);
  const uneven = await manifest(ramp(1, 0, "Stone", -0.4));
  assert.equal(uneven.tile, undefined);
  assert.match(uneven.tileOmission, /evenly spaced/);
  assert.match((await manifest(ramp(0.15))).tileOmission, /1\/16 m/);
});

test("the manifest names the renamed part a game finds in the GLB", async () => {
  const pack = willowMarket();
  acceptedPiece(pack.id, "Cart", "cart.glb");
  const { files } = await prepareStorePack(pack.id, showcase());
  const { pieces } = JSON.parse(strFromU8(files["manifest.json"]!));
  const cart = pieces.find((piece: { name: string }) => piece.name === "Cart");
  const shipped = parseGlb(files["GLB/cart.glb"]!).document as GlbDocument;
  assert.equal(shipped.scenes![0]!.name, "cart");
  assert.deepEqual(cart.parts, ["cart_part", "Group", "Group"]);
  assert.deepEqual(
    cart.parts,
    shipped.nodes!.filter((node) => node.mesh !== undefined).map((node) => node.name),
  );
});

test("a pack can keep part names and give the GLB root a free name", async () => {
  const pack = willowMarket();
  const cart = acceptedPiece(pack.id, "Cart", "cart.glb");
  updatePack(pack.id, { keepPartNames: true });
  const { files } = await prepareStorePack(pack.id, showcase());
  const { pieces } = JSON.parse(strFromU8(files["manifest.json"]!));
  const kept = pieces.find((piece: { name: string }) => piece.name === "Cart");
  const shipped = parseGlb(files["GLB/cart.glb"]!).document as GlbDocument;
  assert.equal(kept.rootName, "cart_root");
  assert.equal(kept.rootName, shipped.scenes![0]!.name);
  assert.deepEqual(kept.parts, ["cart", "Group", "Group"]);
  assert.equal(pieces[0].rootName, "market-cart");
  const to = path.join(dataDirectory, "cart.glb");
  await fileOperations
    .find(({ name }) => name === "export_models")!
    .run(
      { packId: pack.id, models: [cart.id], format: "glb", to } as never,
      { path: path.resolve, signal: new AbortController().signal, progress() {} } as never,
    );
  assert.deepEqual(fs.readFileSync(to), Buffer.from(files["GLB/cart.glb"]!));
  updatePack(pack.id, { keepPartNames: false });
  const again = await prepareStorePack(pack.id, showcase());
  assert.ok(again.pieces.find(({ name }) => name === "Cart")!.parts!.includes("cart_part"));
});

test("a model without collision still gets its release name, with the same geometry", async () => {
  const pack = willowMarket();
  const cart = getPack(pack.id).models.find((model) => model.name === "Market Cart")!;
  updateModel(pack.id, cart.id, { collision: "none" });
  const revision = path.join(dataDirectory, "packs", pack.id, selectedRevision(cart)!.path);
  const { files, pieces } = await prepareStorePack(pack.id, showcase());
  const shipped = parseGlb(files["GLB/market-cart.glb"]!);
  assert.equal((shipped.document as GlbDocument).scenes?.[0]?.name, "market-cart");
  assert.equal(
    inspectGlbComplexity(files["GLB/market-cart.glb"]!).triangles,
    inspectGlbComplexity(fs.readFileSync(revision)).triangles,
  );
  assert.equal(pieces.find((piece) => piece.name === "Market Cart")!.collision, undefined);

  updateModel(pack.id, cart.id, { collision: null });
  assert.equal(getPack(pack.id).models.find((model) => model.id === cart.id)!.collision, undefined);
  assert.throws(
    () => updateModel(pack.id, cart.id, { collision: "sphere" as "box" }),
    /Invalid collision shape/,
  );
});

test("builds the store ZIP with every format, previews, the atlas and metadata", async () => {
  const pack = willowMarket();
  const { stored, pieces } = await prepareStorePack(pack.id, showcase());
  const destination = path.join(dataDirectory, "WillowMarket_v1.0.zip");
  await writeStorePack(stored, pieces, destination);
  const zip = unzipSync(fs.readFileSync(destination));
  assert.deepEqual(Object.keys(zip), [
    "Blend/.gdignore",
    "Blend/Props/street-lantern.blend",
    "Blend/market-cart.blend",
    "FBX/Props/street-lantern.fbx",
    "FBX/market-cart.fbx",
    "GLB/Props/street-lantern.glb",
    "GLB/market-cart.glb",
    "LICENSE.txt",
    "Previews/Props/street-lantern.png",
    "Previews/market-cart.png",
    "README.txt",
    "Scenes/market-square.glb",
    "Scenes/market-square.json",
    "Scenes/market-square.png",
    "Textures/colormap.png",
    "manifest.json",
  ]);
  assert.equal(strFromU8(zip["LICENSE.txt"]!), "Placeholder terms from the studio.\n");
  assert.equal(strFromU8(zip["FBX/market-cart.fbx"]!), "FBX Market Cart");
  assert.match(strFromU8(zip["README.txt"]!), /^Willow Market\n\n2 pieces/);
  assert.doesNotMatch(strFromU8(zip["README.txt"]!), /VOX\//);

  const manifest = JSON.parse(strFromU8(zip["manifest.json"]!));
  assert.equal(manifest.format, "catkit-store-pack");
  assert.equal(manifest.release, "1.0");
  assert.equal(manifest.wip, undefined);
  assert.doesNotMatch(strFromU8(zip["README.txt"]!), /WORK IN PROGRESS/);
  assert.deepEqual(
    manifest.pieces.map((piece: { name: string; source: string }) => [piece.name, piece.source]),
    [
      ["Market Cart", "blender"],
      ["Street Lantern", "blender"],
    ],
  );
  const listed = manifest.files.map((file: { path: string }) => file.path);
  assert.deepEqual(
    listed,
    Object.keys(zip)
      .filter((name) => name !== "manifest.json")
      .sort(),
  );
  assert.deepEqual(manifest.scene, {
    name: "Market Square",
    glb: "Scenes/market-square.glb",
    picture: "Scenes/market-square.png",
    settings: "Scenes/market-square.json",
  });
  const settings = JSON.parse(strFromU8(zip["Scenes/market-square.json"]!));
  assert.equal(settings.format, "catkit-showcase-scene");
  assert.equal(settings.glb, "Scenes/market-square.glb");
  assert.equal(Math.hypot(...settings.sun.direction).toFixed(6), "1.000000");
  assert.deepEqual(settings.shots, [
    {
      name: "Gate",
      width: 640,
      height: 360,
      camera: { position: [0, 2, 6], target: [0, 1, 0], projection: "perspective", fov: 50 },
    },
  ]);
  const atlas = manifest.files.find((file: { kind: string }) => file.kind === "atlas");
  assert.deepEqual(atlas.extractedFrom, ["GLB/market-cart.glb", "GLB/Props/street-lantern.glb"]);
  const cart = manifest.files.find((file: { path: string }) => file.path === "GLB/market-cart.glb");
  assert.equal(cart.modelId, pieces[0]!.modelId);
  assert.equal(cart.revisionId, pieces[0]!.revisionId);
  assert.match(cart.sha256, /^[a-f0-9]{64}$/);
});

test("a piece built from voxels ships its MagicaVoxel file", async () => {
  const pack = willowMarket();
  const crate = acceptedPiece(pack.id, "Crate", "cart.glb", "Props", Buffer.from("VOX crate"));
  const { files } = await prepareStorePack(pack.id, showcase());
  assert.equal(strFromU8(files["VOX/Props/crate.vox"]!), "VOX crate");
  assert.deepEqual(
    Object.keys(files).filter((name) => name.startsWith("VOX/")),
    ["VOX/Props/crate.vox"],
  );
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  const vox = manifest.files.find((file: { kind: string }) => file.kind === "vox");
  assert.equal(vox.modelId, crate.id);
  assert.match(strFromU8(files["README.txt"]!), /VOX\/ {7}MagicaVoxel models/);
});

test("two builds from the same pieces are byte-identical", async () => {
  const pack = willowMarket();
  const first = path.join(dataDirectory, "first.zip");
  const second = path.join(dataDirectory, "second.zip");
  const build = await prepareStorePack(pack.id, showcase());
  await writeStorePack(build.stored, build.pieces, first);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const again = await prepareStorePack(pack.id, showcase());
  await writeStorePack(again.stored, again.pieces, second);
  assert.deepEqual(fs.readFileSync(first), fs.readFileSync(second));
});

test("reimporting a GLB as the selected version ships it without an earlier version's Blend", async () => {
  const pack = willowMarket();
  const cart = getPack(pack.id).models[0]!;
  importModel(pack.id, cart.id, cart.name, glb("lantern.glb").toString("base64"));
  updateModel(pack.id, cart.id, { status: "ready" });
  const revision = selectedRevision(getPack(pack.id).models[0]!)!;
  assert.equal(revision.blendPath, undefined);
  assert.deepEqual(planStorePack(getPack(pack.id)).errors, []);
  const file = path.join(dataDirectory, "packs", pack.id, revision.path);
  fs.writeFileSync(file.replace(/\.glb$/, ".checked.fbx"), "FBX");
  fs.writeFileSync(file.replace(/\.glb$/, ".turnaround.png"), "PNG");
  const { files } = await prepareStorePack(pack.id, showcase());
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  assert.equal(manifest.pieces[0].revisionId, revision.id);
  assert.equal(manifest.pieces[0].hasBlend, false);
  assert.equal(manifest.pieces[1].hasBlend, true);
  assert.ok(files["GLB/market-cart.glb"]);
  assert.ok(files["FBX/market-cart.fbx"]);
  assert.ok(files["Blend/Props/street-lantern.blend"]);
  assert.equal(files["Blend/market-cart.blend"], undefined);
  const readme = strFromU8(files["README.txt"]!);
  assert.match(readme, /Market Cart — no Blend file/);
  assert.doesNotMatch(readme, /each in three formats/);
});

test("an unaccepted piece, a missing format or a missing license fails the build", async () => {
  const pack = willowMarket();
  const draft = addModel(pack.id, "Apothecary Stall");
  addRevision(pack.id, draft.id, glb("tree.glb"), "import", "Imported GLB");
  const lantern = getPack(pack.id).models.find((model) => model.name === "Street Lantern")!;
  fs.rmSync(
    path
      .join(dataDirectory, "packs", pack.id, selectedRevision(lantern)!.path)
      .replace(/\.glb$/, ".turnaround.png"),
  );
  await assert.rejects(prepareStorePack(pack.id, showcase()), (error: Error) => {
    assert.deepEqual(error.message.split("\n"), [
      "Apothecary Stall isn't accepted (In progress). Mark it Ready, or make it scene support.",
    ]);
    return true;
  });

  // Scene support stays out of the ZIP; then the missing preview is the only problem.
  updateModel(pack.id, draft.id, { role: "scene-support" });
  await assert.rejects(
    prepareStorePack(pack.id, showcase()),
    /^Error: Street Lantern has no turnaround preview\.$/,
  );

  updatePack(pack.id, { license: "  " });
  assert.deepEqual(planStorePack(getPack(pack.id)).errors, [
    "Give the pack a license: CC0-1.0, CC-BY-4.0, CC-BY-SA-4.0, or the whole text of another. It becomes LICENSE.txt.",
  ]);
});

test("a WIP build includes unfinished pieces, leaves out ones it can't build and says so", async () => {
  const pack = willowMarket();
  const draft = addModel(pack.id, "Apothecary Stall");
  addRevision(pack.id, draft.id, glb("tree.glb"), "import", "Imported GLB");
  const empty = addModel(pack.id, "Empty Crate");
  const draftFiles = path.join(
    dataDirectory,
    "packs",
    pack.id,
    selectedRevision(getPack(pack.id).models.find((model) => model.id === draft.id)!)!.path,
  );
  fs.writeFileSync(draftFiles.replace(/\.glb$/, ".checked.fbx"), "FBX draft");
  fs.writeFileSync(draftFiles.replace(/\.glb$/, ".turnaround.png"), "PNG draft");

  const strict = planStorePack(getPack(pack.id));
  assert.equal(strict.errors.length, 3);
  const plan = planStorePack(getPack(pack.id), { wip: true });
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(
    plan.pieces.map((piece) => piece.name),
    ["Market Cart", "Street Lantern", "Apothecary Stall"],
  );
  assert.ok(!plan.pieces.some((piece) => piece.modelId === empty.id));

  const { files } = await prepareStorePack(pack.id, showcase(), "1.2", { wip: true });
  assert.ok(files["GLB/apothecary-stall.glb"]);
  assert.equal(files["Blend/apothecary-stall.blend"], undefined);
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  assert.equal(manifest.release, "1.2-wip");
  assert.equal(manifest.wip, true);
  assert.ok(manifest.problems.includes("Empty Crate has no GLB."));
  assert.match(strFromU8(files["README.txt"]!), /^Willow Market\n\nWORK IN PROGRESS\./);
  assert.match(strFromU8(files["README.txt"]!), /\n {2}Empty Crate has no GLB\.\n/);
  assert.equal(JSON.parse(strFromU8(files["manifest.json"]!)).pieces.length, 3);

  // The same pack still fails a real build, and a WIP build leaves History alone.
  await assert.rejects(prepareStorePack(pack.id, showcase(), "1.2"), /isn't accepted/);
  assert.equal(getPack(pack.id).releaseHistory, undefined);
  assert.equal(
    storePackFileName("Willow Market", "1.2", { wip: true }),
    "WillowMarket_v1.2-wip.zip",
  );
});

test("a draft of some models has only those, and says what it leaves out", async () => {
  const pack = willowMarket();
  const empty = addModel(pack.id, "Empty Crate");
  const models = getPack(pack.id).models;
  const only = [models.find(({ name }) => name === "Street Lantern")!.id, empty.id];
  const { files, pieces } = await prepareStorePack(pack.id, undefined, "1.2", { wip: true, only });
  assert.deepEqual(
    pieces.map(({ name }) => name),
    ["Street Lantern"],
  );
  assert.ok(!Object.keys(files).some((name) => /market-cart|^Scenes\/|^effects\//.test(name)));
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  assert.equal(manifest.release, "1.2-wip-partial");
  assert.equal(manifest.scene, undefined);
  assert.deepEqual(manifest.partial, {
    models: 1,
    of: 3,
    leftOut: ["Market Cart", "Empty Crate"],
  });
  // A problem of a model nobody asked for is no news.
  assert.deepEqual(manifest.problems, [
    "Empty Crate isn't accepted (Planned). Mark it Ready, or make it scene support.",
    "Empty Crate has no GLB.",
  ]);
  const readme = strFromU8(files["README.txt"]!);
  assert.match(readme, /^Willow Market\n\nONLY PART OF THE PACK\. This ZIP has 1 of its 3 models/);
  assert.match(readme, /It leaves out:\n\n {2}Market Cart\n {2}Empty Crate\n/);
  assert.doesNotMatch(readme, /Scenes\/|effects\//);
  assert.equal(
    storePackFileName("Willow Market", "1.2", { wip: true, only }),
    "WillowMarket_v1.2-wip-partial.zip",
  );
});

test("a build holds the pack as it was when it began", async () => {
  const { id } = willowMarket();
  const pack = getPack(id);
  const cart = pack.models.find(({ name }) => name === "Market Cart")!;
  addRevision(id, cart.id, glb("tree.glb"), "import", "Changed meanwhile");
  updateModel(id, cart.id, { name: "Renamed" });
  const { files, pieces } = await prepareStorePack(id, showcase(), "1.0", { pack });
  assert.equal(pieces[0]!.revisionId, cart.selectedRevisionId);
  assert.ok(files["GLB/market-cart.glb"]);
});

test("a WIP build still needs the license, a scene and one piece with a GLB", async () => {
  const pack = willowMarket();
  updatePack(pack.id, { license: "" });
  assert.deepEqual(planStorePack(getPack(pack.id), { wip: true }).errors, [
    "Give the pack a license: CC0-1.0, CC-BY-4.0, CC-BY-SA-4.0, or the whole text of another. It becomes LICENSE.txt.",
  ]);
  await assert.rejects(prepareStorePack(pack.id, showcase(), "1.0", { wip: true }), /license/);

  const bare = createPack("Bare");
  updatePack(bare.id, { license: "Terms" });
  addModel(bare.id, "Empty Crate");
  assert.ok(
    planStorePack(getPack(bare.id), { wip: true }).errors.includes(
      "No piece has a GLB to include.",
    ),
  );
  const none = createPack("None");
  assert.ok(
    planStorePack(getPack(none.id), { wip: true }).errors.includes(
      "The pack has no deliverable models.",
    ),
  );
});

/** A valid GLB with no meshes or textures. */
function untextured(): Buffer {
  const json = Buffer.from(JSON.stringify({ asset: { version: "2.0" } }).padEnd(28, " "));
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + json.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, json]);
}

test("pieces in flat colours ship without a Textures folder, and export to distinct paths", async () => {
  const flat = createPack("Flat colours");
  const piece = acceptedPiece(flat.id, "Crate", "cart.glb");
  addRevision(flat.id, piece.id, untextured(), "blender", "Flat", { blend: Buffer.from("B") });
  updateModel(flat.id, piece.id, { status: "ready" });
  const revision = selectedRevision(getPack(flat.id).models[0]!)!;
  const file = path.join(dataDirectory, "packs", flat.id, revision.path);
  fs.writeFileSync(file.replace(/\.glb$/, ".checked.fbx"), "FBX");
  fs.writeFileSync(file.replace(/\.glb$/, ".turnaround.png"), "PNG");
  updatePack(flat.id, { license: "Terms" });
  stage(flat.id, piece.id);
  const { files } = await prepareStorePack(flat.id, showcase());
  assert.ok(files["GLB/crate.glb"]);
  assert.ok(!Object.keys(files).some((name) => name.startsWith("Textures/")));
  const readme = strFromU8(files["README.txt"]!);
  assert.doesNotMatch(readme, /Textures\/|textures/);
  assert.match(readme, /glTF binary\n[^]*Y-up, metres\n/);
  assert.doesNotMatch(readme, /vertex colours/);

  const pack = createPack("Duplicates");
  const crate = acceptedPiece(pack.id, "Crate", "cart.glb");
  acceptedPiece(pack.id, "crate", "lantern.glb");
  updatePack(pack.id, { license: "Terms" });
  stage(pack.id, crate.id);
  assert.deepEqual(planStorePack(getPack(pack.id)).errors, [
    "Two pieces export as crate. Rename or move one.",
  ]);
  assert.deepEqual(planStorePack(createPack("Empty")).errors, [
    "The pack has no deliverable models.",
    "Give the pack a license: CC0-1.0, CC-BY-4.0, CC-BY-SA-4.0, or the whole text of another. It becomes LICENSE.txt.",
    "The showcase scene Playground is empty. Pick a scene with pieces in it.",
  ]);
});

test("the showcase scene is the one picked, and falls back to the first scene", () => {
  const pack = willowMarket();
  const first = getPack(pack.id).scenes[0]!;
  const second = { ...first, id: "evening", name: "Evening Market" };
  setScene(pack.id, second);
  assert.equal(planStorePack(getPack(pack.id)).scene?.name, "Market Square");
  updatePack(pack.id, { showcaseSceneId: "evening" });
  const { scene } = planStorePack(getPack(pack.id));
  assert.equal(scene?.glbPath, "Scenes/evening-market.glb");
  assert.throws(() => updatePack(pack.id, { showcaseSceneId: "missing" }), /Scene not found/);
});

test("a showcase scene lit by an HDRI ships the map, its settings and its provenance", async () => {
  const pack = willowMarket();
  const source = path.join(dataDirectory, "meadow.hdr");
  fs.writeFileSync(source, tinyHdr());
  const { hdri } = importHdri(pack.id, source, {
    provenance: { author: "Poly Haven", license: "CC0", sourceUrl: "https://polyhaven.com/a/x" },
  });
  const scene = getPack(pack.id).scenes[0]!;
  setScene(pack.id, {
    ...scene,
    environment: { hdri: { path: hdri.path, rotation: 30, intensity: 2, blur: 0.2 } },
  });
  const { files } = await prepareStorePack(pack.id, showcase());
  assert.deepEqual(files["Scenes/market-square.hdr"], fs.readFileSync(source));
  const settings = JSON.parse(strFromU8(files["Scenes/market-square.json"]!));
  assert.deepEqual(settings.hdri, {
    file: "Scenes/market-square.hdr",
    rotation: 30,
    energy: Number((hdri.scale * 2).toPrecision(4)),
    background: true,
    blur: 0.2,
    provenance: { author: "Poly Haven", license: "CC0", sourceUrl: "https://polyhaven.com/a/x" },
  });
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  const entry = manifest.files.find((file: { kind: string }) => file.kind === "hdri");
  assert.equal(entry.path, "Scenes/market-square.hdr");
  assert.equal(entry.provenance.license, "CC0");
  assert.match(strFromU8(files["README.txt"]!), /and the HDRI it is lit by/);
  assert.match(strFromU8(files["README.txt"]!), /HDRI is by Poly Haven, licensed CC0/);
  // A scene without one ships no map.
  setScene(pack.id, scene);
  const plain = await prepareStorePack(pack.id, showcase());
  assert.equal(
    Object.keys(plain.files).some((name) => name.endsWith(".hdr")),
    false,
  );
});

test("the default file name follows the pack name", () => {
  assert.equal(storePackFileName("Willow Market"), "WillowMarket_v1.0.zip");
  assert.equal(storePackFileName("Willow — riverside market"), "WillowRiversideMarket_v1.0.zip");
  assert.equal(storePackFileName("——"), "Pack_v1.0.zip");
});

test("a piece whose FBX can't be converted fails the build", async () => {
  const pack = willowMarket();
  const cart = getPack(pack.id).models.find((model) => model.name === "Market Cart")!;
  fs.rmSync(
    path
      .join(dataDirectory, "packs", pack.id, selectedRevision(cart)!.path)
      .replace(/\.glb$/, ".checked.fbx"),
  );
  const previousBlender = process.env.CATKIT_BLENDER;
  process.env.CATKIT_BLENDER = path.join(dataDirectory, "no-blender");
  try {
    await assert.rejects(
      makeFbxCopies(pack.id, planStorePack(getPack(pack.id)).pieces.slice(0, 1), async () => {}),
      /^Error: Market Cart has no FBX: Blender was not found\./,
    );
  } finally {
    if (previousBlender === undefined) delete process.env.CATKIT_BLENDER;
    else process.env.CATKIT_BLENDER = previousBlender;
  }
});

test("a piece coloured by its vertices says what its material must read", async () => {
  const pack = willowMarket();
  const { document, binary } = parseGlb(glb("cart.glb"));
  const painted = structuredClone(document) as GlbDocument;
  const { attributes } = painted.meshes![0]!.primitives![0]!;
  attributes!.COLOR_0 = attributes!.NORMAL!;
  const source = path.join(dataDirectory, "painted.glb");
  fs.writeFileSync(source, writeGlb(painted, binary));
  acceptedPiece(pack.id, "Painted Cart", source);
  const { files } = await prepareStorePack(pack.id, showcase());
  const readme = strFromU8(files["README.txt"]!);
  assert.match(readme, / {2}Painted Cart — vertex colours, /);
  assert.match(readme, /Vertex Color > Use as Albedo/);
  assert.match(readme, /glTF binary with embedded textures/);
});

test("an expressive piece lists its expressions in the manifest and README", async () => {
  const pack = willowMarket();
  acceptedPiece(pack.id, "Talking head", "expressive-head.glb", "Characters");
  const { files } = await prepareStorePack(pack.id, showcase());
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  const named = (name: string) =>
    manifest.pieces.find((piece: { name: string }) => piece.name === name);
  assert.deepEqual(named("Talking head").expressions, ["blink", "smile"]);
  assert.equal(named("Market Cart").expressions, undefined);
  const readme = strFromU8(files["README.txt"]!);
  assert.match(readme, /  Talking head — .*expressions: blink, smile, collision: Capsule\n/);
  assert.match(readme, /Expressive pieces have named morph targets/);
  assert.match(readme, /FBX clips key every expression/);
});

test("an animated piece lists its clips in the manifest and README", async () => {
  const pack = willowMarket();
  acceptedPiece(pack.id, "Critter", "jointed-critter.glb", "Enemies");
  const { files } = await prepareStorePack(pack.id, showcase());
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  const critter = manifest.pieces.find((piece: { name: string }) => piece.name === "Critter");
  assert.equal(critter.materials, 0);
  assert.deepEqual(critter.parts.toSorted(), ["body", "head", "leg_l", "leg_r"]);
  assert.deepEqual(critter.clips, [
    { name: "die", seconds: 1, loop: false },
    { name: "hit", seconds: 0.417, loop: false },
    { name: "walk", seconds: 1, loop: true },
  ]);
  assert.equal(
    manifest.pieces.find((piece: { name: string }) => piece.name === "Market Cart").clips,
    undefined,
  );
  const readme = strFromU8(files["README.txt"]!);
  assert.match(
    readme,
    /  Critter — die \(plays once, 1\.00 s\), hit \(plays once, 0\.42 s\), walk \(loops, 1\.00 s\), collision: Box on body \+ Box on head \+ Box on leg_l \+ Box on leg_r\n/,
  );
  assert.match(readme, /each part that moves has its own shape/);
  assert.match(readme, /set the looping clips to loop/);
  assert.ok(files["GLB/Enemies/critter.glb"]);
  assert.ok(files["FBX/Enemies/critter.fbx"]);
});

test("characters on the standard skeleton list it, and root-motion clips their travel", async () => {
  const pack = willowMarket();
  acceptedPiece(pack.id, "Adult", "humanoid-adult.glb", "Characters");
  const { files } = await prepareStorePack(pack.id, showcase());
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  const adult = manifest.pieces.find((piece: { name: string }) => piece.name === "Adult");
  assert.equal(adult.skeleton, "humanoid");
  assert.deepEqual(adult.clips, [
    { name: "idle", seconds: 2, loop: true },
    {
      name: "walk",
      seconds: 1,
      loop: true,
      rootMotion: { distance: 0.756, travel: [0, 0, 0.756] },
    },
    { name: "wave", seconds: 1.5, loop: false },
  ]);
  const readme = strFromU8(files["README.txt"]!);
  assert.match(
    readme,
    /  Adult — standard humanoid skeleton, idle \(loops, 2\.00 s\), walk \(loops, 1\.00 s, root motion 0\.76 m forward\), wave/,
  );
  assert.match(readme, /Characters on the standard humanoid skeleton share its bones/);
  assert.match(readme, /Clips marked root motion move the Root bone/);
  const critterOnly = willowMarket();
  acceptedPiece(critterOnly.id, "Critter", "jointed-critter.glb", "Enemies");
  const plain = strFromU8(
    (await prepareStorePack(critterOnly.id, showcase())).files["README.txt"]!,
  );
  assert.doesNotMatch(plain, /humanoid|root motion/);
});

test("the release check blocks unready pieces and only warns on pack rules", () => {
  const pack = willowMarket();
  // The Kenney cart's footprint centre is 2.5 cm off the origin: a pack-rule failure.
  const check = releaseCheck(pack.id);
  const cart = check.pieces.find((piece) => piece.name === "Market Cart")!;
  const cartIssues = check.issues.filter((issue) => issue.modelId === cart.modelId);
  assert.ok(cartIssues.length > 0);
  assert.ok(cartIssues.every((issue) => issue.warning));
  assert.match(cartIssues.map((issue) => issue.text).join(" "), /^Pivot at the base: /);
  assert.deepEqual(
    check.issues.filter((issue) => !issue.warning),
    [],
  );
  assert.equal(check.version, "1.0");
  assert.equal(cart.versionNumber, 1);

  const stall = addModel(pack.id, "Apothecary Stall");
  addRevision(pack.id, stall.id, glb("lantern.glb"), "import", "Imported GLB");
  const blocked = releaseCheck(pack.id).issues.filter(
    (issue) => issue.modelId === stall.id && !issue.warning,
  );
  assert.deepEqual(
    blocked.map((issue) => [issue.text, issue.message]),
    [
      [
        "Not marked Ready (In progress).",
        "Apothecary Stall isn't accepted (In progress). Mark it Ready, or make it scene support.",
      ],
    ],
  );
  // Leaving it out makes it scene support, which releases skip.
  updateModel(pack.id, stall.id, { role: "scene-support" });
  assert.equal(
    releaseCheck(pack.id).pieces.some((piece) => piece.modelId === stall.id),
    false,
  );
});

test("the release check sees a piece's file change", () => {
  const pack = createPack("Rewritten piece");
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, glb("lantern.glb"), "import", "Imported GLB");
  const revision = getPack(pack.id).models[0]!.revisions[0]!;
  const file = path.join(dataDirectory, "packs", pack.id, revision.path);
  const lantern = inspectGlbComplexity(glb("lantern.glb")).triangles;
  assert.ok(inspectGlbComplexity(glb("tree.glb")).triangles > lantern);
  updateModel(pack.id, model.id, { triangleBudget: lantern });
  const overBudget = () =>
    releaseCheck(pack.id).issues.some((issue) => issue.text.startsWith("Triangles"));

  assert.equal(overBudget(), false);
  // Rewritten in place with a heavier model, the file is inspected again.
  fs.writeFileSync(file, glb("tree.glb"));
  assert.equal(overBudget(), true);
});

test("versions count up from 1.0 and name the file", () => {
  assert.equal(nextReleaseVersion([]), "1.0");
  const at = (version: string) => ({ version }) as StoreRelease;
  assert.equal(nextReleaseVersion([at("1.0")]), "1.1");
  assert.equal(nextReleaseVersion([at("1.0"), at("1.9")]), "1.10");
  assert.equal(nextReleaseVersion([at("2")]), "3");
  assert.equal(storePackFileName("Willow Market", "1.2"), "WillowMarket_v1.2.zip");
  for (const version of ["1.0", "2", "1.2.3"]) assert.ok(validReleaseVersion(version), version);
  for (const version of ["", "v1", "1..2", "1.0-beta", "../1"])
    assert.equal(validReleaseVersion(version), false, version);
});

test("a release compares the fitted collider and overrides, even on the same revision", async () => {
  const pack = willowMarket();
  const { files, pieces } = await prepareFiles(pack.id, showcase());
  const zip = path.join(dataDirectory, "market.zip");
  await writeStorePack(files, pieces, zip);
  const history = recordRelease(pack.id, "1.0", zip, files, pieces).releaseHistory!;
  const cart = pieces[0]!;
  assert.deepEqual((await reviewRelease(pack.id)).check.changes?.collisionChanges, []);

  updateModel(pack.id, cart.modelId, { collision: "none" });
  const disabled = await reviewRelease(pack.id);
  assert.equal(disabled.check.pieces[0]!.change, "updated");
  assert.equal(disabled.summary.collision.changes?.[0]?.after, "None");

  updateModel(pack.id, cart.modelId, { collision: null });
  addRevision(pack.id, cart.modelId, glb("rock-large.glb"), "blender", "Solid body");
  const { check, summary } = await reviewRelease(pack.id);
  const change = check.changes!.collisionChanges[0]!;
  assert.deepEqual(summary.collision.changes, [change]);
  assert.match(change.before, /Triangle mesh of 608 triangles/);
  assert.match(change.after, /Convex hull of 33 points/);

  const prior = history[0]!.pieces;
  const resized: StoreRelease["pieces"] = [{ ...prior[0]!, collisionSummary: "Box (1 × 2 × 3 m)" }];
  const next = [{ ...prior[0]!, collisionSummary: "Box (1 × 4 × 3 m)" }];
  const older = [{ ...history[0]!, pieces: resized }];
  assert.deepEqual(releaseChanges(next, older)?.updated, [cart.modelId]);
  delete resized[0]!.collisionSummary;
  assert.deepEqual(releaseChanges(next, older)?.collisionChanges, []);
});

test("a built release is recorded in History with its piece versions and hashes", async () => {
  const pack = willowMarket();
  await assert.rejects(prepareStorePack(pack.id, showcase(), "one"), /dotted numbers/);
  const first = await prepareStorePack(pack.id, showcase(), "1.0");
  assert.equal(JSON.parse(strFromU8(first.files["manifest.json"]!)).release, "1.0");
  const firstZip = path.join(dataDirectory, "WillowMarket_v1.0.zip");
  await writeStorePack(first.stored, first.pieces, firstZip);
  let saved = recordRelease(pack.id, "1.0", firstZip, first.stored, first.pieces);
  const [release] = saved.releaseHistory!;
  assert.equal(release!.fileName, "WillowMarket_v1.0.zip");
  assert.equal(release!.path, firstZip);
  assert.equal(release!.bytes, fs.statSync(firstZip).size);
  assert.equal(
    release!.sha256,
    crypto.createHash("sha256").update(fs.readFileSync(firstZip)).digest("hex"),
  );
  assert.deepEqual(
    release!.pieces.map((piece) => [piece.name, piece.versionNumber]),
    [
      ["Market Cart", 1],
      ["Street Lantern", 1],
    ],
  );
  const cartGlb = first.files["GLB/market-cart.glb"]!;
  assert.equal(
    release!.pieces[0]!.sha256,
    crypto.createHash("sha256").update(cartGlb).digest("hex"),
  );

  // A new version of the cart and a new piece show as changes in the next check.
  const cart = getPack(pack.id).models.find((model) => model.name === "Market Cart")!;
  addRevision(pack.id, cart.id, glb("cart.glb"), "blender", "Wider wheels", {
    blend: Buffer.from("BLENDER cart 2"),
  });
  acceptedPiece(pack.id, "Water Well", "lantern.glb");
  const check = releaseCheck(pack.id);
  assert.equal(check.version, "1.1");
  assert.deepEqual(
    check.pieces.map((piece) => [piece.name, piece.change ?? null]),
    [
      ["Market Cart", "updated"],
      ["Street Lantern", null],
      ["Water Well", "new"],
    ],
  );
  assert.deepEqual(check.savedFiles, [true]);
  assert.equal(releaseFile(pack.id, release!.sha256), firstZip);

  // Building a version again replaces its entry; a moved file can't be shown.
  saved = recordRelease(pack.id, "1.0", firstZip, first.stored, first.pieces);
  assert.equal(saved.releaseHistory!.length, 1);
  fs.rmSync(firstZip);
  assert.deepEqual(releaseCheck(pack.id).savedFiles, [false]);
  assert.equal(releaseFile(pack.id, release!.sha256), null);
});

test("the release check compares the pieces with the latest Godot check", () => {
  const pack = willowMarket();
  assert.equal(releaseCheck(pack.id).godot, null);
  const [cart, lantern] = planStorePack(getPack(pack.id)).pieces;
  const report = {
    checkedAt: "2026-10-07T12:00:00.000Z",
    pieces: [
      {
        modelId: cart!.modelId,
        name: cart!.name,
        revisionId: cart!.revisionId,
        status: "fail",
        issues: ["Godot reported 1 import error.", "Small."],
        importErrors: ["x".repeat(400)],
      },
      {
        modelId: lantern!.modelId,
        name: lantern!.name,
        revisionId: "older",
        status: "pass",
        issues: [],
        importErrors: [],
      },
    ],
  };
  const checks = path.join(dataDirectory, "packs", pack.id, "checks");
  fs.mkdirSync(checks, { recursive: true });
  fs.writeFileSync(path.join(checks, "godot-2026-10-07.json"), JSON.stringify(report));
  assert.deepEqual(releaseCheck(pack.id).godot, {
    checkedAt: report.checkedAt,
    report: "checks/godot-2026-10-07.json",
    checked: report.pieces.length,
    failing: [
      {
        modelId: cart!.modelId,
        name: "Market Cart",
        why: ["Godot reported 1 import error.", "Small.", `${"x".repeat(299)}…`],
      },
    ],
    changed: ["Street Lantern"],
  });
});

test("prepare_release says why each piece failed in Godot, for the first dozen", async () => {
  const pack = willowMarket();
  for (let index = 0; index < 13; index++) acceptedPiece(pack.id, `Cart ${index}`, "cart.glb");
  const { pieces } = planStorePack(getPack(pack.id));
  assert.equal(pieces.length, 15);
  const why = "The base is 2.0 cm off the ground (limit 1.0 cm).";
  const checks = path.join(dataDirectory, "packs", pack.id, "checks");
  fs.mkdirSync(checks, { recursive: true });
  fs.writeFileSync(
    path.join(checks, "godot-2026-10-07.json"),
    JSON.stringify({
      checkedAt: "2026-10-07T12:00:00.000Z",
      pieces: pieces.map(({ modelId, name, revisionId }) => ({
        modelId,
        name,
        revisionId,
        status: "fail",
        issues: Array(9).fill(why),
        importErrors: [],
      })),
    }),
  );
  const operation = releaseOperations.find(({ name }) => name === "prepare_release")!;
  const { data } = await operation.run(
    { packId: pack.id, godot: false } as never,
    { folder: dataDirectory } as never,
  );
  const { godot } = data as {
    godot: { failed: number; failing: object[]; alsoFailing: string[]; report: string };
  };
  assert.deepEqual([godot.failed, godot.failing.length], [15, 12]);
  assert.deepEqual(
    godot.alsoFailing,
    pieces.slice(12).map(({ name }) => name),
  );
  // The report has every reason, also the ones a piece's entry leaves out.
  assert.equal(JSON.parse(fs.readFileSync(godot.report, "utf8")).pieces[0].issues.length, 9);
  assert.deepEqual(godot.failing[0], {
    modelId: pieces[0]!.modelId,
    name: "Market Cart",
    why: [why, why, why],
    more: 6,
  });
});

test("manifest spots and showcase instances refer to the shipped GLB", async () => {
  const pack = willowMarket();
  const model = getPack(pack.id).models[0]!;
  const file = path.join(dataDirectory, "packs", pack.id, selectedRevision(model)!.path);
  const { document, binary } = parseGlb(fs.readFileSync(file));
  const gltf = document as { nodes: unknown[]; scenes: Array<{ nodes: number[] }> };
  gltf.scenes[0]!.nodes.push(gltf.nodes.length);
  gltf.nodes.push({ name: "socket_lamp", translation: [0, 1, 0] });
  fs.writeFileSync(file, writeGlb(gltf, binary));
  const { files } = await prepareStorePack(pack.id, showcase());
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  assert.deepEqual(manifest.pieces[0].spots, [
    { name: "socket_lamp", position: [0, 1, 0], rotation: [0, 0, 0, 1] },
  ]);
  const scene = JSON.parse(strFromU8(files[manifest.scene.settings]!));
  assert.deepEqual(scene.objects, [
    {
      id: "cart-1",
      glb: "GLB/market-cart.glb",
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: 1,
    },
  ]);
});

test("release effects keep table bytes, share a script and run in Godot", async (t) => {
  const pack = willowMarket();
  saveEffects(pack.id, { set: "starter", kinds: starter.kinds, effects: starter.effects });
  const { files } = await prepareStorePack(pack.id, showcase());
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  assert.equal(manifest.effectSets[0].effects.length, 8);
  const readme = strFromU8(files["README.txt"]!);
  for (const name of Object.keys(starter.effects))
    assert.ok(readme.includes("starter/" + name + "  "));
  assert.match(readme, /bow_spray .*waterline.*amount.*100% at 8 m\/s/);
  assert.deepEqual(
    files["effects/starter.fx.json"],
    readAssetBytes(pack.id, "effects/starter.fx.json"),
  );
  assert.equal(Object.keys(files).filter((name) => name.endsWith(".gd")).length, 1);
  assert.match(readme, /anywhere in your Godot project/);
  assert.ok(files["Blend/.gdignore"]);
  const godot = process.env.CATKIT_GODOT || "godot";
  if (spawnSync(godot, ["--version"]).error) {
    t.diagnostic("Godot unavailable");
    return;
  }
  // Compare living counts and the oldest, newest and average world position after each tick.
  // The mount moves 5 cm per tick, leaving a stationary ribbon behind its local head.
  const table = effectSetSchema.parse(starter);
  const traces = Object.fromEntries(
    Object.keys(table.effects).map((name) => {
      const player = playEffect(table, name);
      return [
        name,
        Array.from({ length: 61 }, (_, tick) => {
          const frame = player.step({
            position: new Vector3(tick * 50, 0, 0),
            velocity: new Vector3(3000, 0, 0),
          });
          const sum = frame.reduce((all, p) => all.add(p.center), new Vector3());
          const mean = sum.divideScalar(frame.length || 1);
          const ends = [frame[0], frame.at(-1)].map((p) => p?.center.toArray());
          return [frame.length, ...ends, mean.toArray()];
        }),
      ];
    }),
  );
  for (const prefix of ["", "Art/Sky Port/"]) {
    const project = fs.mkdtempSync(path.join(dataDirectory, "game"));
    for (const [file, bytes] of Object.entries(files)) {
      if (!file.startsWith("effects/") && !file.startsWith("Blend/")) continue;
      const out = path.join(project, prefix, file);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, bytes);
    }
    fs.writeFileSync(path.join(project, "project.godot"), "config_version=5\n");
    fs.writeFileSync(path.join(project, "traces.json"), JSON.stringify(traces));
    fs.writeFileSync(
      path.join(project, "check.gd"),
      `extends SceneTree
func _initialize():
    call_deferred("check")
func check():
    var mount := Node3D.new()
    root.add_child(mount)
    var traces = load("res://traces.json").data
    for file in ${JSON.stringify(manifest.effectSets[0].effects.map((e: { scene: string }) => "res://" + prefix + e.scene))}:
        var fx = load(file).instantiate()
        mount.position = Vector3.ZERO
        fx.velocity = Vector3(3000,0,0)
        mount.add_child(fx)
        for tick in 61:
            if tick:
                mount.position.x = tick * 0.05
                fx.advance()
            var sample = traces[fx.effect][tick]
            assert(fx.particles.size() == sample[0], fx.effect + str(tick))
            if sample[0]:
                var sum := Vector3.ZERO
                for p in fx.particles:
                    sum += p.center
                var found := [fx.particles[0].center, fx.particles[-1].center, sum / fx.particles.size()]
                for i in 3:
                    assert(found[i].distance_to(fx._vector(sample[i + 1])) < 0.1, fx.effect + str(tick))
            if tick == 5 and fx.effect in ["homing_trail","energy_bolt"]:
                assert(fx.particles.any(func(p): return p.local and abs(p.center.x-250) < 0.01))
                assert(fx.particles.any(func(p): return p.k.shape=="ribbon" and abs(p.center.x) < 0.01))
        fx._draw()
        fx.playing = false
        for i in 150:
            fx.advance()
        assert(fx.particles.is_empty())
        fx.amount = 0
        fx.playing = true
        assert(fx.particles.is_empty())
        fx.amount = 1000
        fx.size = 1500
        assert(not fx.particles.is_empty() and fx._factor == 1.5)
        fx.stop()
        fx.start()
        assert(fx.playing and fx.size == 1500 and not fx.particles.is_empty())
        fx.size = 100000
        assert(fx._factor == 100)
        fx.free()
    uneven_frames(load("res://${prefix}effects/starter/energy_bolt.tscn"))
    print("Eight effects played")
    quit()
# Frames and ticks don't line up, but the trail of a steady mount has even steps all the same.
func uneven_frames(scene):
    var mount := Node3D.new()
    root.add_child(mount)
    var fx = scene.instantiate()
    fx.velocity = Vector3(600000,0,0)
    mount.add_child(fx)
    for delta in [0.02, 0.005, 0.034, 0.05, 0.008, 0.016, 0.03]:
        mount.position.x += 600 * delta
        fx._process(delta)
        var knots = fx.particles.filter(func(p): return p.k.shape=="ribbon").map(func(p): return p.center.x)
        for i in range(1, knots.size()):
            assert(absf(knots[i]-knots[i-1]-10000) < 1, str(knots))
    assert(fx._tick == 10, str(fx._tick))
    fx.free()
`,
    );
    for (const args of [["--import"], ["--script", "check.gd", "--quit-after", "20"]]) {
      const result = spawnSync(godot, ["--headless", "--path", project, ...args], {
        encoding: "utf8",
        timeout: 30000,
      });
      assert.equal(result.status, 0, result.stderr.slice(0, 1600));
      assert.doesNotMatch(result.stderr + result.stdout, /ERROR|WARNING/);
      if (args.includes("--script")) assert.match(result.stdout, /Eight effects played/);
    }
  }
});

test("a licence named in short ships with its whole text, and any other text as it is", () => {
  const file = licenseFile("Willow Market", "cc by 4.0");
  assert.match(
    file,
    /^Willow Market is licensed under Creative Commons Attribution 4\.0 International \(CC-BY-4\.0\)\.\nhttps:\/\/creativecommons\.org\/licenses\/by\/4\.0\//,
  );
  assert.match(file, /Section 8 -- Interpretation\./);
  assert.match(licenseFile("Pack", "CC0"), /4\. Limitations and Disclaimers\./);
  assert.match(licenseFile("Pack", "CC-BY-SA-4.0"), /ShareAlike/);
  assert.equal(licenseFile("Pack", "Placeholder terms.\n"), "Placeholder terms.\n");
});

test("only a licence whose terms are certain is taken from its name", () => {
  for (const name of ["CC0", "cc0-1.0", "CC0 1.0 Universal", "Creative Commons Zero"])
    assert.equal(knownLicense(name), "CC0-1.0", name);
  for (const name of ["CC-BY-4.0", "CC BY 4.0", "Creative Commons Attribution 4.0 International"])
    assert.equal(knownLicense(name), "CC-BY-4.0", name);
  for (const name of ["CC-BY-SA-4.0", "cc by-sa 4.0"])
    assert.equal(knownLicense(name), "CC-BY-SA-4.0", name);
  for (const name of ["CC-BY", "CC-BY-3.0", "CC-BY-NC-4.0", "CC-BY-ND-4.0", "MIT", ""])
    assert.equal(knownLicense(name), null, name);
});

test("a licence that is only a name CatKit doesn't have is a warning", () => {
  const pack = willowMarket();
  updatePack(pack.id, { license: "MIT" });
  const { issues, errors } = planStorePack(getPack(pack.id));
  assert.deepEqual(errors, []);
  assert.match(issues.find(({ area }) => area === "license")!.message, /just “MIT”/);
  for (const license of ["CC-BY-4.0", "All rights reserved.\nAsk before you use it."]) {
    updatePack(pack.id, { license });
    assert.ok(!planStorePack(getPack(pack.id)).issues.some(({ area }) => area === "license"));
  }
});

test("the showcase scene's picture and the person's notes are in the ZIP", async () => {
  const pack = willowMarket();
  updatePack(pack.id, { license: "CC0-1.0", releaseNotes: "Thanks for trying the market.\n" });
  const { files } = await prepareStorePack(pack.id, showcase());
  assert.deepEqual(Buffer.from(files["Scenes/market-square.png"]!), showcase().picture);
  const { scene, files: listed } = JSON.parse(strFromU8(files["manifest.json"]!));
  assert.equal(scene.picture, "Scenes/market-square.png");
  assert.equal(
    listed.find(({ path }: { path: string }) => path === scene.picture).kind,
    "scene-picture",
  );
  const readme = strFromU8(files["README.txt"]!);
  assert.match(readme, /^Willow Market\n\nThanks for trying the market\.\n\n2 pieces/);
  assert.match(readme, /Licensed under Creative Commons Zero v1\.0 Universal/);
  await assert.rejects(
    prepareStorePack(pack.id, { ...showcase(), picture: Buffer.from("no") }),
    /could not be drawn/,
  );
});

test("a release's summary says what it will hold before it is built", async () => {
  const pack = willowMarket();
  updatePack(pack.id, { license: "cc0" });
  const cart = getPack(pack.id).models[0]!;
  updateModel(pack.id, cart.id, { collision: "none" });
  const { summary } = await reviewRelease(pack.id);
  assert.equal(summary.license, "Creative Commons Zero v1.0 Universal (CC0-1.0), in full");
  assert.equal(summary.showcaseScene?.name, "Market Square");
  assert.deepEqual(summary.collision.shapes.flatMap(({ models }) => models).toSorted(), [
    "Market Cart",
    "Street Lantern",
  ]);
  assert.match(
    summary.collision.shapes.find(({ models }) => models.includes("Market Cart"))!.shape,
    /^None: /,
  );
});

test("the picture credits visible support models omitted from the scene GLB once", async () => {
  const pack = willowMarket();
  const scene = getPack(pack.id).scenes[0]!;
  const cart = scene.objects[0]!;
  updateModel(pack.id, cart.modelId, { role: "scene-support" });
  setScene(pack.id, {
    ...scene,
    objects: [cart, { ...cart, id: "copy", colors: { Wood: { color: "#122334" } } }],
  });
  const { files } = await prepareStorePack(pack.id, showcase());
  assert.deepEqual(JSON.parse(strFromU8(files["manifest.json"]!)).scene.omittedModels, [
    "Market Cart",
  ]);
  assert.match(
    strFromU8(files["README.txt"]!),
    /picture but omitted from the scene GLB: Market Cart/,
  );
  assert.deepEqual(Buffer.from(files["Scenes/market-square.png"]!), showcase().picture);
});
