import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { testEngine } from "../../tests/fake-worker.ts";
import {
  addModels,
  addRevision,
  createPack,
  getPack,
  packFile,
  savePackModule,
  setScene,
} from "../main/store.ts";
import { checkPiece, type PackCheckReport } from "../shared/pack-check.ts";
import { describeOperation } from "./operation.ts";
import { operations } from "./operations.ts";
import { sceneShown, studioOnly } from "./operations/agent-tools.ts";

test("every tool of the studio's agent is an operation or says why not", () => {
  const files = fs
    .readdirSync(new URL("../../agent/tools/", import.meta.url))
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => name.slice(0, -3));
  const names = new Set(operations.map(({ name }) => name));
  for (const name of files) assert.ok(names.has(name) || name in studioOnly, name);
  for (const name of Object.keys(studioOnly)) assert.ok(files.includes(name), name);
});

test("each operation has its own name and command, whose words are its fields", () => {
  const described = operations.map(describeOperation);
  for (const key of ["name", "path"] as const) {
    const values = described.map((item) => (key === "name" ? item.name : item.cli.path));
    assert.equal(new Set(values).size, values.length, key);
  }
  for (const { name, cli, inputSchema, summary, description } of described) {
    for (const field of cli.positional)
      assert.ok(field in inputSchema.properties!, `${name} ${field}`);
    assert.ok(summary.length <= 90, `${name}'s summary`);
    assert.ok(description, name);
  }
});

test("reads stay short and quick on a pack with hundreds of everything", async (t) => {
  const { ok } = testEngine(t);
  const pack = createPack("Huge");
  const brief = "A chunky toy block with rounded edges and a clear silhouette. ".repeat(8);
  const models = addModels(
    pack.id,
    Array.from({ length: 400 }, (_, index) => ({
      name: `Prop ${index}`,
      brief,
      folder: `Folder ${index % 20}/Sub ${index % 7}`,
    })),
  );
  const saveModules = (value: number) => {
    for (let index = 0; index < 120; index++)
      savePackModule(pack.id, `kit_${index}`, `"""Parts for kit ${index}."""\nX = ${value}\n`);
    return (getPack(pack.id).modules ?? []).map((saved) => saved.path);
  };
  const versions = saveModules(1);
  const glb = fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));
  for (const [index, { id }] of models.slice(0, 300).entries())
    addRevision(pack.id, id, glb, "blender", "First", {
      script: `import kit_${index % 120}\nbox()\n`,
      modules: { [`kit_${index % 120}`]: versions[index % 120]! },
    });
  // Every one of those models is now out of date.
  saveModules(2);
  const scene = getPack(pack.id).scenes[0]!;
  setScene(pack.id, {
    ...scene,
    objects: Array.from({ length: 2000 }, (_, index) => ({
      id: crypto.randomUUID(),
      modelId: models[index % models.length]!.id,
      position: [index % 50, 0, Math.floor(index / 50)],
      rotation: [0, 0.5, 0],
      scale: 1,
    })),
  });
  // As many agents as ever work at once, each with jobs and a claim.
  for (let index = 0; index < 60; index++) {
    const owner = `agent-${index % 12}`;
    const model = models[300 + index]!.name;
    const build = { packId: "Huge", modelId: model, note: "First", code: "box()" };
    if (index < 24) await ok("blender_create_model", build, owner);
    await ok("claim", { packId: "Huge", models: [model], note: "Mine for now" }, owner);
  }
  const sizes: Record<string, string> = {};
  const measure = async (name: string, input: object, limit: number) => {
    // Processor time, so other work on the computer doesn't count.
    const start = process.cpuUsage();
    const size = JSON.stringify(await ok(name, input)).length;
    const { user, system } = process.cpuUsage(start);
    const took = (user + system) / 1000;
    sizes[`${name} ${JSON.stringify(input)}`] = `${size} characters, ${Math.round(took)} ms`;
    assert.ok(size < limit, `${name} returned ${size} characters`);
    assert.ok(took < 2_000, `${name} took ${took} ms`);
  };
  await measure("pack_context", { packId: "Huge" }, 32_000);
  await measure("pack_context", { packId: "Huge", modelId: "Prop 7" }, 8_000);
  await measure("pack_context", { packId: "Huge", sceneId: scene.name }, 16_000);
  await measure("list_models", { packId: "Huge" }, 24_000);
  await measure("list_models", { packId: "Huge", query: "Prop 39" }, 8_000);
  await measure("workspace_status", { packId: "Huge" }, 8_000);
  await measure("list_claims", { packId: "Huge" }, 12_000);
  await measure("list_jobs", { packId: "Huge" }, 10_000);
  await measure("list_packs", {}, 2_000);
  // Every model failed in Godot: each failure is counted, and the report has them all.
  const checks = path.join(path.dirname(packFile(pack.id, "pack.json")), "checks");
  fs.mkdirSync(checks, { recursive: true });
  const report: PackCheckReport = {
    schemaVersion: 1,
    packId: pack.id,
    packName: pack.name,
    checkedAt: "2026-01-01T00:00:00.000Z",
    godotVersion: "4.7",
    skipped: [],
    pieces: models.slice(0, 300).map(({ id, name }) =>
      checkPiece(
        {
          modelId: id,
          name,
          revisionId: id,
          file: `${id}.glb`,
          triangleBudget: { triangles: 25_000, source: "default" },
        },
        { id, importErrors: [], triangles: 12, materials: 1, min: [0, -1, 0], max: [1, 0, 1] },
      ),
    ),
  };
  fs.writeFileSync(path.join(checks, "godot-1.json"), JSON.stringify(report));
  await measure("prepare_release", { packId: "Huge" }, 14_000);
  const { godot, collision } = await ok("prepare_release", { packId: "Huge" });
  // The builds above also gave some of the planned models their first GLB.
  const withGlb = getPack(pack.id).models.filter((model) => model.revisions.length);
  assert.equal(collision.shapes[0].models.length, 12);
  assert.equal(collision.shapes[0].moreModels, withGlb.length - 12);
  const full = JSON.parse(fs.readFileSync(collision.report, "utf8"));
  assert.deepEqual(
    full.shapes[0].models,
    withGlb.map(({ name }) => name),
  );
  assert.equal(full.shapes[0].shape, collision.shapes[0].shape);
  assert.deepEqual(
    [
      godot.checked,
      godot.failed,
      godot.failing.length,
      godot.alsoFailing.length,
      godot.moreFailing,
    ],
    [300, 300, 12, 100, 188],
  );
  assert.match(godot.failing[0].why[0], /It declares no pivot/);
  assert.match(godot.fix, /acceptance: /);
  assert.equal(JSON.parse(fs.readFileSync(godot.report, "utf8")).pieces.length, 300);
  await measure(
    "blender_create_model",
    { packId: "Huge", modelId: "Prop 399", note: "x", code: "box()" },
    4_000,
  );
  t.diagnostic(JSON.stringify(sizes, null, 2));
});

test("nobody invents an ID: new items come without one and keep the one they get", async (t) => {
  const { ok } = testEngine(t);
  const { packId } = await ok("create_pack", { name: "Market" });
  const pack = () => getPack(packId);
  const colors = [
    { name: "Wood", color: "#9a6a3c" },
    { name: "Iron", color: "#4a4d52" },
  ];
  await ok("project_palette", { packId, palette: { name: "Stall", colors } });
  const [first] = pack().palettes!;
  assert.match(first!.id, /^[0-9a-f-]{36}$/);
  // The same name is the same palette, changed.
  const darker = [{ name: "Wood", color: "#5d3d22" }, colors[1]!];
  await ok("project_palette", { packId, palette: { name: "stall ", colors: darker } });
  assert.deepEqual(
    pack().palettes!.map(({ id, colors }) => [id, colors[0]!.color]),
    [[first!.id, "#5d3d22"]],
  );
  const { examples } = operations.find(({ name }) => name === "arrange_playground")!;
  const { lights, particles } = examples!;
  await ok("arrange_playground", { packId, lights, particles });
  const [scene] = pack().scenes;
  for (const [item] of [scene!.lights!, scene!.particles!])
    assert.match(item!.id, /^[0-9a-f-]{36}$/);
  const { id } = scene!.lights![0]!;
  await ok("arrange_playground", { packId, lights: [{ ...scene!.lights![0]!, intensity: 3 }] });
  assert.deepEqual(
    pack().scenes[0]!.lights!.map((light) => [light.id, light.intensity]),
    [[id, 3]],
  );
});

test("scene show keeps the fit findings when there are any", () => {
  const data = {
    sceneId: "s",
    scene: { id: "s", name: "Line" },
    models: [],
    camera: { position: [0, 0, 0], target: [0, 0, 0] },
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    modelColors: {},
    hdris: [],
  };
  const issues = ["Tile edges disagree at row 1, column 1 (Bank) and row 1, column 2 (Grass)."];
  const shown = (fit: object) => sceneShown({ ...data, fit }, { include: [] }) as { fit?: object };
  assert.deepEqual(shown({ count: 1, issues }).fit, { count: 1, issues });
  assert.equal(shown({ count: 0, issues: [] }).fit, undefined);
});

test("noTextures is a pack choice, independent of style wording", async (t) => {
  const { ok } = testEngine(t);
  const { packId } = await ok("create_pack", { name: "Wheel", style: "No textures." });
  assert.equal((await ok("pack_context", { packId })).noTextures, undefined);
  await ok("update_pack", { packId, noTextures: true });
  await ok("update_pack", { packId, style: "Bright colours." });
  assert.equal((await ok("pack_context", { packId })).noTextures, true);
  await ok("update_pack", { packId, noTextures: false });
  assert.equal((await ok("pack_context", { packId })).noTextures, undefined);
});
