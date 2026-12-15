import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { z } from "zod";
import { strFromU8, unzipSync, zipSync, strToU8 } from "fflate";
import packContext from "../agent/tools/pack_context.ts";
import packModule from "../agent/tools/pack_module.ts";
import refine from "../agent/tools/blender_refine_model.ts";
import { moduleSummary, onlyAppends } from "../agent/lib/pack-modules.ts";
import {
  addModel,
  addRevision,
  createPack,
  exportBackup,
  getPack,
  readPackModules,
  removePackModule,
  restoreBackup,
  savePackModule,
} from "../src/main/store.ts";

const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
let directory: string;
let previous: string | undefined;

beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-modules-"));
  process.env.CATKIT_DATA_DIR = directory;
});

afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

const run = async <T>(tool: { execute: (...args: any[]) => unknown }, input: object) =>
  (await tool.execute(input, {} as never)) as T;

const chess = `"""Chess pieces in any palette color."""

def build_piece(kind, color):
    return kind
`;

test("module versions are immutable content-named files, and old ones stay", () => {
  const pack = createPack("Chess");
  const first = savePackModule(pack.id, "chess_pieces", chess);
  assert.match(first.path, /^modules\/chess_pieces\/[a-f0-9]{12}\.py$/);
  assert.throws(() => savePackModule(pack.id, "chess_pieces", chess), /unchanged/);
  const second = savePackModule(pack.id, "chess_pieces", `${chess}\nSCALE = 1\n`);
  assert.notEqual(second.path, first.path);
  assert.equal(readPackModules(pack.id).chess_pieces!.path, second.path);
  for (const name of ["Chess", "chess-pieces", "1kit", "chess.pieces"])
    assert.throws(() => savePackModule(pack.id, name, chess), /not a usable module name/);
  removePackModule(pack.id, "chess_pieces");
  assert.deepEqual(getPack(pack.id).modules, []);
  // Revisions built with either version can still read it.
  for (const saved of [first, second])
    assert.ok(fs.existsSync(path.join(directory, "packs", pack.id, saved.path)));
});

test("module summaries come from the docstring or a leading comment", () => {
  assert.equal(moduleSummary(chess), "Chess pieces in any palette color.");
  assert.equal(
    moduleSummary('# kit\n"""\n  Market stall parts.\n  More.\n"""\n'),
    "Market stall parts.",
  );
  assert.equal(moduleSummary("# Modular wall kit\nWALL = 2\n"), "Modular wall kit");
  assert.equal(moduleSummary("WALL = 2\n"), "");
});

test("pack_module writes, edits and removes modules and names the models importing them", async () => {
  const pack = createPack("Chess");
  const knight = addModel(pack.id, "Knight");
  const created = await run<{ version: string; created: boolean; importedBy: unknown[] }>(
    packModule,
    { packId: pack.id, name: "chess_pieces", code: chess },
  );
  assert.equal(created.created, true);
  assert.deepEqual(created.importedBy, []);
  addRevision(pack.id, knight.id, glb, "blender", "Create", {
    script: "from chess_pieces import build_piece\nbuild_piece('knight', 'Ivory')\n",
    scriptBase: "empty",
    modules: { chess_pieces: readPackModules(pack.id).chess_pieces!.path },
  });
  const edited = await run<{ version: string; importedBy: unknown[]; next?: string }>(packModule, {
    packId: pack.id,
    name: "chess_pieces",
    edits: [{ oldText: "    return kind", newText: "    return kind.upper()" }],
  });
  assert.notEqual(edited.version, created.version);
  assert.deepEqual(edited.importedBy, [{ modelId: knight.id, name: "Knight", outdated: true }]);
  assert.match(edited.next!, /edits: \[\]/);
  assert.match(readPackModules(pack.id).chess_pieces!.code, /kind\.upper\(\)/);
  await assert.rejects(
    run(packModule, {
      packId: pack.id,
      name: "chess_pieces",
      edits: [{ oldText: "return piece", newText: "" }],
    }),
    /None of its lines appear in the module chess_pieces; reread it with pack_context module: "chess_pieces"/,
  );
  await assert.rejects(
    run(packModule, { packId: pack.id, name: "walls", edits: [{ oldText: "a", newText: "b" }] }),
    /does not exist yet/,
  );
  await assert.rejects(
    run(packModule, { packId: pack.id, name: "walls", code: "X = 1\n", remove: true }),
    /exactly one of code, edits or remove/,
  );

  const context = await run<{
    modules: Array<{ name: string; summary: string; importedBy: unknown[] }>;
    module?: { code: string };
  }>(packContext, { packId: pack.id });
  assert.deepEqual(
    context.modules.map(({ name, summary, importedBy }) => ({ name, summary, importedBy })),
    [
      {
        name: "chess_pieces",
        summary: "Chess pieces in any palette color.",
        importedBy: [{ modelId: knight.id, name: "Knight", outdated: true }],
      },
    ],
  );
  assert.equal(context.module, undefined, "Module sources stay out of the default index");
  const source = await run<{ module: { name: string; version: string; code: string } }>(
    packContext,
    { packId: pack.id, module: "chess_pieces" },
  );
  assert.equal(source.module.version, edited.version);
  assert.match(source.module.code, /kind\.upper\(\)/);
  await assert.rejects(
    async () => run(packContext, { packId: pack.id, module: "walls" }),
    /Pack module walls not found. Modules: chess_pieces/,
  );
  await assert.rejects(
    async () => run(packContext, { packId: pack.id, module: "constructor" }),
    /Pack module constructor not found/,
  );

  const removed = await run<{ removed: boolean; importedBy: unknown[] }>(packModule, {
    packId: pack.id,
    name: "chess_pieces",
    remove: true,
  });
  assert.equal(removed.removed, true);
  assert.equal(removed.importedBy.length, 1);
});

test("a module that only gained code at its end marks its importers appended, not outdated", async () => {
  const pack = createPack("Relics");
  const built = savePackModule(pack.id, "relics", chess);
  const models = Array.from({ length: 25 }, (_, index) => {
    const model = addModel(pack.id, `Relic ${index + 1}`);
    addRevision(pack.id, model.id, glb, "blender", "Create", {
      script: "from relics import build_piece\nbuild_piece('warden', 'Bone')\n",
      scriptBase: "empty",
      modules: { relics: built.path },
    });
    return model;
  });
  type Saved = {
    importedBy: Array<{ name: string; outdated?: true; appended?: true }>;
    importers?: { total: number; outdated: number; appended: number; shown: number };
    allImporters?: string;
    next: string;
  };
  const append = (newText: string) =>
    run<Saved>(packModule, {
      packId: pack.id,
      name: "relics",
      edits: [{ oldText: "    return kind\n", newText: `    return kind\n${newText}` }],
    });
  // Two appends in a row still extend the version the models were built with.
  await append("\ndef paint_moss():\n    pass\n");
  const appended = await append("\ndef paint_rust():\n    pass\n");
  assert.equal(appended.importedBy.length, 20);
  assert.ok(appended.importedBy.every((item) => item.appended && !item.outdated));
  assert.deepEqual(appended.importers, { total: 25, outdated: 0, appended: 25, shown: 20 });
  assert.match(appended.allImporters!, /pack_context with module: "relics" lists all 25/);
  assert.doesNotMatch(appended.next, /Rerun each outdated/);
  assert.match(appended.next, /Check whether each needs rerunning/);

  // One model rebuilt on the current version; then a change inside the old code.
  addRevision(pack.id, models[0]!.id, glb, "blender", "Rerun", {
    script: "from relics import build_piece\nbuild_piece('warden', 'Bone')\n",
    scriptBase: "empty",
    modules: { relics: readPackModules(pack.id).relics!.path },
  });
  const changed = await run<Saved>(packModule, {
    packId: pack.id,
    name: "relics",
    edits: [{ oldText: "    return kind\n", newText: "    return kind.upper()\n" }],
  });
  assert.deepEqual(changed.importers, { total: 25, outdated: 25, appended: 0, shown: 20 });
  assert.match(changed.next, /Rerun each outdated/);

  const detail = await run<{
    modules?: unknown[];
    module: { importedBy: unknown[] };
  }>(packContext, { packId: pack.id, module: "relics" });
  assert.equal(detail.module.importedBy.length, 25);
  assert.equal(detail.modules, undefined, "Module details leave the index out");
  const index = await run<{
    modules: Array<{ importedBy: unknown[]; importers: number; outdated?: number }>;
  }>(packContext, { packId: pack.id });
  assert.equal(index.modules[0]!.importedBy.length, 3, "the index names three outdated");
  assert.equal(index.modules[0]!.importers, 25);
  assert.equal(index.modules[0]!.outdated, 25);
});

test("only new top-level code after the whole old version counts as appended", () => {
  const before = "SIZE = 1\n\ndef build(kind):\n    return kind\n";
  // New top-level statements, after blank lines and comments.
  assert.equal(
    onlyAppends(before, `${before}\n# rust\ndef rust(kind):\n    return build(kind)\n`),
    true,
  );
  assert.equal(onlyAppends(before, `${before}\nCOLORS = ["Bone"]\n`), true);
  assert.equal(onlyAppends(before, `${before}\n`), true);
  // An indented line extends the last function.
  assert.equal(onlyAppends(before, `${before}    print(kind)\n`), false);
  assert.equal(onlyAppends(before, `${before}\n    # still build\n    kind = 2\n`), false);
  // Without a final newline the last line itself can grow: SIZE = 1 -> SIZE = 10.
  assert.equal(onlyAppends("SIZE = 1", "SIZE = 10"), false);
  assert.equal(onlyAppends("SIZE = 1", "SIZE = 1\nOTHER = 2\n"), false);
  // Redefining or reassigning a name the old version defines replaces it.
  assert.equal(onlyAppends(before, `${before}\ndef build(kind):\n    return kind * 2\n`), false);
  assert.equal(onlyAppends(before, `${before}SIZE = 2\n`), false);
  assert.equal(onlyAppends(before, `${before}class build:\n    pass\n`), false);
  // Augmented assignments and imports that shadow an existing name replace it too.
  assert.equal(onlyAppends(before, `${before}SIZE += 1\n`), false);
  const helpers = "from shared import trim, fit as fitted\nimport numpy as np\n";
  assert.equal(onlyAppends(helpers, `${helpers}def trim(x):\n    return x\n`), false);
  assert.equal(onlyAppends(helpers, `${helpers}fitted = None\n`), false);
  assert.equal(onlyAppends(helpers, `${helpers}from other import np\n`), false);
  assert.equal(onlyAppends(helpers, `${helpers}import json\n`), true);
  // A clause continuing the old version's last statement.
  const guarded = "if True:\n    SIZE = 1\n";
  assert.equal(onlyAppends(guarded, `${guarded}else:\n    SIZE = 2\n`), false);
  // Changed old text is never appended.
  assert.equal(onlyAppends(before, before.replace("kind\n", "kind.upper()\n")), false);
});

test("an edit inside the last function marks its importers outdated, with a cautious hint", async () => {
  const pack = createPack("Relics");
  const built = savePackModule(pack.id, "relics", chess);
  const model = addModel(pack.id, "Warden");
  addRevision(pack.id, model.id, glb, "blender", "Create", {
    script: "from relics import build_piece\nbuild_piece('warden', 'Bone')\n",
    scriptBase: "empty",
    modules: { relics: built.path },
  });
  const indented = await run<{ importedBy: unknown[]; next: string }>(packModule, {
    packId: pack.id,
    name: "relics",
    code: `${chess}    print(kind)\n`,
  });
  assert.deepEqual(indented.importedBy, [{ modelId: model.id, name: "Warden", outdated: true }]);
  assert.match(indented.next, /Rerun each outdated/);
});

test("a revision records only module versions that exist in the pack", () => {
  const pack = createPack("Chess");
  const model = addModel(pack.id, "Rook");
  assert.throws(
    () =>
      addRevision(pack.id, model.id, glb, "blender", "Create", {
        script: "import chess_pieces\n",
        modules: { chess_pieces: "modules/chess_pieces/000000000000.py" },
      }),
    /Pack module version not found: chess_pieces/,
  );
  assert.throws(
    () =>
      addRevision(pack.id, model.id, glb, "blender", "Create", {
        script: "import chess_pieces\n",
        modules: { chess_pieces: "pack.json" },
      }),
    /Pack module version not found/,
  );
});

test("an empty edit list reruns only when an imported module changed", async () => {
  const pack = createPack("Chess");
  const model = addModel(pack.id, "Rook");
  const job = {
    packId: pack.id,
    modelId: model.id,
    note: "Rerun",
    userPrompt: "Rebuild the rook",
    referenceIds: [],
    preview: false,
    edits: [],
  };
  addRevision(pack.id, model.id, glb, "blender", "Create", {
    script: "box()\n",
    scriptBase: "empty",
  });
  await assert.rejects(run(refine, job), /it imports no pack modules, so nothing would change/);
  savePackModule(pack.id, "chess_pieces", chess);
  addRevision(pack.id, model.id, glb, "blender", "Use module", {
    script: "import chess_pieces\n",
    scriptBase: "empty",
    modules: { chess_pieces: readPackModules(pack.id).chess_pieces!.path },
  });
  await assert.rejects(
    run(refine, job),
    /the pack modules it imported \(chess_pieces\) have not changed since/,
  );
  assert.ok((refine.inputSchema as z.ZodType).safeParse({ ...job, code: null }).success);
  await assert.rejects(run(refine, { ...job, edits: null }), /Send exactly one of edits or code/);
});

test("backups carry module versions and refuse revisions whose module files are missing", async () => {
  const pack = createPack("Chess");
  const model = addModel(pack.id, "Rook");
  const saved = savePackModule(pack.id, "chess_pieces", chess);
  addRevision(pack.id, model.id, glb, "blender", "Create", {
    script: "import chess_pieces\n",
    scriptBase: "empty",
    modules: { chess_pieces: saved.path },
  });
  const backup = path.join(directory, "backup.zip");
  await exportBackup(pack.id, backup);
  const restored = await restoreBackup(backup);
  assert.deepEqual(
    restored.modules?.map(({ name, path }) => ({ name, path })),
    [{ name: "chess_pieces", path: saved.path }],
  );
  assert.equal(restored.models[0]!.revisions[0]!.modules?.chess_pieces, saved.path);
  assert.equal(readPackModules(restored.id).chess_pieces!.code, chess);

  // An archive whose revision names a module version it lacks is not a valid project.
  const files = unzipSync(fs.readFileSync(backup));
  const manifest = JSON.parse(strFromU8(files["catkit-backup.json"]!));
  manifest.files = manifest.files.filter((file: { path: string }) => file.path !== saved.path);
  delete files[saved.path];
  files["catkit-backup.json"] = strToU8(JSON.stringify(manifest));
  const broken = path.join(directory, "broken.zip");
  fs.writeFileSync(broken, zipSync(files));
  await assert.rejects(restoreBackup(broken), /Files it refers to are missing/);
});

test("a revision keeps the palette and references its script ran with", () => {
  const pack = createPack("Chess");
  const model = addModel(pack.id, "Rook");
  const paletteId = "6b0f3a52-5f1e-4b8e-9a43-3d7c2b9f1a10";
  const referenceId = "0c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
  const saved = addRevision(pack.id, model.id, glb, "blender", "Create", {
    script: "box()\n",
    scriptBase: "empty",
    paletteId,
    referenceIds: [referenceId],
  });
  const revision = saved.models.find((item) => item.id === model.id)!.revisions.at(-1)!;
  assert.equal(revision.paletteId, paletteId);
  assert.deepEqual(revision.referenceIds, [referenceId]);
  const bare = addRevision(pack.id, model.id, glb, "blender", "Import", { referenceIds: [] });
  const plain = bare.models.find((item) => item.id === model.id)!.revisions.at(-1)!;
  assert.equal("paletteId" in plain || "referenceIds" in plain, false);
});
