import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import hook from "../agent/hooks/pack-access.ts";
import { buildBlenderJobScript } from "../agent/lib/blender-job.ts";
import importFromPack from "../agent/tools/import_from_pack.ts";
import packContext from "../agent/tools/pack_context.ts";
import packModule from "../agent/tools/pack_module.ts";
import readCapture from "../agent/tools/read_capture.ts";
import saveAsReference from "../agent/tools/save_as_reference.ts";
import {
  contextPacks,
  eveMessageBody,
  mentionedPacks,
  messageContext,
  packTag,
} from "../src/shared/chat-message.ts";
import {
  addModel,
  addModelReference,
  addRevision,
  copyFromPack,
  createPack,
  getPack,
  readPackModules,
  saveChatImage,
  savePackModule,
  savePalette,
  saveWorkCheckpoint,
} from "../src/main/store.ts";
import {
  citationSummary,
  citationText,
  packCitation,
  readCitations,
  withCitations,
} from "../src/renderer/citations.ts";
import { sourcePacks, type ToolPart } from "../src/renderer/chat-activity.ts";
import { consumed } from "./eve-events.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
const png = fs.readFileSync(new URL("../assets/icon.png", import.meta.url)).toString("base64");
const toolsDir = new URL("../agent/tools/", import.meta.url);
let directory: string;
let previous: string | undefined;

beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-references-"));
  process.env.CATKIT_DATA_DIR = directory;
});

afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

type Tool = { execute: (input: any, ctx: never) => unknown };
const run = async <T>(tool: Tool, input: object) => (await tool.execute(input, {} as never)) as T;

/** A CatKit chat message arriving in the thread, as Eve's hook sees it. */
async function receive(text: string, context: Record<string, unknown>) {
  const part = eveMessageBody("gpt-6.1-sol", text, [], context).message[0]!;
  if (part.type !== "text") throw new Error("Missing text");
  await hook.events?.["delivery.consumed"]?.(consumed(part.text), {
    session: { id: "wrun_test" },
  } as never);
}

const inThread = <T>(work: () => Promise<T>): Promise<T> =>
  contextStorage.run(new ContextContainer(), work);

const chessSource = `"""Chess pieces in any palette color."""

def build_piece(kind, color):
    bpy.ops.mesh.primitive_cylinder_add(radius=0.02, depth=0.05, location=(0, 0, 0.025))
    print("built", kind, color)
    return kind
`;

/** The Chess Set the new pack builds on: a module, a palette and a pawn using both. */
function chessPack() {
  const pack = createPack("Chess Set");
  const module = savePackModule(pack.id, "chess_pieces", chessSource);
  const paletteId = crypto.randomUUID();
  savePalette(pack.id, {
    id: paletteId,
    name: "Ivory and ebony",
    colors: [
      { name: "Ivory", color: "#f1e6cf" },
      { name: "Ebony", color: "#2b2622" },
    ],
  });
  const pawn = addModel(pack.id, "White Pawn", "A turned wooden pawn, 5 cm tall.");
  addModelReference(pack.id, pawn.id, "Pawn sketch", png, "image/png");
  const referenceId = getPack(pack.id).models[0]!.references[0]!.id;
  addRevision(pack.id, pawn.id, glb, "blender", "Blockout", {
    script: "box()\n",
    scriptBase: "empty",
  });
  addRevision(pack.id, pawn.id, glb, "blender", "Use the module", {
    script: "from chess_pieces import build_piece\nbuild_piece('pawn', 'Ivory')\n",
    scriptBase: "empty",
    modules: { chess_pieces: module.path },
    paletteId,
    referenceIds: [referenceId],
    vox: Buffer.from("VOX pawn"),
  });
  saveWorkCheckpoint(pack.id, {
    objective: "Finish the knights",
    completed: ["Pawns"],
    next: ["Build the knight"],
    issues: [],
  });
  return { pack: getPack(pack.id), pawn, paletteId, referenceId, module };
}

test("pack tags are parsed by name and travel in the message context", () => {
  const chessId = crypto.randomUUID();
  const ownId = crypto.randomUUID();
  const packs = [
    { id: ownId, name: "Smooth Chess" },
    { id: chessId, name: "Chess Set" },
  ];
  assert.equal(packTag("Chess Set"), "@{pack: Chess Set}");
  const text = `Start from @{pack: chess pack mixed} and @{pack:Chess Set}, not @{Smooth Chess}, @{pack: Smooth Chess} or @{pack: Missing}.`;
  assert.deepEqual(mentionedPacks(text, packs, ownId), [{ packId: chessId, name: "Chess Set" }]);
  assert.deepEqual(mentionedPacks("Plain text about Chess Set", packs, ownId), []);

  const body = eveMessageBody("gpt-6.1-sol", text, [], {
    catkitPackId: ownId,
    mentionedPacks: [{ packId: chessId, name: "Chess Set", access: "read-only" }],
  });
  const part = body.message[0]!;
  assert.equal(part.type, "text");
  const context = messageContext(part.type === "text" ? part.text : "");
  assert.deepEqual(contextPacks(context), [{ packId: chessId, name: "Chess Set" }]);
  assert.deepEqual(contextPacks({ mentionedPacks: [{ packId: "../x", name: "Bad" }, 3] }), []);
});

test("a pack chip sends its tag and survives the queue", () => {
  const chip = packCitation("c1", crypto.randomUUID(), "Chess Set");
  assert.equal(citationText(chip), "@{pack: Chess Set}");
  assert.equal(citationSummary(chip), "Chess Set");
  assert.equal(withCitations("Use its pawn.", [chip]), "@{pack: Chess Set}\n\nUse its pawn.");
  assert.deepEqual(readCitations(JSON.parse(JSON.stringify([chip]))), [chip]);
  assert.deepEqual(readCitations([{ ...chip, packId: 4 }]), []);
});

test("a pasted image stays out of the references until the agent saves it as one", async () => {
  const pack = createPack("Pasted");
  const model = addModel(pack.id, "Knight");
  const pasted = saveChatImage(pack.id, png, "image/png");
  assert.match(pasted, /^chat-images\/[a-f0-9-]+\.png$/);
  assert.deepEqual(getPack(pack.id).chatImages, [pasted]);
  assert.equal(getPack(pack.id).references.length, 0);
  assert.throws(() => saveChatImage(pack.id, png, "image/gif"), /PNG, JPEG or WebP/);

  const read = await run<{ base64: string; mediaType: string }>(readCapture, {
    packId: pack.id,
    path: pasted,
  });
  assert.equal(read.base64, png);
  assert.equal(read.mediaType, "image/png");

  const saved = await run<{ referenceId: string; path: string }>(saveAsReference, {
    packId: pack.id,
    path: pasted,
    name: "Helmet style",
    note: "Rounded visor, brass trim.",
    modelId: null,
  });
  const reference = getPack(pack.id).references.find((item) => item.id === saved.referenceId);
  assert.equal(reference?.name, "Helmet style");
  assert.equal(reference?.note, "Rounded visor, brass trim.");
  assert.equal(
    fs.readFileSync(path.join(directory, "packs", pack.id, saved.path)).toString("base64"),
    png,
  );
  await run(saveAsReference, { packId: pack.id, path: pasted, name: "Visor", modelId: model.id });
  assert.equal(getPack(pack.id).models[0]!.references[0]!.name, "Visor");
  await assert.rejects(
    run(saveAsReference, { packId: pack.id, path: "../pack.json", name: "Escape" }),
    /not found among this pack's pasted images/,
  );
});

test("tools read only the thread's pack and the packs its messages mentioned", async () => {
  const { pack: chess } = chessPack();
  const own = createPack("Smooth Chess");
  const other = createPack("Willow Market");
  await inThread(async () => {
    await receive("Make a smooth chess set.", { catkitPackId: own.id });
    await assert.rejects(
      run(packContext, { packId: chess.id }),
      /is not part of this chat\. Tools read only this thread's pack, Smooth Chess .*none is mentioned/,
    );
    await receive(`Build on ${packTag(chess.name)}.`, {
      catkitPackId: own.id,
      mentionedPacks: [{ packId: chess.id, name: chess.name, access: "read-only" }],
    });
    const read = await run<{ name: string; readOnly?: string; workCheckpoint?: unknown }>(
      packContext,
      { packId: chess.id },
    );
    assert.equal(read.name, "Chess Set");
    assert.match(read.readOnly!, /import_from_pack; never change it/);
    assert.equal(read.workCheckpoint, undefined, "Another pack's checkpoint is not this thread's");
    const source = await run<{ module: { code: string } }>(packContext, {
      packId: chess.id,
      module: "chess_pieces",
    });
    assert.equal(source.module.code, chessSource);
    // A later message without the tag keeps it readable; unmentioned packs stay closed.
    await receive("Now the rook.", { catkitPackId: own.id });
    await run(packContext, { packId: chess.id });
    await assert.rejects(
      run(packContext, { packId: other.id }),
      /not part of this chat.*Chess Set \(/,
    );
    const ownRead = await run<{ readOnly?: string }>(packContext, { packId: own.id });
    assert.equal(ownRead.readOnly, undefined);
  });
});

const readTools = new Set([
  "read_effects",
  "pack_context",
  "list_models",
  "read_reference_image",
  "read_document",
  "read_capture",
  "model_complexity",
  "blender_inspect_model",
  "inspect_game_camera",
  "blender_query_model",
]);

test("every pack tool refuses unmentioned packs, and every writing tool refuses mentioned ones", async () => {
  const chess = createPack("Chess Set");
  const own = createPack("Smooth Chess");
  const hidden = createPack("Willow Market");
  const tools = new Map<string, Tool>();
  for (const file of fs.readdirSync(toolsDir).sort()) {
    if (!fs.readFileSync(new URL(file, toolsDir), "utf8").includes("packId")) continue;
    tools.set(path.basename(file, ".ts"), (await import(new URL(file, toolsDir).href)).default);
  }
  assert.ok(tools.size >= 25, `found ${tools.size} pack tools`);
  const guard = /read-only in this chat|not part of this chat/;
  await inThread(async () => {
    await receive("Build on the chess pack.", {
      catkitPackId: own.id,
      mentionedPacks: [{ packId: chess.id, name: chess.name }],
    });
    for (const [name, tool] of tools) {
      const input = (packId: string) => ({
        packId,
        fromPackId: chess.id,
        modelId: crypto.randomUUID(),
        modelIds: [crypto.randomUUID()],
        palette: null,
      });
      await assert.rejects(
        async () => tool.execute(input(hidden.id), {} as never),
        /not part of this chat/,
        `${name} reads an unmentioned pack`,
      );
      const outcome = await Promise.resolve()
        .then(() => tool.execute(input(chess.id), {} as never))
        .then(
          () => "",
          (error: Error) => error.message,
        );
      if (readTools.has(name) || name === "project_palette")
        assert.doesNotMatch(outcome, guard, `${name} may read a mentioned pack`);
      else
        assert.match(
          outcome,
          /Chess Set is read-only in this chat.*Only this thread's pack, Smooth Chess .*import_from_pack/,
          `${name} must not change a mentioned pack`,
        );
    }
    // Reading palettes is allowed; saving one is a write.
    await assert.rejects(
      run(tools.get("project_palette")!, {
        packId: chess.id,
        palette: { id: crypto.randomUUID(), name: "New", colors: [] },
      }),
      /read-only in this chat/,
    );
    await run(packModule, { packId: own.id, name: "chess_pieces", code: chessSource });
  });
  // Without an Eve session, as in the MCP server, Claude Code picks any pack.
  await run(packContext, { packId: hidden.id });
});

test("a copied module keeps its code and version, and imports in the new pack", async (t) => {
  const { pack: chess, module } = chessPack();
  const own = createPack("Smooth Chess");
  const copied = await inThread(async () => {
    await receive("Use its module.", {
      catkitPackId: own.id,
      mentionedPacks: [{ packId: chess.id, name: chess.name }],
    });
    return run<{
      from: { name: string };
      modules: Array<{ name: string; version: string; copiedFrom: string }>;
    }>(importFromPack, { packId: own.id, fromPackId: chess.id, modules: ["chess_pieces"] });
  });
  const version = module.path.slice(-15, -3);
  assert.equal(copied.from.name, "Chess Set");
  assert.deepEqual(copied.modules, [
    { name: "chess_pieces", version, copiedFrom: `Chess Set / chess_pieces ${version}` },
  ]);
  const modules = readPackModules(own.id);
  assert.equal(modules.chess_pieces!.code, chessSource);
  assert.equal(modules.chess_pieces!.path, module.path, "The history starts at the same version");
  assert.equal(getPack(own.id).modules![0]!.copiedFrom, `Chess Set / chess_pieces ${version}`);
  // Editing the copy changes this pack only and keeps where it came from.
  savePackModule(own.id, "chess_pieces", `${chessSource}\nSMOOTH = True\n`);
  assert.match(getPack(own.id).modules![0]!.copiedFrom!, /^Chess Set/);
  assert.equal(readPackModules(chess.id).chess_pieces!.code, chessSource);
  assert.throws(
    () => copyFromPack(own.id, chess.id, { modules: ["chess_pieces"] }),
    /already has a different module named chess_pieces/,
  );

  const blender = process.env.CATKIT_TEST_BLENDER ?? "blender";
  if (spawnSync(blender, ["--version"], { timeout: 10_000 }).status !== 0)
    return t.skip("Blender executable unavailable; set CATKIT_TEST_BLENDER.");
  // The job a model script in the new pack runs: this pack's modules, by name.
  const work = fs.mkdtempSync(path.join(directory, "job-"));
  const script = path.join(work, "job.py");
  fs.writeFileSync(
    script,
    buildBlenderJobScript({
      work,
      report: path.join(work, "report.json"),
      code: "import chess_pieces\nchess_pieces.build_piece('pawn', 'Ivory')\nprint(chess_pieces.SMOOTH)\n",
      references: {},
      modules: Object.fromEntries(
        Object.entries(readPackModules(own.id)).map(([name, { code }]) => [name, code]),
      ),
    }),
  );
  const result = spawnSync(
    blender,
    ["--background", "--factory-startup", "--python-exit-code", "1", "--python", script],
    { encoding: "utf8", timeout: 80_000 },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(fs.readFileSync(path.join(work, "report.json"), "utf8"));
  assert.deepEqual(report.modules, ["chess_pieces"]);
  assert.equal(report.printed, "built pawn Ivory\nTrue\n");
});

test("a copied model brings its version, script, palette, references and modules, with provenance", () => {
  const { pack: chess, pawn, paletteId, referenceId, module } = chessPack();
  const own = createPack("Smooth Chess");
  const copied = copyFromPack(own.id, chess.id, { modelIds: [pawn.id] });
  assert.equal(copied.models.length, 1);
  assert.equal(copied.models[0]!.copiedFrom, "Chess Set / White Pawn v2");
  assert.deepEqual(
    copied.modules.map((item) => item.name),
    ["chess_pieces"],
  );
  assert.deepEqual(
    copied.palettes.map((item) => item.copiedFrom),
    ["Chess Set / Ivory and ebony"],
  );

  const pack = getPack(own.id);
  const model = pack.models[0]!;
  const revision = model.revisions[0]!;
  assert.equal(model.name, "White Pawn");
  assert.equal(model.brief, "A turned wooden pawn, 5 cm tall.");
  assert.equal(model.selectedRevisionId, revision.id);
  assert.equal(revision.note, "Copied from Chess Set / White Pawn v2");
  assert.equal(revision.scriptBase, "empty");
  assert.deepEqual(revision.modules, { chess_pieces: module.path });
  assert.equal(revision.paletteId, paletteId);
  assert.deepEqual(revision.referenceIds, [referenceId]);
  assert.equal(model.references[0]!.id, referenceId);
  const file = (relative: string) => path.join(directory, "packs", own.id, relative);
  assert.deepEqual(fs.readFileSync(file(revision.path)), glb);
  assert.match(fs.readFileSync(file(revision.scriptPath!), "utf8"), /build_piece\('pawn'/);
  assert.equal(revision.voxPath, `models/${model.id}/${revision.id}.vox`);
  assert.equal(fs.readFileSync(file(revision.voxPath!), "utf8"), "VOX pawn");
  assert.ok(fs.existsSync(file(model.references[0]!.path)));
  assert.ok(model.references[0]!.path.startsWith(`models/${model.id}/`));
  assert.equal(pack.palettes![0]!.copiedFrom, "Chess Set / Ivory and ebony");

  assert.throws(
    () => copyFromPack(own.id, chess.id, { modelIds: [pawn.id] }),
    /already has a model named White Pawn/,
  );
  assert.throws(() => copyFromPack(own.id, own.id, { modules: [] }), /another pack/);
  // The source pack is untouched.
  assert.equal(getPack(chess.id).models[0]!.revisions.length, 2);
  assert.equal(getPack(chess.id).models[0]!.id, pawn.id);
});

test("tool activity names the other packs a batch read or copied from", () => {
  const own = { id: "own" };
  const tool = (name: string, packId: string, state: ToolPart["state"] = "done"): ToolPart => ({
    type: "tool",
    callId: `${name}:${packId}:${state}`,
    name,
    state,
    packId,
  });
  assert.deepEqual(
    sourcePacks(
      [
        tool("pack_context", "own"),
        tool("pack_context", "chess"),
        tool("blender_create_model", "market", "failed"),
        tool("import_from_pack", "chess"),
        tool("pack_context", "market", "working"),
      ],
      own,
    ),
    [
      { packId: "chess", copied: true },
      { packId: "market", copied: false },
    ],
  );
});
