import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import editModel from "../agent/tools/edit_model.ts";
import editModels from "../agent/tools/edit_models.ts";
import listModels from "../agent/tools/list_models.ts";
import planModels from "../agent/tools/plan_models.ts";
import prepareRelease from "../agent/tools/prepare_release.ts";
import { addModel, createPack, getPack } from "../src/main/store.ts";

test("plan_models and edit_models change a pack's models in bulk", async (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-bulk-models-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pack = createPack("Bulk");
  const run = async <T>(tool: { execute(input: never, ctx: never): unknown }, input: unknown) =>
    (await tool.execute(input as never, {} as never)) as T;

  const { planned } = await run<{ planned: Array<{ id: string; name: string; folder?: string }> }>(
    planModels,
    {
      packId: pack.id,
      models: [
        { name: "Oak", brief: "Broad", folder: "Nature", tags: null, triangleBudget: null },
        { name: "Crate", brief: null, folder: null, tags: ["wood"], triangleBudget: 600 },
      ],
    },
  );
  assert.deepEqual(
    planned.map(({ name, folder }) => [name, folder]),
    [
      ["Oak", "Nature"],
      ["Crate", undefined],
    ],
  );

  const result = await run<{ edited: number; folders: Record<string, number> }>(editModels, {
    packId: pack.id,
    edits: [
      {
        modelIds: planned.map((model) => model.id),
        folder: "Props",
        addTags: ["meadow"],
        removeTags: null,
        role: null,
        triangleBudget: null,
        collision: "box",
        provenance: { author: "Robin", license: null, sourceUrl: null },
      },
      { modelIds: [planned[1]!.id], folder: null, collision: "auto" },
    ],
  });
  assert.deepEqual(result, { edited: 2, folders: { Props: 2 } });
  const [oak, crate] = getPack(pack.id).models;
  assert.deepEqual(oak!.tags, ["meadow"]);
  assert.deepEqual(crate!.tags, ["wood", "meadow"]);
  assert.equal(crate!.triangleBudget, 600, "null keeps the budget");
  assert.equal(oak!.collision, "box");
  assert.equal(crate!.collision, undefined, "auto goes back to CatKit's shapes");
  assert.deepEqual(oak!.provenance, { author: "Robin" });

  await run(planModels, {
    packId: pack.id,
    models: [
      ...Array.from({ length: 100 }, (_, index) => ({
        name: `Bush ${index}`,
        folder: "Props/Bushes",
      })),
      { name: "Rock" },
    ],
  });
  type Listed = { count: number; models: Array<{ name: string; folder?: string }> };
  const list = (input: object) => run<Listed>(listModels, { packId: pack.id, ...input });
  assert.equal((await list({})).count, 103, "not cut at pack_context's 80");
  assert.equal((await list({ folder: "Props" })).count, 102);
  assert.equal((await list({ folder: "/Props/Bushes/" })).count, 100);
  assert.deepEqual((await list({ folder: "" })).models, [
    { id: getPack(pack.id).models.at(-1)!.id, name: "Rock", status: "planned" },
  ]);
  assert.equal((await list({ status: "ready" })).count, 0);
  assert.equal((await list({ query: "bush 9" })).count, 11);
});

test("prepare_release names each shared problem once in a big pack", async (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-bulk-release-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pack = createPack("Big release");
  await planModels.execute(
    {
      packId: pack.id,
      models: Array.from({ length: 20 }, (_, index) => ({ name: `Bush ${index}` })),
    } as never,
    {} as never,
  );
  const result = (await prepareRelease.execute({ packId: pack.id }, {} as never)) as {
    pieces: unknown;
    blockers: Array<{ problem: string; pieces?: unknown[]; morePieces?: number }>;
  };
  assert.deepEqual(result.pieces, {
    total: 20,
    byStatus: { planned: 20 },
  });
  const notReady = result.blockers.find((item) => item.problem.startsWith("Not marked Ready"));
  assert.equal(notReady?.pieces?.length, 12);
  assert.equal(notReady?.morePieces, 8);
  assert.ok(result.blockers.length < 10, `${result.blockers.length} blockers`);
});

test("edit_model saves acceptance criteria only with an edit that succeeds", async (t) => {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-edit-model-"));
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pack = createPack("Criteria");
  const model = addModel(pack.id, "Crate", "A wooden crate.");
  const edit = (input: object) =>
    editModel.execute!({ packId: pack.id, modelId: model.id, ...input } as never, {} as never);
  await assert.rejects(
    async () => edit({ acceptance: { maxMaterials: 2 }, selectedRevisionId: crypto.randomUUID() }),
    /Revision not found/,
  );
  assert.equal(getPack(pack.id).models[0]!.acceptance, undefined);
  const saved = (await edit({ acceptance: { maxMaterials: 2 }, name: "Crate box" })) as {
    name: string;
    acceptance?: unknown;
  };
  assert.equal(saved.name, "Crate box");
  assert.deepEqual(getPack(pack.id).models[0]!.acceptance, { maxMaterials: 2 });
  assert.deepEqual(saved.acceptance, { maxMaterials: 2 });
});
