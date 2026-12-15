import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { unzipSync } from "fflate";
import {
  addModel,
  addModels,
  addRevision,
  appendThreadChat,
  copyFromPack,
  createPack,
  deleteModel,
  deleteScene,
  editModels,
  exportBackup,
  getPack,
  getPackText,
  importHdri,
  importModel,
  listPacks,
  readRevisionBlendBytes,
  readRevisionScripts,
  readRevisionVoxBytes,
  readAsset,
  readAssetBytes,
  readThumbnail,
  removeReference,
  removeCapture,
  addModelReference,
  addPdfDocument,
  addReference,
  renameCapture,
  saveAnnotation,
  saveCapture,
  saveThumbnail,
  setPackCover,
  setPackFavorite,
  setScene,
  updateModel,
} from "./store.ts";
import { tinyHdr } from "../../tests/hdri-fixture.ts";

const fixture = fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));
let dataDirectory: string;
let previousDirectory: string | undefined;

beforeEach(() => {
  previousDirectory = process.env.CATKIT_DATA_DIR;
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-store-test-"));
  process.env.CATKIT_DATA_DIR = dataDirectory;
});

afterEach(() => {
  if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousDirectory;
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

test("editable sources survive revisions and pack export", async () => {
  const pack = createPack("Source round trip");
  const model = addModel(pack.id, "Lantern");
  const script = "import bpy\n# Lantern construction\n";
  const blend = Buffer.from("BLENDER-v420isolated model fixture");
  const vox = Buffer.from("VOX model fixture");
  addRevision(pack.id, model.id, fixture, "blender", "Created", { script, blend, vox });
  addRevision(pack.id, model.id, fixture, "blender", "Refined", { script: "# Refine lantern\n" });

  const savedModel = getPack(pack.id).models[0]!;
  const original = savedModel.revisions[0]!;
  const refined = savedModel.revisions[1]!;
  assert.equal(savedModel.selectedRevisionId, refined.id);
  assert.ok(original.scriptPath);
  assert.ok(original.blendPath);
  assert.ok(refined.scriptPath);
  assert.equal(refined.blendPath, undefined);
  assert.notEqual(original.scriptPath, refined.scriptPath);

  const destination = path.join(dataDirectory, "pack.zip");
  await exportBackup(pack.id, destination);
  const archive = unzipSync(fs.readFileSync(destination));
  assert.equal(Buffer.from(archive[original.scriptPath]!).toString("utf8"), script);
  assert.deepEqual(Buffer.from(archive[original.blendPath]!), blend);
  assert.equal(Buffer.from(archive[refined.scriptPath]!).toString("utf8"), "# Refine lantern\n");
  assert.deepEqual(Buffer.from(archive[original.path]!), fixture);
  assert.deepEqual(Buffer.from(archive[refined.path]!), fixture);
  assert.deepEqual(readRevisionBlendBytes(pack.id, model.id, original.id), blend);
  assert.deepEqual(Buffer.from(archive[original.voxPath!]!), vox);
  assert.deepEqual(readRevisionVoxBytes(pack.id, model.id, original.id), vox);
  assert.equal(readRevisionVoxBytes(pack.id, model.id, refined.id), undefined);
  assert.throws(
    () =>
      addRevision(pack.id, model.id, fixture, "blender", "Bad voxels", {
        vox: Buffer.from("not a vox"),
      }),
    /Only MagicaVoxel/,
  );
  assert.throws(() => readRevisionBlendBytes(pack.id, model.id), /no Blender source file/);
});

test("revision ancestry records the source revision", () => {
  const pack = createPack("Model lineage");
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, fixture, "import", "Original");
  const original = getPack(pack.id).models[0]!.revisions[0]!;
  addRevision(pack.id, model.id, fixture, "blender", "Edited", { parentRevisionId: original.id });
  assert.equal(getPack(pack.id).models[0]!.revisions[1]!.parentRevisionId, original.id);
  assert.throws(
    () =>
      addRevision(pack.id, model.id, fixture, "blender", "Invalid", {
        parentRevisionId: crypto.randomUUID(),
      }),
    /Parent revision not found/,
  );
});

test("GLB-only revisions remain compatible with export", async () => {
  const pack = createPack("Existing pack");
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, fixture, "import", "Imported");
  const revision = getPack(pack.id).models[0]!.revisions[0]!;
  assert.equal(revision.scriptPath, undefined);
  assert.equal(revision.blendPath, undefined);

  const destination = path.join(dataDirectory, "existing.zip");
  await exportBackup(pack.id, destination);
  const archive = unzipSync(fs.readFileSync(destination));
  assert.deepEqual(Buffer.from(archive[revision.path]!), fixture);
  assert.equal(
    Object.keys(archive).some((name) => /\.(py|blend)$/.test(name)),
    false,
  );
});

test("invalid model bytes do not persist source artifacts or revisions", () => {
  const pack = createPack("Invalid output");
  const model = addModel(pack.id, "Broken model");
  assert.throws(
    () =>
      addRevision(pack.id, model.id, Buffer.from("invalid"), "blender", "Broken", {
        script: "# Should never be saved\n",
      }),
    /valid binary GLB/,
  );
  assert.deepEqual(getPack(pack.id).models[0]!.revisions, []);
  assert.equal(fs.existsSync(path.join(dataDirectory, "packs", pack.id, "models")), false);
});

test("oversized scripts are rejected before model files or manifest changes", () => {
  const pack = createPack("Oversized source");
  const model = addModel(pack.id, "Lantern");
  assert.throws(
    () =>
      addRevision(pack.id, model.id, fixture, "blender", "Too large", {
        script: "x".repeat(1024 * 1024 + 1),
      }),
    /scripts must be under 1 MB/,
  );
  assert.deepEqual(getPack(pack.id).models[0]!.revisions, []);
  assert.equal(fs.existsSync(path.join(dataDirectory, "packs", pack.id, "models")), false);
});

test("captures retain their source scene through edits and export while legacy captures remain valid", async () => {
  const pack = createPack("Multiple previews");
  const source = pack.scenes[0]!;
  const bytes = Buffer.from("capture fixture").toString("base64");
  const legacy = saveCapture(pack.id, bytes);
  const saved = saveCapture(pack.id, bytes, source.id);
  const capture = saved.captures.at(-1)!;
  assert.equal(saved.captureScenes?.[legacy.captures[0]!], undefined);
  assert.equal(saved.captureScenes?.[capture], source.id);
  setScene(pack.id, { ...source, name: "Golden hour" });
  assert.equal(getPack(pack.id).captureScenes?.[capture], source.id);
  assert.throws(() => saveCapture(pack.id, bytes, "missing"), /scene not found/);
  assert.equal(getPack(pack.id).captures.length, 2);
  const destination = path.join(dataDirectory, "previews.zip");
  await exportBackup(pack.id, destination);
  const files = unzipSync(fs.readFileSync(destination));
  const manifest = JSON.parse(Buffer.from(files["pack.json"]!).toString());
  assert.equal(manifest.captureScenes[capture], source.id);
});

test("deleting a model removes every scene instance while retaining old asset files", () => {
  const pack = createPack("Model removal");
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, fixture, "import", "Imported");
  const revisionPath = getPack(pack.id).models[0]!.revisions[0]!.path;
  const second = addModel(pack.id, "Tree");
  const scene = pack.scenes[0]!;
  setScene(pack.id, {
    ...scene,
    objects: [
      {
        id: crypto.randomUUID(),
        modelId: model.id,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: 1,
      },
      {
        id: crypto.randomUUID(),
        modelId: second.id,
        position: [1, 0, 0],
        rotation: [0, 0, 0],
        scale: 1,
      },
    ],
  });
  deleteModel(pack.id, model.id);
  const saved = getPack(pack.id);
  assert.deepEqual(
    saved.models.map((item) => item.id),
    [second.id],
  );
  assert.deepEqual(
    saved.scenes[0]!.objects.map((item) => item.modelId),
    [second.id],
  );
  assert.ok(readAsset(pack.id, revisionPath).startsWith("data:model/gltf-binary;base64,"));
  assert.equal(readAssetBytes(pack.id, revisionPath).subarray(0, 4).toString(), "glTF");
});

test("saved thumbnails stay outside the pack and redraw when the model file changes", () => {
  const pack = createPack("Thumbnails");
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, fixture, "blender", "Created");
  const revisionPath = getPack(pack.id).models[0]!.revisions[0]!.path;
  const image = new Uint8Array([82, 73, 70, 70]);

  assert.equal(readThumbnail(pack.id, revisionPath), null);
  saveThumbnail(pack.id, revisionPath, image);
  assert.deepEqual(new Uint8Array(readThumbnail(pack.id, revisionPath)!), image);
  const packFolder = path.join(dataDirectory, "packs", pack.id);
  assert.ok(
    !fs.readdirSync(packFolder, { recursive: true }).some((file) => String(file).endsWith(".webp")),
  );

  fs.appendFileSync(path.join(packFolder, revisionPath), Buffer.alloc(4));
  assert.equal(readThumbnail(pack.id, revisionPath), null);

  assert.equal(readThumbnail(pack.id, "models/missing.glb"), null);
  assert.throws(() => readThumbnail(pack.id, "../escape.glb"), /Invalid asset path/);
  assert.throws(
    () => saveThumbnail(pack.id, revisionPath, new Uint8Array(3 * 1024 * 1024)),
    /too large/,
  );
});

test("scene deletion keeps captures available and refuses to delete the last scene", () => {
  const pack = createPack("Scene removal");
  const original = pack.scenes[0]!;
  const second = { ...original, id: crypto.randomUUID(), name: "Second" };
  setScene(pack.id, second);
  const capture = saveCapture(pack.id, Buffer.from("image").toString("base64"), second.id)
    .captures[0]!;
  deleteScene(pack.id, second.id);
  const saved = getPack(pack.id);
  assert.deepEqual(
    saved.scenes.map((scene) => scene.id),
    [original.id],
  );
  assert.deepEqual(saved.captures, [capture]);
  assert.equal(saved.captureScenes?.[capture], undefined);
  assert.throws(() => deleteScene(pack.id, original.id), /at least one scene/);
});

test("removing a capture hides it from the shelf but keeps old chat image paths readable", () => {
  const pack = createPack("Capture removal");
  const relative = saveCapture(pack.id, Buffer.from("image").toString("base64")).captures[0]!;
  renameCapture(pack.id, relative, "Hero view");
  assert.equal(getPack(pack.id).captureNames?.[relative], "Hero view");
  removeCapture(pack.id, relative);
  const saved = getPack(pack.id);
  assert.deepEqual(saved.captures, []);
  assert.equal(saved.captureNames?.[relative], undefined);
  assert.equal(
    readAsset(pack.id, relative),
    `data:image/png;base64,${Buffer.from("image").toString("base64")}`,
  );
});

test("favorite packs sort first without counting as an edit", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00Z") });
  const older = createPack("Older");
  t.mock.timers.tick(1000);
  const newer = createPack("Newer");
  t.mock.timers.tick(1000);
  const saved = getPack(older.id);

  setPackFavorite(older.id, true);
  assert.equal(getPack(older.id).updatedAt, saved.updatedAt);
  assert.deepEqual(
    listPacks().map((summary) => [summary.name, summary.favorite]),
    [
      ["Older", true],
      ["Newer", false],
    ],
  );

  setPackFavorite(older.id, false);
  assert.equal(getPack(older.id).favorite, undefined);
  assert.equal(listPacks()[0]?.id, newer.id);
});

test("pack summaries count ready and planned models for the pack switcher", () => {
  const pack = createPack("Counts");
  updateModel(pack.id, addModel(pack.id, "Backdrop").id, { role: "scene-support" });
  const ready = addModel(pack.id, "Ready one");
  addModel(pack.id, "Planned one");
  const working = addModel(pack.id, "Working one");
  updateModel(pack.id, ready.id, { status: "ready" });
  updateModel(pack.id, working.id, { status: "in-progress" });
  const summary = listPacks().find((item) => item.id === pack.id)!;
  assert.equal(summary.modelCount, 4);
  assert.equal(summary.deliverableCount, 3);
  assert.equal(summary.readyCount, 1);
  assert.equal(summary.plannedCount, 1);
});

test("a pack's cover is its chosen capture, else its latest one", () => {
  const pack = createPack("Covers");
  assert.equal(listPacks().find((item) => item.id === pack.id)?.cover, null);
  const bytes = Buffer.from("capture fixture").toString("base64");
  const first = saveCapture(pack.id, bytes).captures.at(-1)!;
  const second = saveCapture(pack.id, bytes).captures.at(-1)!;
  const cover = () => listPacks().find((item) => item.id === pack.id)?.cover;
  assert.equal(cover(), second);

  const saved = getPack(pack.id);
  setPackCover(pack.id, first);
  assert.equal(cover(), first);
  assert.equal(getPack(pack.id).updatedAt, saved.updatedAt);
  assert.throws(() => setPackCover(pack.id, "captures/missing.png"), /Capture not found/);

  setPackCover(pack.id, null);
  assert.equal(cover(), second);
  setPackCover(pack.id, first);
  removeCapture(pack.id, first);
  assert.equal(getPack(pack.id).coverCapture, undefined);
  assert.equal(cover(), second);
});

test("annotated views are saved as pack images outside the capture shelf", () => {
  const pack = createPack("Annotations");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const relative = saveAnnotation(pack.id, png.toString("base64"));
  assert.match(relative, /^annotations\/[a-f0-9-]{36}\.png$/);
  const saved = getPack(pack.id);
  assert.deepEqual(saved.annotations, [relative]);
  assert.deepEqual(saved.captures, pack.captures);
  assert.equal(readAsset(pack.id, relative), `data:image/png;base64,${png.toString("base64")}`);
  assert.throws(() => saveAnnotation(pack.id, Buffer.from("not a png").toString("base64")), /PNG/);
});

test("the manifest is written compact, and an older pretty one still reads and is kept fresh", () => {
  const pack = createPack("Compact");
  const manifest = path.join(dataDirectory, "packs", pack.id, "pack.json");
  const compact = fs.readFileSync(manifest, "utf8");
  assert.equal(compact.includes("\n"), false);
  // Older packs are pretty-printed.
  const pretty = JSON.stringify(JSON.parse(compact), null, 2);
  fs.writeFileSync(manifest, pretty);
  assert.equal(getPack(pack.id).name, "Compact");
  assert.equal(JSON.parse(getPackText(pack.id)).name, "Compact");
  addModel(pack.id, "Lantern");
  assert.equal(fs.readFileSync(manifest, "utf8").includes("\n"), false);
});

test("the window's copy follows every save without being read again", () => {
  const pack = createPack("Copy");
  const first = JSON.parse(getPackText(pack.id));
  assert.equal(first.models.length, 0);
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, fixture, "blender", "first");
  const text = JSON.parse(getPackText(pack.id));
  assert.deepEqual(text, JSON.parse(JSON.stringify(getPack(pack.id))));
  assert.equal(text.models[0].revisions.length, 1);
  // Another writer replaces the file: the stamp, not the copy, decides what is current.
  const manifest = path.join(dataDirectory, "packs", pack.id, "pack.json");
  const stored = JSON.parse(fs.readFileSync(manifest, "utf8"));
  stored.name = "Renamed elsewhere";
  fs.writeFileSync(`${manifest}.other`, JSON.stringify(stored));
  fs.renameSync(`${manifest}.other`, manifest);
  assert.equal(JSON.parse(getPackText(pack.id)).name, "Renamed elsewhere");
});

test("a revision's files are written before the pack lock is taken, and kept only if it saves", () => {
  const pack = createPack("Files first");
  const model = addModel(pack.id, "Lantern");
  const lock = path.join(dataDirectory, "packs", ".locks", `${pack.id}.lock`);
  const folder = path.join(dataDirectory, "packs", pack.id, "models", model.id);
  const original = fs.writeFileSync;
  const lockedWrites: string[] = [];
  fs.writeFileSync = ((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (typeof target === "string" && /\.(glb|blend|py)$/.test(target) && fs.existsSync(lock))
      lockedWrites.push(target);
    return (original as (...args: unknown[]) => void)(target, ...rest);
  }) as typeof fs.writeFileSync;
  try {
    addRevision(pack.id, model.id, fixture, "blender", "ok", {
      script: "print(1)",
      blend: Buffer.from("BLENDER"),
    });
    assert.deepEqual(lockedWrites, []);
    const revision = getPack(pack.id).models[0]!.revisions[0]!;
    assert.deepEqual(
      fs.readdirSync(folder).sort(),
      [
        path.basename(revision.path),
        path.basename(revision.scriptPath!),
        path.basename(revision.blendPath!),
      ].sort(),
    );
    // A manifest edit that is refused leaves none of the new files behind.
    assert.throws(
      () =>
        addRevision(pack.id, model.id, fixture, "blender", "bad parent", {
          script: "print(2)",
          blend: Buffer.from("BLENDER"),
          parentRevisionId: crypto.randomUUID(),
        }),
      /Parent revision not found/,
    );
    assert.equal(fs.readdirSync(folder).length, 3);
    assert.equal(getPack(pack.id).models[0]!.revisions.length, 1);
    assert.equal(fs.existsSync(lock), false);
    // A model that isn't there leaves no folder either.
    const missing = crypto.randomUUID();
    assert.throws(() => addRevision(pack.id, missing, fixture, "blender", "x"), /Model not found/);
    assert.equal(
      fs.existsSync(path.join(dataDirectory, "packs", pack.id, "models", missing)),
      false,
    );
    assert.throws(
      () => addRevision(crypto.randomUUID(), model.id, fixture, "blender", "x"),
      /Pack not found/,
    );
  } finally {
    fs.writeFileSync = original;
  }
});

test("captures and references write their image before the lock and clean up if refused", () => {
  const pack = createPack("Images");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString(
    "base64",
  );
  const saved = saveCapture(pack.id, png);
  assert.equal(saved.captures.length, 1);
  assert.throws(() => saveCapture(pack.id, png, crypto.randomUUID()), /scene not found/);
  assert.equal(fs.readdirSync(path.join(dataDirectory, "packs", pack.id, "captures")).length, 1);
  assert.equal(addReference(pack.id, "Ref", png, "image/png").references.length, 1);
  assert.throws(() => addReference(pack.id, "Ref", png, "image/gif"), /PNG, JPEG, or WebP/);
  assert.equal(fs.readdirSync(path.join(dataDirectory, "packs", pack.id, "references")).length, 1);
});

test("a revision's files stay once the manifest names them, even if something fails after the save", () => {
  const pack = createPack("After the save");
  const model = addModel(pack.id, "Lantern");
  const folder = path.join(dataDirectory, "packs", pack.id, "models", model.id);
  const originalRemove = fs.rmSync;
  const lockPath = path.join(dataDirectory, "packs", ".locks", `${pack.id}.lock`);
  // Releasing the lock fails after the manifest was written (Windows can refuse this).
  // The save stands: the release only warns.
  fs.rmSync = ((target: fs.PathLike, options?: fs.RmOptions) => {
    originalRemove(target, options);
    if (target === lockPath)
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
  }) as typeof fs.rmSync;
  const originalError = console.error;
  console.error = () => {};
  try {
    addRevision(pack.id, model.id, fixture, "blender", "saved", { script: "print(1)" });
  } finally {
    fs.rmSync = originalRemove;
    console.error = originalError;
  }
  const revision = getPack(pack.id).models[0]!.revisions[0]!;
  assert.equal(revision.note, "saved");
  assert.ok(fs.existsSync(path.join(dataDirectory, "packs", pack.id, revision.path)));
  assert.ok(fs.existsSync(path.join(dataDirectory, "packs", pack.id, revision.scriptPath!)));
  assert.equal(fs.readdirSync(folder).length, 2);
});

test("a saved revision is not undone when the window's copy can't be kept", () => {
  const pack = createPack("Unreadable stamp");
  const model = addModel(pack.id, "Lantern");
  const manifest = path.join(dataDirectory, "packs", pack.id, "pack.json");
  const originalStat = fs.statSync;
  fs.statSync = ((target: fs.PathLike, ...rest: unknown[]) => {
    if (target === manifest) throw new Error("stat failed");
    return (originalStat as (...args: unknown[]) => unknown)(target, ...rest);
  }) as typeof fs.statSync;
  try {
    addRevision(pack.id, model.id, fixture, "blender", "saved");
  } finally {
    fs.statSync = originalStat;
  }
  const revision = getPack(pack.id).models[0]!.revisions[0]!;
  assert.ok(fs.existsSync(path.join(dataDirectory, "packs", pack.id, revision.path)));
});

test("addModels and editModels change many models in one write, or none", () => {
  const pack = createPack("Folders");
  const [oak, pine, rock] = addModels(pack.id, [
    { name: "Oak", folder: "Nature/Trees/", tags: ["wood"] },
    { name: "Pine", brief: "Tall", folder: "Nature/Trees" },
    { name: "Rock", triangleBudget: 800 },
  ]);
  assert.deepEqual(
    [oak, pine, rock].map((model) => [model!.folder, model!.status, model!.triangleBudget]),
    [
      ["Nature/Trees", "planned", undefined],
      ["Nature/Trees", "planned", undefined],
      [undefined, "planned", 800],
    ],
  );
  assert.throws(() => addModels(pack.id, [{ name: "Ok" }, { name: "Bad", folder: "../x" }]));
  assert.equal(getPack(pack.id).models.length, 3, "an invalid entry adds none");

  const edited = editModels(pack.id, [
    { modelIds: [oak!.id, pine!.id], addTags: ["foliage"], role: "scene-support" },
    { modelIds: [oak!.id, rock!.id], folder: "Nature", removeTags: ["Wood"] },
  ]);
  const [a, b, c] = edited.models;
  assert.deepEqual(a!.tags, ["foliage"]);
  assert.equal(a!.folder, "Nature");
  assert.equal(b!.role, "scene-support");
  assert.equal(c!.folder, "Nature");
  assert.throws(
    () => editModels(pack.id, [{ modelIds: [oak!.id, crypto.randomUUID()], folder: "" }]),
    /Model not found/,
  );
  assert.equal(getPack(pack.id).models[0]!.folder, "Nature", "a missing model changes none");
});

test("removeReference takes a reference off the pack or a model and keeps its file", () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
    "base64",
  );
  const pack = createPack("References");
  const model = addModel(pack.id, "Crate");
  const packReference = addReference(pack.id, "Mood", png.toString("base64"), "image/png")
    .references[0]!;
  const modelReference = addModelReference(
    pack.id,
    model.id,
    "Side",
    png.toString("base64"),
    "image/png",
  ).models[0]!.references[0]!;
  assert.throws(() => removeReference(pack.id, modelReference.id), /Reference not found/);
  assert.equal(removeReference(pack.id, packReference.id).references.length, 0);
  assert.equal(
    removeReference(pack.id, modelReference.id, model.id).models[0]!.references.length,
    0,
  );
  assert.ok(fs.existsSync(path.join(dataDirectory, "packs", pack.id, packReference.path)));
});

test("a replayed chat message isn't saved again; an edited or repeated one is", () => {
  const pack = createPack("Replay");
  const manifest = path.join(dataDirectory, "packs", pack.id, "pack.json");
  const entry = {
    id: "event-1",
    role: "user" as const,
    text: "Make a lantern",
    createdAt: "2026-12-01T10:00:00.000Z",
    turnId: "turn-1",
  };
  appendThreadChat(pack.id, pack.id, entry);
  const saved = fs.statSync(manifest);
  const updatedAt = getPack(pack.id).threads![0]!.updatedAt;
  // Opening the conversation replays the same event: no write, no newer updatedAt.
  appendThreadChat(pack.id, pack.id, { ...entry });
  assert.equal(fs.statSync(manifest).ino, saved.ino);
  assert.equal(getPack(pack.id).threads![0]!.updatedAt, updatedAt);
  // The same words sent again are a new event with an ID of their own.
  appendThreadChat(pack.id, pack.id, { ...entry, id: "event-2" });
  // An entry saved under its ID before and now different is replaced.
  appendThreadChat(pack.id, pack.id, { ...entry, text: "Make two lanterns" });
  assert.deepEqual(
    getPack(pack.id).threads![0]!.chat.map((item) => [item.id, item.text]),
    [
      ["event-1", "Make two lanterns"],
      ["event-2", "Make a lantern"],
    ],
  );
});

test("a dropped GLB that fails its checks leaves no empty model", () => {
  const pack = createPack("Drops");
  const json = Buffer.from(
    JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "mesh.bin", byteLength: 4 }] }),
  );
  const header = Buffer.alloc(20);
  header.write("glTF", 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + json.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.write("JSON", 16);
  const external = Buffer.concat([header, json]);
  for (const [bytes, error] of [
    [fixture.subarray(0, fixture.length - 10), /valid binary GLB/],
    [external, /files outside itself/],
  ] as const)
    assert.throws(() => importModel(pack.id, null, "Drop", bytes.toString("base64")), error);
  assert.deepEqual(getPack(pack.id).models, []);
  assert.ok(!fs.existsSync(path.join(dataDirectory, "packs", pack.id, "models")));
  // A good one still imports.
  importModel(pack.id, null, "Lantern", fixture.toString("base64"));
  assert.equal(getPack(pack.id).models[0]!.revisions.length, 1);
});

test("an imported revision has no source script, even after a scripted one", () => {
  const pack = createPack("Imports");
  const model = addModel(pack.id, "Crate");
  addRevision(pack.id, model.id, fixture, "blender", "Create", { script: "box()\n" });
  assert.equal(readRevisionScripts(pack.id, model.id).length, 1);
  // A Tripo or dropped GLB records neither a script nor a parent.
  addRevision(pack.id, model.id, fixture, "tripo", "Generated");
  assert.deepEqual(readRevisionScripts(pack.id, model.id), []);
});

test("big files are written before the pack's lock is taken, and removed if the save fails", () => {
  const pack = createPack("Files");
  const model = addModel(pack.id, "Crate");
  const packDirectory = path.join(dataDirectory, "packs", pack.id);
  const lock = path.join(dataDirectory, "packs", ".locks", `${pack.id}.lock`);
  const hdr = path.join(dataDirectory, "meadow.hdr");
  fs.writeFileSync(hdr, tinyHdr());
  const image = Buffer.from("image").toString("base64");
  const write = fs.writeFileSync;
  const writtenLocked: string[] = [];
  fs.writeFileSync = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (
      typeof file === "string" &&
      file.startsWith(packDirectory + path.sep) &&
      !path.basename(file).startsWith("pack.json") &&
      fs.existsSync(lock)
    )
      writtenLocked.push(path.relative(packDirectory, file));
    return (write as (...args: unknown[]) => void).call(fs, file, ...rest);
  }) as typeof fs.writeFileSync;
  try {
    addModelReference(pack.id, model.id, "Front", image, "image/png");
    addPdfDocument(pack.id, "guide.pdf", new Uint8Array([1, 2, 3]), [
      { text: "one", image: new Uint8Array([4]) },
    ]);
    importHdri(pack.id, hdr);
  } finally {
    fs.writeFileSync = write;
  }
  assert.deepEqual(writtenLocked, []);
  const saved = getPack(pack.id);
  assert.equal(saved.models[0]!.references.length, 1);
  assert.equal(saved.documents?.length, 1);
  assert.equal(saved.hdris?.length, 1);
  // A reference for a model that isn't there leaves no file behind.
  const missing = crypto.randomUUID();
  assert.throws(
    () => addModelReference(pack.id, missing, "Front", image, "image/png"),
    /Model not found/,
  );
  assert.ok(!fs.existsSync(path.join(packDirectory, "models", missing, "references")));
});

test("a copy from another pack that fails leaves none of the files it copied", () => {
  const source = createPack("Source");
  const model = addModel(source.id, "Crate");
  addModelReference(
    source.id,
    model.id,
    "Front",
    Buffer.from("image").toString("base64"),
    "image/png",
  );
  const revision = addRevision(source.id, model.id, fixture, "blender", "Create", {
    script: "box()\n",
  }).models[0]!.revisions[0]!;
  // The reference copies, then the GLB can't be read.
  fs.rmSync(path.join(dataDirectory, "packs", source.id, revision.path));
  const pack = createPack("Target");
  assert.throws(() => copyFromPack(pack.id, source.id, { modelIds: [model.id] }));
  assert.deepEqual(getPack(pack.id).models, []);
  assert.deepEqual(fs.readdirSync(path.join(dataDirectory, "packs", pack.id, "models")), []);
});
