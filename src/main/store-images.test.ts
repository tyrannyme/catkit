import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { planStoreImages } from "../shared/store-images.ts";
import { addModel, addRevision, createPack, getPack, setScene, updateModel } from "./store.ts";
import { checkStoreImagesFolder, storeImagesFolderIn, writeStoreImages } from "./store-images.ts";

const fixtures = new URL("../../fixtures/", import.meta.url);
const glb = (name: string) => fs.readFileSync(new URL(name, fixtures));
let directory: string;
let previousData: string | undefined;

beforeEach(() => {
  previousData = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-store-images-test-"));
  process.env.CATKIT_DATA_DIR = path.join(directory, "data");
});

afterEach(() => {
  if (previousData === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousData;
  fs.rmSync(directory, { recursive: true, force: true });
});

const bytes = (text: string) => new TextEncoder().encode(text);
const files = (root: string) =>
  (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((file) => fs.statSync(path.join(root, file)).isFile())
    .map((file) => file.replaceAll(path.sep, "/"))
    .sort();

test("an earlier run's images are replaced, and nothing else is left behind", () => {
  const folder = path.join(directory, "out", "Market_itch");
  writeStoreImages(folder, [
    ["itch-images.json", bytes("{}")],
    ["cover.png", bytes("first")],
    ["pieces/old/cart.png", bytes("old")],
  ]);
  writeStoreImages(folder, [
    ["itch-images.json", bytes("{}")],
    ["cover.png", bytes("second")],
    ["pieces/cart.png", bytes("new")],
  ]);
  assert.deepEqual(files(folder), ["cover.png", "itch-images.json", "pieces/cart.png"]);
  assert.equal(fs.readFileSync(path.join(folder, "cover.png"), "utf8"), "second");
  // The staging folder beside it is gone.
  assert.deepEqual(fs.readdirSync(path.dirname(folder)), ["Market_itch"]);
});

test("a folder with other files in it is refused and left alone", () => {
  const folder = path.join(directory, "mine");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "notes.txt"), "mine");
  assert.throws(() => checkStoreImagesFolder(folder), /already has files in it/);
  assert.throws(() => writeStoreImages(folder, [["cover.png", bytes("x")]]), /already has files/);
  assert.equal(fs.readFileSync(path.join(folder, "notes.txt"), "utf8"), "mine");
  // An empty folder, a new one and a file in the way.
  fs.mkdirSync(path.join(directory, "empty"));
  checkStoreImagesFolder(path.join(directory, "empty"));
  checkStoreImagesFolder(path.join(directory, "new"));
  assert.throws(() => checkStoreImagesFolder(path.join(folder, "notes.txt")), /is a file/);
});

test("a rerun never takes files CatKit didn't render with it", () => {
  const folder = path.join(directory, "Market_itch");
  const first: Array<[string, Uint8Array]> = [
    ["itch-images.json", bytes("{}")],
    ["cover.png", bytes("first")],
    ["pieces/Props/cart.png", bytes("cart")],
  ];
  writeStoreImages(folder, first);
  // A store description, a ZIP or a stray file among the pieces: each stops the rerun.
  for (const extra of ["store-description.md", "Market_v1.0.zip", "pieces/Props/notes.txt"]) {
    fs.writeFileSync(path.join(folder, extra), "mine");
    assert.throws(() => writeStoreImages(folder, first), /already has files in it/);
    assert.equal(fs.readFileSync(path.join(folder, extra), "utf8"), "mine");
    assert.equal(fs.readFileSync(path.join(folder, "cover.png"), "utf8"), "first");
    fs.rmSync(path.join(folder, extra));
  }
  // Someone's own cover.png in an otherwise empty folder isn't an earlier run.
  const other = path.join(directory, "art");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "cover.png"), "mine");
  assert.throws(() => checkStoreImagesFolder(other), /already has files in it/);
  writeStoreImages(folder, first);
  assert.deepEqual(fs.readdirSync(directory).sort(), ["Market_itch", "art"]);
});

test("a link to the folder is written through, not replaced", () => {
  const real = path.join(directory, "real");
  const link = path.join(directory, "link");
  writeStoreImages(real, [["itch-images.json", bytes("{}")]]);
  fs.symlinkSync(real, link);
  writeStoreImages(link, [
    ["itch-images.json", bytes("{}")],
    ["cover.png", bytes("new")],
  ]);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(real, "cover.png"), "utf8"), "new");
});

test("the images go into a folder named after the pack, inside the one chosen", () => {
  assert.equal(
    storeImagesFolderIn(path.join(directory, "Downloads"), "Market_itch"),
    path.join(directory, "Downloads", "Market_itch"),
  );
  // Choosing an earlier run's folder itself renders into it again.
  assert.equal(
    storeImagesFolderIn(path.join(directory, "Market_itch"), "Market_itch"),
    path.join(directory, "Market_itch"),
  );
});

test("a path that would leave the folder is refused, and the earlier images stay", () => {
  const folder = path.join(directory, "out");
  writeStoreImages(folder, [["itch-images.json", bytes("{}")]]);
  assert.throws(() => writeStoreImages(folder, [["../escape.png", bytes("x")]]));
  assert.deepEqual(files(folder), ["itch-images.json"]);
  assert.ok(!fs.existsSync(path.join(directory, "escape.png")));
});

test("the images show each deliverable piece with a GLB, in pack order, and the showcase scene", () => {
  const pack = createPack("Market");
  const model = (name: string, fixture?: string, patch = {}) => {
    const created = addModel(pack.id, name);
    if (fixture) addRevision(pack.id, created.id, glb(fixture), "import", "Imported");
    updateModel(pack.id, created.id, patch);
    return created;
  };
  const cart = model("Market Cart", "cart.glb", { folder: "Props" });
  model("Street Lantern", "lantern.glb");
  model("Backdrop rock", "cart.glb", { role: "scene-support" });
  model("Planned well");
  // An empty scene can't be shown.
  assert.match(planStoreImages(getPack(pack.id)).problem ?? "", /is empty/);
  setScene(pack.id, {
    ...getPack(pack.id).scenes[0]!,
    objects: [{ id: "a", modelId: cart.id, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }],
  });
  const plan = planStoreImages(getPack(pack.id));
  assert.equal(plan.problem, undefined);
  assert.equal(plan.scene?.id, getPack(pack.id).scenes[0]!.id);
  // Neither Ready status nor the license matters to pictures.
  assert.deepEqual(
    plan.pieces.map(({ name, image }) => [name, image]),
    [
      ["Market Cart", "pieces/Props/market-cart.png"],
      ["Street Lantern", "pieces/street-lantern.png"],
    ],
  );
  // A second piece that would take the lantern's file name would be missing from the
  // images, so the pack is refused rather than rendered without it.
  model("Street lantern", "lantern.glb");
  assert.match(planStoreImages(getPack(pack.id)).problem ?? "", /Two pieces export as/);
});
