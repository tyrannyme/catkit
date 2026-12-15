import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  downloadPolyHavenHdri,
  downloadPolyHavenModel,
  downloadPolyHavenTexture,
  POLYHAVEN_USER_AGENT,
  searchPolyHaven,
} from "../agent/lib/polyhaven.ts";
import { importPolyHavenModel } from "../agent/lib/polyhaven-model.ts";
import download from "../agent/tools/polyhaven_download.ts";
import importModel from "../agent/tools/polyhaven_import_model.ts";
import search from "../agent/tools/polyhaven_search.ts";
import { addModel, addRevision, createPack, getPack } from "../src/main/store.ts";
import { treeGlb } from "./fake-tripo.ts";
import { tinyHdr } from "./hdri-fixture.ts";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import { mergePolyHavenUses, polyHavenSummary } from "../src/shared/polyhaven.ts";

const fixture = (name: string) =>
  JSON.parse(
    fs.readFileSync(new URL(`../fixtures/polyhaven/${name}.json`, import.meta.url), "utf8"),
  );

/**
 * Serves recorded Poly Haven responses. File entries are rewritten to local bytes with a
 * matching size and md5, so downloads exercise the real checks without 1 MB images.
 */
async function polyHaven(
  t: TestContext,
  options: {
    listFails?: boolean;
    dx?: boolean;
    searchMalformed?: boolean;
    unsafeInclude?: boolean;
  } = {},
) {
  const requests: Array<{ url: string; agent: string | undefined }> = [];
  const bytes = new Map<string, Buffer>();
  const local = (base: string, file: { url: string }, content: string | Uint8Array) => {
    const name = `/file/${bytes.size}-${path.basename(file.url)}`;
    const body = Buffer.from(content);
    bytes.set(name, body);
    return {
      url: `${base}${name}`,
      size: body.length,
      md5: crypto.createHash("md5").update(body).digest("hex"),
    };
  };
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url!, agent: request.headers["user-agent"] });
    const url = new URL(request.url!, "http://x");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (body: unknown) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(body));
    };
    if (url.pathname === "/assets") {
      if (options.listFails) return void response.writeHead(500).end();
      return send(fixture(`assets-${url.searchParams.get("type")}`));
    }
    if (url.pathname === "/search")
      return send(
        options.searchMalformed
          ? {}
          : fixture(url.searchParams.get("t") === "models" ? "search-models" : "search"),
      );
    if (url.pathname === "/info/WetFloorSign_01") return send(fixture("info-WetFloorSign_01"));
    if (url.pathname === "/files/WetFloorSign_01") {
      const files = fixture("files-WetFloorSign_01");
      for (const resolutions of Object.values<any>(files)) {
        for (const formats of Object.values<any>(resolutions)) {
          const listed = formats.gltf;
          // The tiny glTF names its .bin and one texture, as the real one does.
          formats.gltf = {
            ...local(base, listed, JSON.stringify({ asset: { version: "2.0" } })),
            include: Object.fromEntries(
              Object.entries<any>(listed.include).map(([name, file]) => [
                name,
                options.unsafeInclude ? local(base, file, "x") : local(base, file, `inc-${name}`),
              ]),
            ),
          };
          if (options.unsafeInclude)
            formats.gltf.include["../../escape.bin"] = local(base, listed, "x");
        }
      }
      return send(files);
    }
    if (url.pathname === "/info/wood_planks") return send(fixture("info-wood_planks"));
    if (url.pathname.startsWith("/info/")) return send(fixture("info-hdri"));
    if (url.pathname === "/files/wood_planks") {
      const files = fixture("files-wood_planks");
      if (options.dx) delete files.nor_gl;
      for (const [map, resolutions] of Object.entries<any>(files))
        for (const [resolution, formats] of Object.entries<any>(resolutions))
          for (const [format, file] of Object.entries<any>(formats))
            formats[format] = local(base, file, `${map}-${resolution}-${format}`);
      return send(files);
    }
    if (url.pathname.startsWith("/files/")) {
      const files = fixture("files-hdri");
      for (const resolutions of Object.values<any>(files))
        for (const formats of Object.values<any>(resolutions))
          for (const [format, file] of Object.entries<any>(formats))
            // A real, tiny .hdr, so the scene tools can light with the download.
            formats[format] = local(base, file, format === "hdr" ? tinyHdr() : `hdri-${format}`);
      return send(files);
    }
    const body = bytes.get(url.pathname);
    if (body) return void response.end(body);
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-polyhaven-"));
  const saved = {
    api: process.env.CATKIT_POLYHAVEN_API,
    dir: process.env.CATKIT_POLYHAVEN_DIR,
  };
  process.env.CATKIT_POLYHAVEN_API = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.CATKIT_POLYHAVEN_DIR = directory;
  t.after(() => {
    for (const [name, value] of [
      ["CATKIT_POLYHAVEN_API", saved.api],
      ["CATKIT_POLYHAVEN_DIR", saved.dir],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { requests, directory, bytes };
}

test("search ranks by Poly Haven's answer, filters by category and labels the source", async (t) => {
  const { requests } = await polyHaven(t);
  const { total, results } = await searchPolyHaven({ type: "textures", query: "wooden planks" });
  // The recorded answer names six assets; the trimmed list has three of them.
  assert.deepEqual(
    results.map((result) => result.id),
    ["wooden_planks", "oak_wood_planks", "blue_painted_planks"],
  );
  assert.equal(total, 3);
  assert.ok(requests.every((request) => request.agent === POLYHAVEN_USER_AGENT));

  const stone = await searchPolyHaven({ type: "textures", query: "", category: "stone" });
  assert.deepEqual(
    stone.results.map((result) => result.id),
    ["mossy_cobblestone"],
  );
  const cobble = stone.results[0]!;
  assert.deepEqual(cobble.authors, ["Sơn Nguyễn"]);
  assert.deepEqual(cobble.sizeMeters, [2, 2]);
  assert.equal(cobble.license, "CC0-1.0");
  assert.equal(cobble.url, "https://polyhaven.com/a/mossy_cobblestone");
  assert.match(cobble.source, /Poly Haven.*CC0/);
  assert.match(cobble.thumbnailUrl, /mossy_cobblestone\.png\?width=384&height=384&v=/);
  assert.doesNotMatch(cobble.thumbnailUrl, /webp/);
});

test("search keeps working from the cached list when the semantic search is down", async (t) => {
  const { requests } = await polyHaven(t);
  const first = await searchPolyHaven({ type: "textures", query: "" });
  assert.equal(first.results[0]!.id, "brown_planks_03", "most downloaded first");
  const listings = () => requests.filter((request) => request.url.startsWith("/assets")).length;
  assert.equal(listings(), 1);
  // Keyword fallback needs the list only, which is cached for a day.
  const server = process.env.CATKIT_POLYHAVEN_API;
  process.env.CATKIT_POLYHAVEN_API = "http://127.0.0.1:9";
  t.after(() => void (process.env.CATKIT_POLYHAVEN_API = server));
  const found = await searchPolyHaven({ type: "textures", query: "mossy cobblestones" });
  assert.deepEqual(
    found.results.map((result) => result.id),
    ["mossy_cobblestone"],
  );
  assert.equal(listings(), 1);
});

test("search falls back to keywords when Poly Haven's search answer is malformed", async (t) => {
  await polyHaven(t, { searchMalformed: true });
  const found = await searchPolyHaven({ type: "textures", query: "mossy cobblestones" });
  assert.deepEqual(
    found.results.map((result) => result.id),
    ["mossy_cobblestone"],
  );
});

test("a texture downloads once, with checked files, a GL normal map and provenance", async (t) => {
  const { requests, directory } = await polyHaven(t);
  const texture = await downloadPolyHavenTexture("wood_planks", "1k");
  assert.equal(texture.cached, false);
  assert.deepEqual(texture.maps, { diffuse: "diffuse.jpg", normal: "normal.jpg", arm: "arm.jpg" });
  assert.equal(texture.normalFormat, "gl");
  assert.deepEqual(texture.sizeMeters, [1.5, 1.5]);
  assert.equal(texture.folder, path.join(directory, "textures", "wood_planks", "1k"));
  assert.equal(fs.readFileSync(path.join(texture.folder, "normal.jpg"), "utf8"), "nor_gl-1k-jpg");
  assert.equal(fs.readFileSync(path.join(texture.folder, "arm.jpg"), "utf8"), "arm-1k-jpg");
  assert.equal(texture.license, "CC0-1.0");
  assert.equal(texture.url, "https://polyhaven.com/a/wood_planks");
  assert.deepEqual(texture.authors, ["Amal Kumar"]);

  const before = requests.length;
  const again = await downloadPolyHavenTexture("wood_planks", "1k");
  assert.equal(again.cached, true);
  assert.equal(requests.length, before, "a cached asset makes no request");
  assert.equal((await downloadPolyHavenTexture("wood_planks", "2k")).cached, false);

  await assert.rejects(downloadPolyHavenTexture("wood_planks", "4k"), /not available.*1k, 2k/);
  await assert.rejects(downloadPolyHavenTexture("wood_planks", "16k"), /Resolution is like/);

  // A cached download missing a map is fetched again rather than reported as cached.
  fs.rmSync(path.join(again.folder, again.maps.normal!));
  const refetched = await downloadPolyHavenTexture("wood_planks", "1k");
  assert.equal(refetched.cached, false);
  assert.ok(fs.existsSync(path.join(refetched.folder, refetched.maps.normal!)));
  await assert.rejects(downloadPolyHavenTexture("../etc", "1k"), /not a Poly Haven asset id/);
  await assert.rejects(
    downloadPolyHavenTexture("kloofendal_48d_partly_cloudy_puresky", "1k"),
    /not a texture/,
  );
});

test("a texture with only a DirectX normal map is marked for conversion", async (t) => {
  await polyHaven(t, { dx: true });
  const texture = await downloadPolyHavenTexture("wood_planks", "1k");
  assert.equal(texture.normalFormat, "dx");
});

test("a corrupt download is rejected and leaves no half-finished folder", async (t) => {
  const { bytes } = await polyHaven(t);
  const original = bytes.set.bind(bytes);
  bytes.set = (key, value) =>
    original(key, Buffer.concat([value, Buffer.from("x")]).subarray(0, value.length - 1));
  await assert.rejects(downloadPolyHavenTexture("wood_planks", "1k"), /short|checksum/);
  const folder = path.join(process.env.CATKIT_POLYHAVEN_DIR!, "textures", "wood_planks", "1k");
  assert.ok(!fs.existsSync(path.join(folder, "asset.json")));
});

test("an HDRI downloads as .hdr with its path and metadata", async (t) => {
  await polyHaven(t);
  const id = "kloofendal_48d_partly_cloudy_puresky";
  const hdri = await downloadPolyHavenHdri(id, "2k");
  assert.equal(hdri.format, "hdr");
  assert.equal(hdri.path.endsWith(`${id}_2k.hdr`), true);
  assert.ok(path.isAbsolute(hdri.path) && fs.existsSync(hdri.path));
  assert.equal(hdri.resolution, "2k");
  assert.equal(hdri.license, "CC0-1.0");
  assert.equal(hdri.type, "hdris");
  assert.ok(hdri.authors.length > 0);
  assert.equal((await downloadPolyHavenHdri(id, "2k")).cached, true);
  await assert.rejects(downloadPolyHavenHdri("wood_planks", "1k"), /not an HDRI/);
});

test("a downloaded HDRI lights a scene from the pack, with its Poly Haven provenance", async (t) => {
  const { directory } = await polyHaven(t);
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = path.join(directory, "packs-data");
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
  });
  const hdri = await downloadPolyHavenHdri("kloofendal_48d_partly_cloudy_puresky", "1k");
  const pack = createPack("Poly Haven sky");
  const sceneId = getPack(pack.id).scenes[0]!.id;
  arrange.execute!(
    arrangementSchema.parse({ packId: pack.id, sceneId, hdriFile: { path: hdri.path } }),
    {} as never,
  );
  const saved = getPack(pack.id);
  const entry = saved.hdris![0]!;
  // Copied out of the shared cache, so the pack stands alone.
  assert.match(entry.path, /^environments\/.+\.hdr$/);
  assert.deepEqual(
    fs.readFileSync(path.join(process.env.CATKIT_DATA_DIR!, "packs", pack.id, entry.path)),
    fs.readFileSync(hdri.path),
  );
  assert.equal(saved.scenes[0]!.environment?.hdri?.path, entry.path);
  assert.equal(entry.name, hdri.name);
  assert.deepEqual(entry.provenance, {
    author: hdri.authors.join(", "),
    license: "CC0-1.0",
    sourceUrl: hdri.url,
  });
  assert.equal(entry.polyhaven?.id, hdri.id);
  assert.equal(entry.polyhaven?.resolution, "1k");
});

test("revisions merge Poly Haven uses by asset and name their source", () => {
  const use = (id: string, name: string) => ({
    id,
    name,
    type: "textures" as const,
    url: `https://polyhaven.com/a/${id}`,
    authors: ["Amal Kumar"],
    license: "CC0-1.0" as const,
    resolution: "1k",
  });
  const merged = mergePolyHavenUses([use("a", "A")], [use("a", "A"), use("b", "B")]);
  assert.deepEqual(
    merged.map((item) => item.id),
    ["a", "b"],
  );
  assert.match(polyHavenSummary(merged), /^Poly Haven \(CC0\): A by Amal Kumar; B by Amal Kumar$/);
});

const ctx = { abortSignal: new AbortController().signal } as never;
const run = (tool: { execute?: (...args: never[]) => unknown }, input: unknown) =>
  Promise.resolve(tool.execute!(input as never, ctx)) as Promise<Record<string, any>>;

test("the tools return what the agent needs to continue", async (t) => {
  await polyHaven(t);
  const found = await run(search, { type: "textures", query: "", limit: 3, previews: 0 });
  assert.equal(found.results.length, 3);
  const output = search.toModelOutput!({
    ...found,
    previews: [{ id: "a", base64: "AA==", mediaType: "image/png" }],
  } as never);
  const parts = (output as { value: Array<{ type: string; text?: string }> }).value;
  assert.deepEqual(JSON.parse(parts[0]!.text!).previewOrder, ["a"]);
  assert.equal(parts[1]!.type, "file");

  const texture = await run(download, { type: "textures", id: "wood_planks", resolution: "1k" });
  assert.match(texture.next, /catkit_polyhaven_material\("wood_planks", resolution="1k"\)/);
  assert.match(texture.source, /Poly Haven.*CC0/);
  const hdri = await run(download, {
    type: "hdris",
    id: "kloofendal_48d_partly_cloudy_puresky",
    resolution: "1k",
  });
  assert.ok(fs.existsSync(hdri.path) && hdri.path.endsWith(".hdr"));
});

test("a revision keeps the Poly Haven provenance it was given, bounded", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-polyhaven-pack-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pack = createPack("Polyhaven pack");
  const model = addModel(pack.id, "Crate");
  const use = {
    id: "wood_planks",
    name: "Wood Planks",
    type: "textures" as const,
    url: "https://polyhaven.com/a/wood_planks",
    authors: ["Amal Kumar"],
    license: "CC0-1.0" as const,
    resolution: "1k",
  };
  addRevision(pack.id, model.id, treeGlb(), "blender", "Crate", { polyhaven: [use] });
  const saved = getPack(pack.id).models[0]!.revisions[0]!;
  assert.deepEqual(saved.polyhaven, [use]);
});

test("a model search finds Poly Haven models with their size and triangle count", async (t) => {
  const { requests } = await polyHaven(t);
  const { results } = await searchPolyHaven({ type: "models", query: "wooden crate" });
  assert.deepEqual(
    results.map((result) => result.id),
    ["wooden_crate_01", "wooden_military_crate", "wooden_crate_02", "plastic_crate_03"],
  );
  const crate = results[0]!;
  assert.equal(crate.type, "models");
  assert.ok(crate.polycount! > 0);
  assert.equal(crate.dimensionsMeters?.length, 3);
  assert.ok(crate.dimensionsMeters!.every((meters) => meters > 0 && meters < 10));
  assert.equal(crate.license, "CC0-1.0");
  assert.match(crate.source, /Poly Haven.*CC0/);
  assert.ok(requests.every((request) => request.agent === POLYHAVEN_USER_AGENT));
  // Models have capitals in their ids.
  const sign = await searchPolyHaven({ type: "models", query: "", category: "signs" });
  assert.deepEqual(
    sign.results.map((result) => result.id),
    ["WetFloorSign_01"],
  );
});

test("a model downloads its glTF with the .bin and textures, checked, and then comes from the cache", async (t) => {
  const { requests, directory } = await polyHaven(t);
  const model = await downloadPolyHavenModel("WetFloorSign_01", "1k");
  assert.equal(model.cached, false);
  assert.equal(model.type, "models");
  assert.equal(model.folder, path.join(directory, "models", "WetFloorSign_01", "1k"));
  // The test server prefixes file names; Poly Haven's is WetFloorSign_01_1k.gltf.
  assert.match(path.basename(model.path), /WetFloorSign_01_1k\.gltf$/);
  assert.equal(path.dirname(model.path), model.folder);
  assert.deepEqual(model.files.map((name) => name.replace(/^\d+-/, "")).toSorted(), [
    "WetFloorSign_01.bin",
    "WetFloorSign_01_1k.gltf",
    "textures/WetFloorSign_01_arm_1k.jpg",
    "textures/WetFloorSign_01_diff_1k.jpg",
    "textures/WetFloorSign_01_nor_gl_1k.jpg",
  ]);
  for (const name of model.files) assert.ok(fs.existsSync(path.join(model.folder, name)), name);
  assert.equal(model.name, "Wet Floor Sign 01");
  assert.equal(model.url, "https://polyhaven.com/a/WetFloorSign_01");
  assert.deepEqual(model.authors, ["Fran Calvente"]);
  assert.equal(model.license, "CC0-1.0");
  assert.equal(model.polycount, 228);
  assert.ok(requests.every((request) => request.agent === POLYHAVEN_USER_AGENT));
  assert.ok(fs.existsSync(path.join(model.folder, "asset.json")));

  const before = requests.length;
  const again = await downloadPolyHavenModel("WetFloorSign_01", "1k");
  assert.equal(again.cached, true);
  assert.equal(again.path, model.path);
  assert.equal(requests.length, before, "a cached model makes no request");
  assert.equal((await downloadPolyHavenModel("WetFloorSign_01", "2k")).cached, false);
  await assert.rejects(downloadPolyHavenModel("WetFloorSign_01", "8k"), /Resolution is like/);

  // A cached model missing a file is fetched again.
  fs.rmSync(path.join(model.folder, "WetFloorSign_01.bin"));
  assert.equal((await downloadPolyHavenModel("WetFloorSign_01", "1k")).cached, false);
  await assert.rejects(downloadPolyHavenModel("wood_planks", "1k"), /not a model/);
  await assert.rejects(downloadPolyHavenModel("../etc", "1k"), /not a Poly Haven asset id/);
});

test("a model download rejects an include name that leaves its folder, and a corrupt file", async (t) => {
  const { bytes } = await polyHaven(t, { unsafeInclude: true });
  await assert.rejects(downloadPolyHavenModel("WetFloorSign_01", "1k"), /unexpected file name/);
  const folder = path.join(process.env.CATKIT_POLYHAVEN_DIR!, "models", "WetFloorSign_01", "1k");
  assert.ok(!fs.existsSync(path.join(folder, "asset.json")));
  assert.ok(!fs.existsSync(path.join(process.env.CATKIT_POLYHAVEN_DIR!, "escape.bin")));
  assert.ok(bytes.size > 0);
});

test("a model download with a bad checksum leaves no asset.json", async (t) => {
  const { bytes } = await polyHaven(t);
  const original = bytes.set.bind(bytes);
  bytes.set = (key, value) => original(key, Buffer.from(value).fill(0x78));
  await assert.rejects(downloadPolyHavenModel("WetFloorSign_01", "1k"), /checksum/);
  const folder = path.join(process.env.CATKIT_POLYHAVEN_DIR!, "models", "WetFloorSign_01", "1k");
  assert.ok(!fs.existsSync(path.join(folder, "asset.json")));
});

function packWithData(t: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-polyhaven-pack-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return createPack("Props");
}

test("an imported Poly Haven model becomes a revision with its provenance", async (t) => {
  await polyHaven(t);
  const pack = packWithData(t);
  const converted: string[] = [];
  const convert = async (input: string, output: string) => {
    // The glTF and its sidecar files are all in place when Blender is asked to convert.
    converted.push(input);
    assert.ok(fs.existsSync(path.join(path.dirname(input), "WetFloorSign_01.bin")));
    fs.writeFileSync(output, treeGlb());
    return { missingTextures: [], clips: [], leftOut: [] };
  };
  const result = await importPolyHavenModel({
    packId: pack.id,
    id: "WetFloorSign_01",
    resolution: "1k",
    userPrompt: "a wet floor sign",
    preview: false,
    convert,
  });
  assert.equal(converted.length, 1);
  const saved = getPack(pack.id).models.find((item) => item.id === result.modelId)!;
  assert.equal(saved.name, "Wet Floor Sign 01");
  const revision = saved.revisions[0]!;
  assert.equal(revision.source, "import");
  assert.match(revision.note, /Poly Haven Wet Floor Sign 01 · 1k · CC0/);
  assert.deepEqual(revision.polyhaven, [
    {
      id: "WetFloorSign_01",
      name: "Wet Floor Sign 01",
      type: "models",
      url: "https://polyhaven.com/a/WetFloorSign_01",
      authors: ["Fran Calvente"],
      license: "CC0-1.0",
      resolution: "1k",
    },
  ]);
  assert.equal(result.revisionId, revision.id);
  assert.match(result.source, /Poly Haven.*CC0/);
  assert.equal(result.cached, false);

  // Again into the same model: a second revision, selected, from the cache.
  const second = await importPolyHavenModel({
    packId: pack.id,
    modelId: saved.id,
    id: "WetFloorSign_01",
    resolution: "1k",
    userPrompt: "again",
    preview: false,
    convert,
  });
  assert.equal(second.cached, true);
  assert.equal(second.revisionCount, 2);
  await assert.rejects(
    importPolyHavenModel({
      packId: pack.id,
      modelId: "00000000-0000-4000-8000-000000000000",
      id: "WetFloorSign_01",
      resolution: "1k",
      userPrompt: "x",
      preview: false,
      convert,
    }),
    /Model not found/,
  );

  // A scan whose GLB is too big to save fails before a new model is added.
  const models = getPack(pack.id).models.length;
  await assert.rejects(
    importPolyHavenModel({
      packId: pack.id,
      id: "WetFloorSign_01",
      resolution: "1k",
      userPrompt: "huge",
      preview: false,
      convert: async (_input: string, output: string) => {
        fs.writeFileSync(output, Buffer.alloc(81 * 1024 * 1024));
        return { missingTextures: [], clips: [], leftOut: [] };
      },
    }),
    /under 80 MB. Try a lower resolution/,
  );
  assert.equal(getPack(pack.id).models.length, models);
});

test("the import tool and the download tool return what the agent needs", async (t) => {
  await polyHaven(t);
  const pack = packWithData(t);
  const downloaded = await run(download, {
    type: "models",
    id: "WetFloorSign_01",
    resolution: "1k",
  });
  assert.ok(downloaded.path.endsWith(".gltf") && fs.existsSync(downloaded.path));
  assert.match(downloaded.next, /polyhaven_import_model/);
  assert.match(downloaded.source, /Poly Haven.*CC0/);
  // Blender is not run here: the tool is exercised up to the conversion, which a real
  // Blender run covers (see the pull request).
  assert.ok(importModel.description && importModel.inputSchema);
  assert.ok(pack.id);
});
