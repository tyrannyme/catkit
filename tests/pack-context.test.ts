import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";
import packContext, { orderModels, packContextInputSchema } from "../agent/tools/pack_context.ts";
import {
  addModel,
  addRevision,
  createPack,
  getPack,
  readRevisionScripts,
  setScene,
} from "../src/main/store.ts";
import type { PackModel } from "../src/shared/pack.ts";

test("strict tool inputs accept null for unused fields in a focused model thread", async (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-context-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const pack = createPack("Forest");
  const model = addModel(pack.id, "Round tree", "Keep the canopy broad");
  const args = packContextInputSchema.parse({
    packId: pack.id,
    modelId: model.id,
    sceneId: null,
    query: null,
    includeFullStyle: false,
  });
  const result = await packContext.execute(args, {} as never);
  if (Symbol.asyncIterator in result) throw new Error("Unexpected streamed context");
  if (!("model" in result)) throw new Error("Expected model details");
  assert.equal(result.model?.id, model.id);
  assert.equal(result.model?.brief, "Keep the canopy broad");
  assert.equal(result.scene, undefined);
  assert.ok(!("models" in result), "Model details leave the index out");

  const jsonSchema = z.toJSONSchema(packContextInputSchema);
  assert.match(JSON.stringify(jsonSchema.properties?.sceneId), /"null"/);
  assert.match(JSON.stringify(jsonSchema.properties?.modelId), /"null"/);
  assert.throws(
    () =>
      packContext.execute(
        { ...args, sceneId: "00000000-0000-0000-0000-000000000000" },
        {} as never,
      ),
    /Set sceneId to null when unused/,
  );
});

test("model details include the scripts that built the selected revision", (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-context-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  const pack = createPack("Market");
  const model = addModel(pack.id, "Crate");
  const first = addRevision(pack.id, model.id, glb, "blender", "Create", {
    script: "box('Crate side')\n",
  }).models[0]!.selectedRevisionId!;
  addRevision(pack.id, model.id, glb, "blender", "Abandoned branch", { script: "raise\n" });
  // A refinement of the first revision, not of the abandoned branch.
  addRevision(pack.id, model.id, glb, "blender", "Round apples", {
    script: "apples()\n",
    parentRevisionId: first,
  });
  assert.deepEqual(
    readRevisionScripts(pack.id, model.id).map(({ note, script }) => [note, script]),
    [
      ["Create", "box('Crate side')\n"],
      ["Round apples", "apples()\n"],
    ],
  );
  assert.deepEqual(
    readRevisionScripts(pack.id, model.id, 12).map(({ script }) => script),
    ["…')\n", "apples()\n"],
  );
});

test("scripts stop at the latest complete script, however long", (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-context-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  const pack = createPack("Market");
  const model = addModel(pack.id, "Crate");
  const add = (note: string, artifacts: Parameters<typeof addRevision>[5]) =>
    addRevision(pack.id, model.id, glb, "blender", note, artifacts).models[0]!.selectedRevisionId!;
  const first = add("Create", { script: "box()\n", scriptBase: "empty" });
  const rebuilt = add("Rebuild", {
    script: "crate()\n",
    scriptBase: "empty",
    parentRevisionId: first,
  });
  add("Stage", { script: "apples()\n", scriptBase: "parent", parentRevisionId: rebuilt });
  assert.deepEqual(
    readRevisionScripts(pack.id, model.id).map(({ note, base, script }) => [note, base, script]),
    [
      ["Rebuild", "empty", "crate()\n"],
      ["Stage", "parent", "apples()\n"],
    ],
  );
  // The selected script stays whole, even past the limit, so edits can quote it.
  add("Long", { script: "x = 1\n".repeat(10), scriptBase: "empty" });
  assert.deepEqual(readRevisionScripts(pack.id, model.id, 12), [
    {
      revisionId: getPack(pack.id).models[0]!.revisions.at(-1)!.id,
      note: "Long",
      base: "empty",
      script: "x = 1\n".repeat(10),
    },
  ]);
});

const asModel = (
  name: string,
  status: PackModel["status"],
  revisions: Array<{ threadId?: string; createdAt: string }> = [],
) => ({ name, status, revisions }) as unknown as PackModel;

test("a long index lists this conversation's unfinished models first, then others', then the newest", () => {
  const mine = "11111111-1111-4111-8111-111111111111";
  const theirs = "22222222-2222-4222-8222-222222222222";
  const models = [
    asModel("Old ready", "ready", [{ createdAt: "2026-01-01" }]),
    asModel("Their wip", "in-progress", [{ threadId: theirs, createdAt: "2026-03-01" }]),
    asModel("New ready", "ready", [{ createdAt: "2026-04-01" }]),
    asModel("Planned", "planned"),
    asModel("My wip", "in-progress", [{ threadId: mine, createdAt: "2026-02-01" }]),
    asModel("My newer wip", "in-progress", [
      { threadId: theirs, createdAt: "2026-01-15" },
      { threadId: mine, createdAt: "2026-02-15" },
    ]),
  ];
  assert.deepEqual(
    orderModels(models, mine).map((model) => model.name),
    ["My newer wip", "My wip", "Planned", "Their wip", "New ready", "Old ready"],
  );
  // Outside a conversation, such as over MCP, every unfinished model is another's.
  assert.deepEqual(
    orderModels(models, null)
      .slice(0, 3)
      .map((model) => model.name),
    ["Planned", "Their wip", "My newer wip"],
  );
});

test("a cut index says how much it left out and keeps the newest work", async (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-context-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  const pack = createPack("Big");
  for (let index = 0; index < 85; index++) addModel(pack.id, `Prop ${index}`);
  const newest = addModel(pack.id, "Newest prop");
  addRevision(pack.id, newest.id, glb, "blender", "Create", { script: "box()\n" });

  const read = async (query: string | null) => {
    const result = await packContext.execute(
      {
        packId: pack.id,
        modelId: null,
        sceneId: null,
        query,
        includeFullStyle: null,
        module: null,
      },
      {} as never,
    );
    if (Symbol.asyncIterator in result) throw new Error("Unexpected streamed context");
    if (!("models" in result)) throw new Error("Expected the index");
    return result;
  };
  const all = await read(null);
  assert.equal(all.modelCount, 86);
  assert.equal(all.models.length, 80);
  // Freshly planned models, with no revision yet, are the newest unfinished work.
  assert.equal(all.models[0]!.name, "Prop 84");
  assert.ok(!all.models.some((model) => model.name === "Prop 0"));
  assert.equal(all.modelsOmitted, 6);
  assert.match(all.omittedNote!, /pass query to filter by name/);
  const filtered = await read("Prop 8");
  assert.equal(filtered.modelsOmitted, undefined);
  assert.equal(filtered.omittedNote, undefined);
  assert.ok(filtered.models.length > 0 && filtered.models.length < 80);
  // Nothing cut, nothing said.
  assert.equal((await read("Newest")).modelsOmitted, undefined);
});

test("details come without the index, and a big scene's objects come as counts", async (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-context-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pack = createPack("Meadow");
  const tree = addModel(pack.id, "Tree");
  const rock = addModel(pack.id, "Rock");
  const base = getPack(pack.id).scenes[0]!;
  const object = (index: number, modelId: string) => ({
    id: crypto.randomUUID(),
    modelId,
    position: [index, 0, 0] as [number, number, number],
    rotation: [0, 0, 0] as [number, number, number],
    scale: 1,
    ...(index % 2 ? { groupId: "woods" } : {}),
  });
  const objects = [
    ...Array.from({ length: 90 }, (_, index) => object(index, tree.id)),
    ...Array.from({ length: 10 }, (_, index) => object(index, rock.id)),
  ];
  setScene(pack.id, { ...base, objects, groups: [{ id: "woods", name: "Woods" }] });
  const read = async (extra: object) => {
    const result = await packContext.execute(
      { packId: pack.id, modelId: null, sceneId: null, query: null, module: null, ...extra },
      {} as never,
    );
    if (Symbol.asyncIterator in result) throw new Error("Unexpected streamed context");
    return result as Record<string, unknown>;
  };
  const details = await read({ sceneId: base.id });
  assert.equal(details.models, undefined, "Scene details leave the index out");
  assert.equal(details.modules, undefined);
  assert.ok(details.styleNotes !== undefined, "The style summary stays");
  const scene = details.scene as {
    objects?: unknown;
    objectCount: number;
    objectsByModel: Array<{ name: string; count: number }>;
    groups: Array<{ name: string; count: number }>;
  };
  assert.equal(scene.objects, undefined);
  assert.equal(scene.objectCount, 100);
  assert.deepEqual(
    scene.objectsByModel.map(({ name, count }) => [name, count]),
    [
      ["Tree", 90],
      ["Rock", 10],
    ],
  );
  assert.deepEqual(scene.groups, [{ id: "woods", name: "Woods", count: 50 }]);
  // A small scene keeps its objects.
  setScene(pack.id, { ...base, objects: objects.slice(0, 5) });
  const small = (await read({ sceneId: base.id })).scene as { objects: unknown[] };
  assert.equal(small.objects.length, 5);
  assert.ok(Array.isArray((await read({})).models), "The index still lists models");
});
