import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { requireWholeGlb } from "./glb-check.ts";
import { unzipSync, zipSync, type Zippable } from "fflate";
import { writeGlb } from "../shared/glb.ts";
import type { Pack } from "../shared/pack.ts";
import {
  addModel,
  addRevision,
  createPack,
  exportBackup,
  getPack,
  importModel,
  packFile,
  releaseCheck,
  restoreBackup,
  savePackNote,
} from "./store.ts";
import { temporaryFolder } from "./temporary.ts";

// Backups that somebody made to do harm, each a good one with one thing changed.

const fixture = fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));
let directory: string;
let previous: string | undefined;

beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-hostile-"));
  process.env.CATKIT_DATA_DIR = path.join(directory, "library");
});

afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

type Files = Record<string, Uint8Array>;
type Listed = { version: number; files: { path: string; bytes: number; sha256: string }[] };
const archive = () => path.join(directory, "made.zip");
const json = (bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString());
const text = (value: unknown) => Buffer.from(JSON.stringify(value));

async function goodBackup(): Promise<Files> {
  const pack = createPack("Shared");
  const model = addModel(pack.id, "Lantern");
  addRevision(pack.id, model.id, fixture, "import", "First");
  savePackNote(pack.id, { title: "Wood", text: "Use two tones." });
  await exportBackup(pack.id, archive());
  return unzipSync(fs.readFileSync(archive()));
}

/** Lists the files as they are now, as someone who means harm would. */
function listed(files: Files): Files {
  const manifest = json(files["catkit-backup.json"]!) as Listed;
  manifest.files = Object.entries(files)
    .filter(([name]) => name !== "catkit-backup.json")
    .map(([name, bytes]) => ({
      path: name,
      bytes: bytes.length,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    }));
  return { ...files, "catkit-backup.json": text(manifest) };
}

async function refused(bytes: Uint8Array, problem: RegExp, what: string): Promise<void> {
  const library = path.join(directory, "library");
  const before = fs.readdirSync(library, { recursive: true });
  fs.writeFileSync(archive(), bytes);
  await assert.rejects(restoreBackup(archive()), problem, what);
  // Nothing landed in the library, and nothing was written beside it.
  assert.deepEqual(fs.readdirSync(library, { recursive: true }), before, what);
  assert.deepEqual(fs.readdirSync(directory).sort(), ["library", "made.zip"], what);
}

test("unsafe, doubled and linked names are refused before anything is written", async () => {
  const good = await goodBackup();
  const harm = Buffer.from("harm");
  for (const name of [
    "../harm.txt",
    "models/../../harm.txt",
    "/tmp/harm.txt",
    "C:/harm.txt",
    "models\\harm.txt",
    "//host.example/share/harm.txt",
    "models/nul.txt",
    "models/harm.txt.",
    "models/a\u0000b",
    "c:harm.txt",
    "//?/C:/harm.txt",
    "\\\\host.example\\share\\harm.txt",
    "models/harm.txt::$DATA",
    "models/COM\u00b9.txt",
    "models/aux.tar.gz",
    "models/CONIN$",
    "models/conout$.txt",
    "models/nul .txt",
    "models/%2e%2e/../harm.txt",
    "chat-memory/.ENV",
    "constructor/harm",
    "__proto__/harm",
    ".env",
  ])
    await refused(zipSync({ ...good, [name]: harm }), /Unsafe archive path/, name);
  for (const [one, two] of [
    ["a.txt", "A.txt"],
    ["caf\u00e9", "cafe\u0301"],
    ["CAF\u00c9", "cafe\u0301"],
    ["notes", "notes/a.txt"],
  ] as const)
    await refused(
      zipSync(listed({ ...good, [one]: harm, [two]: harm })),
      /Duplicate archive path/,
      two,
    );
  // The same name twice, which an object of files can't hold.
  const twice = Buffer.from(zipSync({ ...good, "twice-1": harm, "twice-2": harm }));
  for (let at = twice.indexOf("twice-2"); at >= 0; at = twice.indexOf("twice-2"))
    twice.write("twice-1", at);
  await refused(twice, /Duplicate archive path/, "twice");
  const linked: Zippable = { ...good, link: [harm, { os: 3, attrs: 0xa1ff0000 }] };
  await refused(zipSync(linked), /contains a link/, "link");
});

/** Changes a file's entry in the ZIP's directory. `at` is where its 32-bit number is. */
function patched(files: Files, name: string, at: number, value: number): Buffer {
  const zip = Buffer.from(zipSync(files));
  const end = zip.length - 22;
  let entry = zip.readUInt32LE(end + 16);
  for (;;) {
    const length = zip.readUInt16LE(entry + 28);
    if (zip.toString("utf8", entry + 46, entry + 46 + length) === name) break;
    entry += 46 + length + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32);
  }
  zip.writeUInt32LE(value, entry + at);
  return zip;
}

test("sizes that aren't true are refused", async () => {
  const good = await goodBackup();
  const bomb = Buffer.alloc(40 * 1024 * 1024);
  for (const [name, bytes] of [
    ["small.bin", Buffer.alloc(100_000)],
    ["large.bin", bomb],
  ] as const) {
    const files = listed({ ...good, [name]: bytes });
    // The list in the backup says the same, so only unpacking can tell.
    const claimed = (size: number) => {
      const manifest = json(files["catkit-backup.json"]!) as Listed;
      manifest.files.find((file) => file.path === name)!.bytes = size;
      return { ...files, "catkit-backup.json": text(manifest) };
    };
    for (const size of [bytes.length - 1, bytes.length + 1, 1])
      await refused(patched(claimed(size), name, 24, size), /isn't the size/, `${name} ${size}`);
    await refused(zipSync(claimed(1)), /checksum mismatch/, name);
  }
  const files = listed({ ...good, "small.bin": Buffer.alloc(100_000) });
  // Its packed bytes would reach into the files after it, and past the end.
  await refused(patched(files, "small.bin", 20, 0xfffffff0), /damaged/, "packed size");
  await refused(patched(files, "small.bin", 42, 0xfffffff0), /damaged/, "offset");
  const whole = zipSync(good);
  await refused(whole.subarray(0, whole.length - 30), /not a ZIP, or it is cut off/, "cut off");
  await refused(Buffer.from("hello"), /not a ZIP/, "no ZIP");
});

test("a backup the disk has no room for is refused at once", async (t) => {
  const bytes = zipSync(await goodBackup());
  t.mock.method(fs, "statfsSync", () => ({ bavail: 1000, bsize: 4096 }));
  await refused(bytes, /unpacks to .* GB, and the disk with your library has .* GB free/, "space");
});

test("changed, missing and unlisted files are refused", async () => {
  const good = await goodBackup();
  const glb = Object.keys(good).find((name) => name.endsWith(".glb"))!;
  const changed = Buffer.from(good[glb]!);
  changed[changed.length - 1]! ^= 1;
  await refused(zipSync({ ...good, [glb]: changed }), /checksum mismatch/, "changed");
  await refused(zipSync({ ...good, "extra.txt": changed }), /unlisted/, "unlisted");
  const { [glb]: _gone, ...without } = good;
  await refused(zipSync(without), /checksum mismatch/, "missing");
  await refused(zipSync(listed(without)), /Files it refers to are missing/, "missing, unlisted");
});

test("IDs that could lead out of a folder are refused wherever they are", async () => {
  const good = await goodBackup();
  const bad = "../../../../keep";
  const object = {
    id: "lantern-1",
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: 1,
  };
  const changes: Record<string, (pack: Pack) => void> = {
    model: (pack) => (pack.models[0]!.id = bad),
    revision: (pack) => {
      pack.models[0]!.revisions[0]!.id = bad;
      pack.models[0]!.selectedRevisionId = bad;
    },
    job: (pack) => (pack.models[0]!.revisions[0]!.jobId = bad),
    module: (pack) => (pack.models[0]!.revisions[0]!.modules = { [bad]: "pack.json" }),
    scene: (pack) => (pack.scenes[0]!.id = bad),
    object: (pack) =>
      pack.scenes[0]!.objects.push({ ...object, modelId: pack.models[0]!.id, id: bad } as never),
    group: (pack) => (pack.scenes[0]!.groups = [{ id: bad, name: "Group" }]),
    thread: (pack) => (pack.threads![0]!.id = bad),
    palette: (pack) => (pack.palettes = [{ id: bad, name: "Wood" } as never]),
    capture: (pack) => pack.captures.push(bad),
    note: (pack) => (pack.notes![0]!.id = bad),
  };
  for (const [what, change] of Object.entries(changes)) {
    const pack = json(good["pack.json"]!) as Pack;
    change(pack);
    await refused(
      zipSync(listed({ ...good, "pack.json": text(pack) })),
      /This backup can't be restored/,
      what,
    );
  }
  // The same scene object under a plain name is fine.
  const pack = json(good["pack.json"]!) as Pack;
  pack.scenes[0]!.objects.push({ ...object, modelId: pack.models[0]!.id } as never);
  fs.writeFileSync(archive(), zipSync(listed({ ...good, "pack.json": text(pack) })));
  assert.equal((await restoreBackup(archive())).scenes[0]!.objects.length, 1);
});

test("notes that aren't notes are refused", async () => {
  const good = await goodBackup();
  for (const notes of [[null], "text", [{ title: "No text", id: crypto.randomUUID() }]]) {
    const pack = { ...json(good["pack.json"]!), notes };
    await refused(
      zipSync(listed({ ...good, "pack.json": text(pack) })),
      /This backup can't be restored/,
      JSON.stringify(notes),
    );
  }
});

test("a backup from a newer CatKit says so, whatever shape it has", async () => {
  const good = await goodBackup();
  const pack = { schemaVersion: 2, everything: "elsewhere" };
  await refused(zipSync(listed({ ...good, "pack.json": text(pack) })), /newer CatKit/, "pack");
  const manifest = { format: "catkit-project-backup", version: 2 };
  await refused(
    zipSync({ ...good, "catkit-backup.json": text(manifest) }),
    /newer CatKit/,
    "manifest",
  );
});

test("a model that points at a file outside itself is refused", async () => {
  const good = await goodBackup();
  const glb = Object.keys(good).find((name) => name.endsWith(".glb"))!;
  const asset = { version: "2.0" };
  const inside = { uri: "data:image/png;base64,iVBORw0KGgo=" };
  for (const document of [
    { asset, images: [{ uri: "/home/someone/private.png" }] },
    { asset, images: [{ uri: "../../private.png" }] },
    { asset, images: [inside, { uri: "file:///private.png" }] },
    { asset, buffers: [{ uri: "\\\\host.example\\share\\notes.txt", byteLength: 4 }] },
    { asset, extensions: { KHR_techniques_webgl: { shaders: [{ uri: "shader.txt" }] } } },
    // Blender takes this for a file's name, not for contents.
    { asset, images: [{ uri: "data:/../../private.png" }] },
  ])
    await refused(
      zipSync(listed({ ...good, [glb]: writeGlb(document) })),
      /points at files outside itself/,
      JSON.stringify(document),
    );
  // Contents of its own and an address in somebody's notes are fine, and so is a damaged
  // model: the rest of the pack is still worth having.
  for (const bytes of [
    writeGlb({ asset, images: [inside], extras: { uri: "https://example.com" } }),
    Buffer.from("glTF cut off"),
  ]) {
    fs.writeFileSync(archive(), zipSync(listed({ ...good, [glb]: bytes })));
    const { id } = await restoreBackup(archive());
    assert.deepEqual(fs.readFileSync(packFile(id, glb)), Buffer.from(bytes));
  }
});

/** A GLB of these chunks, which `writeGlb` would never make. */
function glbOf(chunks: [kind: number, text: string][]): Buffer {
  const body = chunks.flatMap(([kind, contents]) => {
    const bytes = Buffer.from(contents);
    const padded = Buffer.concat([bytes, Buffer.alloc(-bytes.length & 3, " ")]);
    const header = Buffer.alloc(8);
    header.writeUInt32LE(padded.length, 0);
    header.writeUInt32LE(kind, 4);
    return [header, padded];
  });
  const header = Buffer.from("glTF\u0002\0\0\0\0\0\0\0", "latin1");
  header.writeUInt32LE(12 + Buffer.concat(body).length, 8);
  return Buffer.concat([header, ...body]);
}

test("a model that hides the file it points at is refused", async () => {
  const good = await goodBackup();
  const glb = Object.keys(good).find((name) => name.endsWith(".glb"))!;
  const json = 0x4e4f534a;
  const plain = '{"asset":{"version":"2.0"}}';
  const harm = '{"asset":{"version":"2.0"},"images":[{"uri":"/home/someone/private.png"}]}';
  for (const [what, bytes] of Object.entries({
    "a second JSON chunk": glbOf([
      [json, plain],
      [json, harm],
    ]),
    "a first chunk of another kind": glbOf([
      [0x1234, harm],
      [json, plain],
    ]),
    "a byte order mark": glbOf([[json, `\ufeff${harm}`]]),
    "an escaped key and slash": glbOf([
      [json, harm.replace("uri", "\\u0075ri").replace("/home", "\\u002fhome")],
    ]),
    "text under a GLB's name": Buffer.from(harm),
    "text with a byte order mark": Buffer.from(`\ufeff${harm}`),
  }))
    await refused(
      zipSync(listed({ ...good, [glb]: bytes })),
      /points at files outside itself: \/home\/someone/,
      what,
    );
});

test("a GLB isn't opened when only one of its texts can be read", () => {
  const json = 0x4e4f534a;
  const plain = '{"asset":{"version":"2.0"}}';
  // Godot passes over the comma, and would open the picture.
  const lenient = '{"asset":{"version":"2.0"},"images":[{"uri":"/home/someone/private.png"}],}';
  for (const chunks of [
    [lenient, plain],
    [plain, lenient],
  ])
    assert.throws(
      () => requireWholeGlb(glbOf(chunks.map((text) => [json, text])), "Harm"),
      /Harm is damaged or isn't a GLB/,
    );
  requireWholeGlb(glbOf([[json, plain]]), "Good");
});

/** A model whose node `index` holds the nodes `children` names. */
const nodesOf = (count: number, children: (index: number) => number[], drawn = 0) =>
  writeGlb({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: Array.from({ length: count }, (_, index) => ({ mesh: 0, children: children(index) })),
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ componentType: 5126, type: "VEC3", count: drawn }],
  });

test("a small model that would take for ever to open is refused, from a backup or by itself", async () => {
  const good = await goodBackup();
  const glb = Object.keys(good).find((name) => name.endsWith(".glb"))!;
  const pack = createPack("Imports");
  for (const [what, bytes, problem] of [
    ["a ring", nodesOf(50, (index) => [(index + 1) % 50]), /hang from/],
    ["doubling at every step", nodesOf(33, (i) => (i < 32 ? [i + 1, i + 1] : [])), /hang from/],
    ["very deep", nodesOf(60_000, (i) => (i < 59_999 ? [i + 1] : [])), /more than 1000 deep/],
    ["drawing itself too often", nodesOf(60_000, () => [], 10_000), /more than 50 million/],
    ["claiming geometry it lacks", nodesOf(1, () => [], 4e9), /more than 50 million/],
  ] as const) {
    await refused(zipSync(listed({ ...good, [glb]: bytes })), problem, what);
    assert.throws(
      () => importModel(pack.id, null, "Harm", Buffer.from(bytes).toString("base64")),
      problem,
      what,
    );
  }
  assert.deepEqual(getPack(pack.id).models, []);
  // A long rope is a deep model too.
  requireWholeGlb(
    nodesOf(900, (i) => (i < 899 ? [i + 1] : [])),
    "Rope",
  );
});

test("a backup whose files aren't of the kind they are named as is refused", async () => {
  const good = await goodBackup();
  const changes: Record<string, (pack: Pack) => void> = {
    "a model": (pack) => (pack.models[0]!.revisions[0]!.path = "pack.json"),
    "a script": (pack) => (pack.models[0]!.revisions[0]!.scriptPath = "pack.json"),
    "a module": (pack) =>
      (pack.modules = [{ name: "wood", path: "pack.json", updatedAt: pack.createdAt }]),
  };
  for (const [what, change] of Object.entries(changes)) {
    const pack = json(good["pack.json"]!) as Pack;
    change(pack);
    await refused(
      zipSync(listed({ ...good, "pack.json": text(pack) })),
      /have unsafe names: pack\.json/,
      what,
    );
  }
  // JSON no reader can follow to its end.
  const deep = `${Buffer.from(good["pack.json"]!).toString().slice(0, -1)},"x":${"[".repeat(2e5)}${"]".repeat(2e5)}}`;
  await refused(zipSync(listed({ ...good, "pack.json": Buffer.from(deep) })), /call stack/, "deep");
});

test("a backup names no folder of the computer it was made on", async () => {
  const library = process.env.CATKIT_DATA_DIR!;
  const saved = path.join(os.homedir(), "Shop", "Shared_v1.0.zip");
  const pack = createPack("Private");
  const manifest = packFile(pack.id, "pack.json");
  const record = { modelId: pack.id, name: "Lantern", revisionId: pack.id, versionNumber: 1 };
  const file = JSON.parse(fs.readFileSync(manifest, "utf8")) as Pack;
  file.releaseHistory = [
    {
      version: "1.0",
      createdAt: file.createdAt,
      fileName: "Shared_v1.0.zip",
      path: saved,
      bytes: 1,
      sha256: "0".repeat(64),
      pieces: [{ ...record, revisionNote: "", sha256: "0".repeat(64) }],
    },
  ];
  file.styleNotes = `See\n${os.homedir()}/style.png, https://example.com/home and ${library}.`;
  fs.writeFileSync(manifest, JSON.stringify(file));
  const write = (name: string, contents: string) => {
    fs.mkdirSync(path.dirname(packFile(pack.id, name)), { recursive: true });
    fs.writeFileSync(packFile(pack.id, name), contents);
  };
  const error = `Blender could not open ${library}/packs/a.glb`;
  write("checks/godot-1.json", JSON.stringify({ pieces: [{ importErrors: [error] }] }, null, 2));
  const line = JSON.stringify({ i: 0, text: `Read ${os.homedir()}\\notes.txt` });
  write(`chat-memory/${pack.id}/main/2026-01-01.jsonl`, `${line}\n${line.slice(0, 9)}`);

  await exportBackup(pack.id, archive());
  const files = unzipSync(fs.readFileSync(archive()));
  for (const [name, bytes] of Object.entries(files))
    for (const folder of [os.homedir(), library])
      assert.ok(!Buffer.from(bytes).includes(folder), `${name} names ${folder}`);
  const restored = await restoreBackup(archive());
  assert.equal(restored.releaseHistory![0]!.path, undefined);
  assert.equal(restored.styleNotes, "See\n~/style.png, https://example.com/home and ….");
  assert.deepEqual(releaseCheck(restored.id).savedFiles, [false]);
  // What isn't whole yet stays as it is.
  assert.match(
    fs.readFileSync(
      packFile(restored.id, `chat-memory/${restored.id}/main/2026-01-01.jsonl`),
      "utf8",
    ),
    /^\{"i":0,"text":"Read ~\\\\notes\.txt"\}\n\{"i":0,"t$/,
  );
  // The pack itself keeps its record.
  assert.equal(getPack(pack.id).releaseHistory![0]!.path, saved);
});

test("what a killed restore left is removed by a later one", async () => {
  fs.writeFileSync(archive(), zipSync(await goodBackup()));
  const packs = path.join(process.env.CATKIT_DATA_DIR!, "packs");
  const running = temporaryFolder("restore", packs);
  // Named by a process that has ended.
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  const old = path.join(packs, path.basename(running).replace(`-${process.pid}-`, `-${pid}-`));
  fs.mkdirSync(old);
  await restoreBackup(archive());
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(running));
});

test("a stopped restore leaves nothing", async () => {
  fs.writeFileSync(archive(), zipSync(await goodBackup()));
  const stop = new AbortController();
  const before = fs.readdirSync(directory, { recursive: true });
  await assert.rejects(
    restoreBackup(archive(), {
      signal: stop.signal,
      onProgress: () => stop.abort(new Error("stopped")),
    }),
    /stopped/,
  );
  assert.deepEqual(fs.readdirSync(directory, { recursive: true }), before);
});
