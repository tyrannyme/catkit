import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PolyHavenUse } from "../../src/shared/polyhaven.ts";

/**
 * A small client for Poly Haven's public API (https://api.polyhaven.com): CC0 textures, HDRIs
 * and models. Terms: https://github.com/Poly-Haven/Public-API/blob/master/ToS.md — free for any use,
 * every request carries an identifying User-Agent, and software that shows Poly Haven content
 * must say where it comes from (the tools label every result). Downloads are CC0 and need no
 * credit. Notes and sources are in docs/polyhaven.md.
 */

/** The API origin; tests point CATKIT_POLYHAVEN_API at a local server. */
const api = () => process.env.CATKIT_POLYHAVEN_API ?? "https://api.polyhaven.com";
export const POLYHAVEN_USER_AGENT = "CatKit/1.0 (3D asset studio)";
export const POLYHAVEN_LICENSE = "CC0-1.0";

export type PolyHavenType = "textures" | "hdris" | "models";

export type { PolyHavenUse };

interface ListedAsset {
  name: string;
  type: number;
  categories?: string[];
  category?: string;
  tags?: string[];
  authors?: Record<string, string>;
  /** Textures: width and height of one repeat; models: x, y, z extent. In millimetres. */
  dimensions?: number[];
  polycount?: number;
  max_resolution?: [number, number];
  thumbnail_url?: string;
  download_count?: number;
  description?: string;
}

export interface PolyHavenResult {
  id: string;
  type: PolyHavenType;
  name: string;
  url: string;
  category: string;
  tags: string[];
  authors: string[];
  /** Textures: real-world size of one repeat, in metres. */
  sizeMeters?: [number, number];
  maxResolution?: [number, number];
  /** Models: triangles at full detail, and the extent in metres as width, depth, height (Blender axes). */
  polycount?: number;
  dimensionsMeters?: [number, number, number];
  thumbnailUrl: string;
  license: typeof POLYHAVEN_LICENSE;
  source: string;
}

type FileEntry = { url: string; md5: string; size: number };
type FilesTree = Record<string, Record<string, Record<string, FileEntry>> | undefined>;

/** The folder Poly Haven downloads live in, shared by every pack of this CatKit data folder. */
export function polyHavenRoot(): string {
  if (process.env.CATKIT_POLYHAVEN_DIR) return process.env.CATKIT_POLYHAVEN_DIR;
  const data = process.env.CATKIT_DATA_DIR;
  return data
    ? path.join(path.dirname(data), "polyhaven")
    : path.join(os.homedir(), ".local", "share", "catkit", "polyhaven");
}

// Models have capitals (ArmChair_01).
const idPattern = /^[A-Za-z0-9_]{1,80}$/;
/** Larger maps make GLBs and memory use balloon: an 8k map is about 50 MB, a 16k HDRI hundreds. */
const resolutionPattern = /^[124]k$/;

export function polyHavenId(id: string): string {
  if (!idPattern.test(id)) throw new Error(`"${id}" is not a Poly Haven asset id.`);
  return id;
}

/** `timeout` covers reading the body too, so file downloads get longer than API calls. */
async function request(
  url: string,
  signal?: AbortSignal,
  timeout = 60_000,
  retried = false,
): Promise<Response> {
  const limit = AbortSignal.timeout(timeout);
  const response = await fetch(url, {
    headers: { "User-Agent": POLYHAVEN_USER_AGENT },
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
  });
  if (response.status === 429 && !retried) {
    const wait = Math.min(Number(response.headers.get("retry-after")) || 2, 20);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, wait * 1000);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(signal.reason);
        },
        { once: true },
      );
    });
    return request(url, signal, timeout, true);
  }
  if (!response.ok) throw new Error(`Poly Haven answered ${response.status} for ${url}.`);
  return response;
}

const getJson = async <T>(url: string, signal?: AbortSignal) =>
  (await (await request(url, signal)).json()) as T;

const assetUrl = (id: string) => `https://polyhaven.com/a/${id}`;
const sourceLine = (id: string) =>
  `Poly Haven (polyhaven.com/a/${id}), CC0. Name Poly Haven as the source when showing it.`;

/** The whole list of a type: about 1 MB, so it is kept for a day. */
async function listAssets(
  type: PolyHavenType,
  signal?: AbortSignal,
): Promise<Record<string, ListedAsset>> {
  const file = path.join(polyHavenRoot(), "index", `${type}.json`);
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < 24 * 3600 * 1000)
      return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, ListedAsset>;
  } catch {
    // No fresh copy.
  }
  try {
    const list = await getJson<Record<string, ListedAsset>>(`${api()}/assets?type=${type}`, signal);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(list));
    return list;
  } catch (cause) {
    // A stale list still finds assets; only an empty cache is an error.
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
    throw cause;
  }
}

/** Millimetres to metres, without the float noise the API carries (1499.9997 mm). */
const meters = (millimeters: number) => Math.round(millimeters) / 1000;

function toResult(type: PolyHavenType, id: string, asset: ListedAsset): PolyHavenResult {
  const size = asset.dimensions?.length === 2 ? asset.dimensions : undefined;
  const box = asset.dimensions?.length === 3 ? asset.dimensions : undefined;
  return {
    id,
    type,
    name: asset.name,
    url: assetUrl(id),
    category: asset.category ?? "",
    tags: asset.tags ?? [],
    authors: Object.keys(asset.authors ?? {}),
    ...(type === "textures" && size
      ? { sizeMeters: [meters(size[0]!), meters(size[1]!)] as [number, number] }
      : {}),
    ...(type === "models" && box
      ? { dimensionsMeters: box.map(meters) as [number, number, number] }
      : {}),
    ...(type === "models" && asset.polycount ? { polycount: asset.polycount } : {}),
    ...(asset.max_resolution ? { maxResolution: asset.max_resolution } : {}),
    // The documented example asks for webp; a PNG is what a vision model can read.
    thumbnailUrl: (asset.thumbnail_url ?? `https://cdn.polyhaven.com/asset_img/thumbs/${id}.png`)
      .replace(/&?format=webp/, "")
      .replace("?&", "?")
      .replace(/width=\d+&height=\d+/, "width=384&height=384"),
    license: POLYHAVEN_LICENSE,
    source: sourceLine(id),
  };
}

function keywordRank(words: string[], id: string, asset: ListedAsset): number {
  const name = `${asset.name} ${id}`.toLowerCase();
  const rest = [...(asset.tags ?? []), ...(asset.categories ?? []), asset.category ?? ""]
    .join(" ")
    .toLowerCase();
  let score = 0;
  for (const raw of words) {
    const word = raw.replace(/(es|s)$/, "");
    if (name.includes(word)) score += 3;
    else if (rest.includes(word)) score += 1;
    else return 0;
  }
  return score;
}

/**
 * Search the list by keyword, ranked by Poly Haven's own semantic search when it answers.
 * `category` keeps assets whose category path or tags contain it.
 */
export async function searchPolyHaven(options: {
  type: PolyHavenType;
  query?: string;
  category?: string;
  limit?: number;
  signal?: AbortSignal;
}): Promise<{ total: number; results: PolyHavenResult[] }> {
  const { type, signal } = options;
  const query = (options.query ?? "").trim().toLowerCase();
  const category = options.category?.trim().toLowerCase();
  const limit = options.limit ?? 8;
  const list = await listAssets(type, signal);
  const wanted = (id: string) => {
    const asset = list[id];
    if (!asset) return false;
    if (!category) return true;
    return [asset.category ?? "", ...(asset.categories ?? [])].some((item) =>
      item.toLowerCase().includes(category),
    );
  };
  let ids: string[];
  if (!query) {
    ids = Object.keys(list)
      .filter(wanted)
      .sort((a, b) => (list[b]!.download_count ?? 0) - (list[a]!.download_count ?? 0));
  } else {
    const ranked = await getJson<{ results: Array<{ slug: string }> }>(
      `${api()}/search?q=${encodeURIComponent(query)}&t=${type}`,
      signal,
    )
      .then((answer) => answer.results.map((item) => item.slug))
      .catch(() => null);
    if (ranked) ids = ranked.filter(wanted);
    else {
      const words = query.split(/\s+/);
      ids = Object.keys(list)
        .map((id) => [id, keywordRank(words, id, list[id]!)] as const)
        .filter(([id, score]) => score > 0 && wanted(id))
        .sort((a, b) => b[1] - a[1])
        .map(([id]) => id);
    }
  }
  return {
    total: ids.length,
    results: ids.slice(0, limit).map((id) => toResult(type, id, list[id]!)),
  };
}

/** A thumbnail's bytes, for the agent to look at. */
export async function polyHavenThumbnail(
  result: PolyHavenResult,
  signal?: AbortSignal,
): Promise<{ base64: string; mediaType: string }> {
  const response = await request(result.thumbnailUrl, signal);
  return {
    base64: Buffer.from(await response.arrayBuffer()).toString("base64"),
    mediaType: response.headers.get("content-type")?.split(";")[0] ?? "image/png",
  };
}

/** Fetches a file once: checks the size and md5 Poly Haven lists, then moves it into place. */
async function download(entry: FileEntry, target: string, signal?: AbortSignal): Promise<void> {
  const { hostname, protocol } = new URL(entry.url);
  const official = protocol === "https:" && /(^|\.)polyhaven\.(org|com)$/.test(hostname);
  if (!official && !(process.env.CATKIT_POLYHAVEN_API && entry.url.startsWith(api())))
    throw new Error(`Refusing to download from ${hostname}.`);
  const bytes = Buffer.from(await (await request(entry.url, signal, 600_000)).arrayBuffer());
  if (bytes.length !== entry.size) throw new Error(`${path.basename(target)} downloaded short.`);
  if (crypto.createHash("md5").update(bytes).digest("hex") !== entry.md5)
    throw new Error(`${path.basename(target)} failed its checksum.`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const partial = `${target}.part`;
  fs.writeFileSync(partial, bytes);
  fs.renameSync(partial, target);
}

function pickResolution(tree: FilesTree, maps: string[], wanted: string): string {
  if (!resolutionPattern.test(wanted)) throw new Error('Resolution is like "1k", "2k" or "4k".');
  const available = (map: string) => Object.keys(tree[map] ?? {});
  const common = available(maps[0]!).filter((resolution) =>
    maps.every((map) => available(map).includes(resolution)),
  );
  if (!common.includes(wanted))
    throw new Error(
      `${wanted} is not available for this asset. Available: ${common.sort((a, b) => parseInt(a) - parseInt(b)).join(", ")}.`,
    );
  return wanted;
}

const fileFor = (tree: FilesTree, map: string, resolution: string, formats: string[]) => {
  const files = tree[map]?.[resolution];
  const format = formats.find((item) => files?.[item]);
  return format ? { format, entry: files![format]! } : undefined;
};

/** What a texture folder keeps beside its maps. Blender's helper reads it too. */
export interface DownloadedTexture extends PolyHavenUse {
  type: "textures";
  folder: string;
  sizeMeters: [number, number] | null;
  /** Map name to file name inside the folder: Diffuse, normal, arm or rough/ao/metal. */
  maps: Record<string, string>;
  /** "gl" when the normal map is OpenGL (glTF's convention), "dx" when only DirectX exists. */
  normalFormat: "gl" | "dx";
  downloadedAt: string;
}

export interface DownloadedHdri extends PolyHavenUse {
  type: "hdris";
  /** Absolute path of the equirectangular image. */
  path: string;
  format: "hdr" | "exr";
  bytes: number;
  category: string;
  tags: string[];
  downloadedAt: string;
}

async function info(id: string, signal?: AbortSignal) {
  return getJson<ListedAsset>(`${api()}/info/${id}`, signal);
}

const authorsOf = (asset: ListedAsset) => Object.keys(asset.authors ?? {});

/** Written last and atomically, so a folder with asset.json is a complete download. */
function writeMeta(folder: string, meta: object): void {
  const file = path.join(folder, "asset.json");
  fs.writeFileSync(`${file}.part`, JSON.stringify(meta, null, 2));
  fs.renameSync(`${file}.part`, file);
}

function readMeta<T>(folder: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, "asset.json"), "utf8")) as T;
  } catch {
    return undefined;
  }
}

/**
 * Downloads the maps a Principled material needs: colour, a normal map, and the packed
 * AO/roughness/metal ("arm") map, or those three separately when there is none. Returns at
 * once when this resolution is already cached.
 */
export async function downloadPolyHavenTexture(
  rawId: string,
  resolution = "1k",
  signal?: AbortSignal,
): Promise<DownloadedTexture & { cached: boolean }> {
  const id = polyHavenId(rawId);
  if (!resolutionPattern.test(resolution))
    throw new Error('Resolution is like "1k", "2k" or "4k".');
  const folder = path.join(polyHavenRoot(), "textures", id, resolution);
  const cached = readMeta<DownloadedTexture>(folder);
  if (cached && Object.values(cached.maps).every((name) => fs.existsSync(path.join(folder, name))))
    return { ...cached, folder, cached: true };

  const [asset, tree] = await Promise.all([
    info(id, signal),
    getJson<FilesTree>(`${api()}/files/${id}`, signal),
  ]);
  if (asset.type !== 1) throw new Error(`${id} is not a texture.`);
  const normalMap = tree.nor_gl ? "nor_gl" : "nor_dx";
  const packed = Boolean(tree.arm);
  const needed = [
    "Diffuse",
    normalMap,
    ...(packed ? ["arm"] : ["Rough", ...(tree.AO ? ["AO"] : []), ...(tree.Metal ? ["Metal"] : [])]),
  ];
  for (const map of needed) if (!tree[map]) throw new Error(`${id} has no ${map} map.`);
  pickResolution(tree, needed, resolution);

  const maps: Record<string, string> = {};
  for (const map of needed) {
    const file = fileFor(tree, map, resolution, ["jpg", "png"]);
    if (!file) throw new Error(`${id} has no jpg or png ${map} at ${resolution}.`);
    const key =
      map === "nor_gl" || map === "nor_dx"
        ? "normal"
        : map === "Diffuse"
          ? "diffuse"
          : map.toLowerCase();
    const name = `${key}.${file.format}`;
    await download(file.entry, path.join(folder, name), signal);
    maps[key] = name;
  }
  const meta: DownloadedTexture = {
    id,
    name: asset.name,
    type: "textures",
    url: assetUrl(id),
    authors: authorsOf(asset),
    license: POLYHAVEN_LICENSE,
    resolution,
    folder,
    sizeMeters: asset.dimensions
      ? [meters(asset.dimensions[0]!), meters(asset.dimensions[1]!)]
      : null,
    maps,
    normalFormat: normalMap === "nor_gl" ? "gl" : "dx",
    downloadedAt: new Date().toISOString(),
  };
  writeMeta(folder, meta);
  return { ...meta, cached: false };
}

/** Downloads an HDRI as .hdr (Radiance, what Three.js's RGBELoader reads), or .exr if only that exists. */
export async function downloadPolyHavenHdri(
  rawId: string,
  resolution = "1k",
  signal?: AbortSignal,
): Promise<DownloadedHdri & { cached: boolean }> {
  const id = polyHavenId(rawId);
  if (!resolutionPattern.test(resolution))
    throw new Error('Resolution is like "1k", "2k" or "4k".');
  const folder = path.join(polyHavenRoot(), "hdris", id, resolution);
  const cached = readMeta<DownloadedHdri>(folder);
  if (cached && fs.existsSync(cached.path)) return { ...cached, cached: true };

  const [asset, tree] = await Promise.all([
    info(id, signal),
    getJson<FilesTree>(`${api()}/files/${id}`, signal),
  ]);
  if (asset.type !== 0) throw new Error(`${id} is not an HDRI.`);
  pickResolution(tree, ["hdri"], resolution);
  const file = fileFor(tree, "hdri", resolution, ["hdr", "exr"])!;
  const target = path.join(folder, `${id}_${resolution}.${file.format}`);
  await download(file.entry, target, signal);
  const meta: DownloadedHdri = {
    id,
    name: asset.name,
    type: "hdris",
    url: assetUrl(id),
    authors: authorsOf(asset),
    license: POLYHAVEN_LICENSE,
    resolution,
    path: target,
    format: file.format as "hdr" | "exr",
    bytes: file.entry.size,
    category: asset.category ?? "",
    tags: asset.tags ?? [],
    downloadedAt: new Date().toISOString(),
  };
  writeMeta(folder, meta);
  return { ...meta, cached: false };
}

export interface DownloadedModel extends PolyHavenUse {
  type: "models";
  folder: string;
  /** Absolute path of the .gltf; its .bin and textures sit beside it, as its uris say. */
  path: string;
  /** Every file in the folder besides asset.json, relative to it. */
  files: string[];
  bytes: number;
  category: string;
  tags: string[];
  /** Triangles at full detail, as Poly Haven lists them. */
  polycount: number | null;
  downloadedAt: string;
}

/** A path from Poly Haven's `include` list, which must stay inside the model's folder. */
function includedFile(folder: string, name: string): string {
  const target = path.resolve(folder, name);
  if (
    !/^[\w.\- /]+$/.test(name) ||
    name.startsWith("/") ||
    path.relative(folder, target).startsWith("..")
  )
    throw new Error(`Poly Haven listed an unexpected file name: ${name}.`);
  return target;
}

/** The most one model's files may add up to; a 1k model is a few MB, a 4k one tens. */
const maxModelBytes = 300 * 1024 * 1024;

/**
 * Downloads a model as glTF with the `.bin` and texture files its `include` list names, into
 * `models/<id>/<resolution>/`. Resolution applies to the textures; the geometry is the same.
 * Returns at once when the folder is already complete.
 */
export async function downloadPolyHavenModel(
  rawId: string,
  resolution = "1k",
  signal?: AbortSignal,
): Promise<DownloadedModel & { cached: boolean }> {
  const id = polyHavenId(rawId);
  if (!resolutionPattern.test(resolution))
    throw new Error('Resolution is like "1k", "2k" or "4k".');
  const folder = path.join(polyHavenRoot(), "models", id, resolution);
  const cached = readMeta<DownloadedModel>(folder);
  if (cached && cached.files.every((name) => fs.existsSync(path.join(folder, name))))
    return { ...cached, folder, path: path.join(folder, path.basename(cached.path)), cached: true };

  const [asset, tree] = await Promise.all([
    info(id, signal),
    getJson<FilesTree>(`${api()}/files/${id}`, signal),
  ]);
  if (asset.type !== 2) throw new Error(`${id} is not a model.`);
  pickResolution(tree, ["gltf"], resolution);
  const listed = tree.gltf?.[resolution]?.gltf as
    | (FileEntry & { include?: Record<string, FileEntry> })
    | undefined;
  if (!listed?.url || !listed.include) throw new Error(`${id} has no glTF at ${resolution}.`);
  const include = Object.entries(listed.include);
  if (!include.some(([name]) => name.endsWith(".bin")))
    throw new Error(`${id}'s glTF lists no .bin file.`);
  const total = listed.size + include.reduce((sum, [, entry]) => sum + entry.size, 0);
  if (total > maxModelBytes)
    throw new Error(
      `${id} at ${resolution} is ${Math.round(total / 1048576)} MB; choose a lower resolution.`,
    );

  const gltfName = path.basename(new URL(listed.url).pathname);
  if (!/^[\w.-]+\.gltf$/.test(gltfName))
    throw new Error(`Poly Haven listed an unexpected file name: ${gltfName}.`);
  await download(listed, path.join(folder, gltfName), signal);
  for (const [name, entry] of include) await download(entry, includedFile(folder, name), signal);
  const meta: DownloadedModel = {
    id,
    name: asset.name,
    type: "models",
    url: assetUrl(id),
    authors: authorsOf(asset),
    license: POLYHAVEN_LICENSE,
    resolution,
    folder,
    path: path.join(folder, gltfName),
    files: [gltfName, ...include.map(([name]) => name)],
    bytes: total,
    category: asset.category ?? "",
    tags: asset.tags ?? [],
    polycount: asset.polycount ?? null,
    downloadedAt: new Date().toISOString(),
  };
  writeMeta(folder, meta);
  return { ...meta, cached: false };
}
