import fs from "node:fs";
import { CatkitError } from "../shared/errors.ts";

/** The largest GLB a revision may hold. */
export const maxModelBytes = 80 * 1024 * 1024;
/**
 * How deep nodes may hang from each other, and how many vertices and triangle corners a model may
 * draw in all. A small file can ask for far more than it holds: the same part a million times over.
 */
const maxDepth = 1000;
const maxDrawn = 50_000_000;

const jsonChunk = 0x4e4f534a;
const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/**
 * The files a GLB's own text points at, such as a picture or a buffer beside it. Blender
 * reads them from wherever they are, so a model made by someone else could bring a file of
 * yours into an export. Only contents kept inside the GLB count as its own: for Blender a
 * `data:` address without `;base64,` is a file name too.
 */
function outsideFiles(document: unknown): string[] {
  const found: string[] = [];
  const left: unknown[] = [document];
  while (left.length) {
    const value = left.pop();
    if (!value || typeof value !== "object") continue;
    for (const [key, item] of Object.entries(value)) {
      // Extras are notes for people and programs; nothing opens what they name.
      if (key === "extras") continue;
      if (key !== "uri") left.push(item);
      else if (typeof item !== "string" || !/^data:[^,]*;base64,/.test(item))
        found.push(String(item));
    }
  }
  return found;
}

/**
 * Whether the nodes are trees, as glTF asks. Where a node hangs from two others, or from itself,
 * those who walk the tree take ages or never end.
 */
function nodesAreTrees({ nodes, scenes }: any): boolean {
  // By name, as "1" finds the same node as 1.
  const parents = new Map<string, string>();
  for (const [index, node] of list(nodes).entries())
    for (const child of list(node?.children)) {
      if (parents.has(String(child))) return false;
      parents.set(String(child), String(index));
    }
  const depths = new Map<string, number>();
  for (let index = 0; index < list(nodes).length; index++) {
    const above: string[] = [];
    let at: string | undefined = String(index);
    for (; at !== undefined && !depths.has(at); at = parents.get(at))
      if (above.push(at) > maxDepth) return false;
    let depth = at === undefined ? 0 : depths.get(at)!;
    for (const node of above.reverse()) depths.set(node, ++depth);
    if (depth > maxDepth) return false;
  }
  return list(scenes).every(
    (scene) => new Set(list(scene?.nodes).map(String)).size === list(scene?.nodes).length,
  );
}

/** How many vertices and triangle corners the nodes draw, and how many the file leaves as zeros. */
function drawnBy({ nodes, meshes, accessors }: any): number {
  const size = (accessor: any) => Math.max(0, Number(accessor?.count) || 0);
  const ofMesh = list(meshes).map((mesh) =>
    list(mesh?.primitives).reduce(
      (sum, primitive) =>
        sum +
        size(accessors?.[primitive?.attributes?.POSITION]) +
        size(accessors?.[primitive?.indices]),
      0,
    ),
  );
  const drawn = list(nodes).reduce((sum, node) => sum + (ofMesh[node?.mesh] ?? 0), 0);
  return list(accessors).reduce(
    (sum, accessor) => sum + (accessor?.bufferView === undefined ? size(accessor) : 0),
    drawn,
  );
}

function checkDocument(document: unknown, name: string): void {
  const files = outsideFiles(document);
  if (files.length)
    throw new CatkitError(
      "bad_input",
      `${name} points at files outside itself: ${files
        .slice(0, 3)
        .map((file) => file.slice(0, 200))
        .join(", ")}.`,
      "Export it again with its textures and buffers embedded.",
    );
  if (!nodesAreTrees(document))
    throw new CatkitError(
      "bad_input",
      `${name} can't be opened: its parts hang from more than one part, from themselves, or more than ${maxDepth} deep.`,
      "Export it again from the program it was made in.",
    );
  if (drawnBy(document) > maxDrawn)
    throw new CatkitError(
      "bad_input",
      `${name} draws more than ${maxDrawn / 1e6} million vertices and triangle corners.`,
      "Simplify it, or split it into several models.",
    );
}

const isGlb = (head: Uint8Array) => Buffer.from(head).toString("latin1") === "glTF";

/**
 * Every glTF text in a file that a program could go by. Blender takes a GLB's first chunk and
 * the window its last JSON one, and both read a file without a GLB's header as text. One that
 * doesn't parse is null. Read from disk, the geometry is left where it is.
 */
function textsOf(size: number, read: (from: number, length: number) => Uint8Array): unknown[] {
  const places: [from: number, length: number][] = [];
  if (!isGlb(read(0, Math.min(4, size)))) places.push([0, size]);
  else
    for (let at = 12; at + 8 <= size;) {
      const header = Buffer.from(read(at, 8));
      const length = header.readUInt32LE(0);
      if (at + 8 + length > size) break;
      if (at === 12 || header.readUInt32LE(4) === jsonChunk) places.push([at + 8, length]);
      at += 8 + length;
    }
  return places.map(([from, length]) => {
    try {
      // Drops the mark some programs put before text, as the window does.
      const text: unknown = JSON.parse(new TextDecoder().decode(read(from, length)));
      return text && typeof text === "object" ? text : null;
    } catch {
      return null;
    }
  });
}

/** Refuses a GLB that isn't safe to open, or that can't be read to find out. */
export function requireWholeGlb(bytes: Uint8Array, name: string): void {
  const texts = textsOf(bytes.length, (from, length) => bytes.subarray(from, from + length));
  // Godot reads text that isn't quite JSON, so one good text doesn't vouch for a bad one.
  if (!isGlb(bytes.subarray(0, 4)) || !texts.length || texts.includes(null))
    throw new CatkitError("bad_input", `${name} is damaged or isn't a GLB.`);
  for (const text of texts) checkDocument(text, name);
}

/** Refuses a model on disk that isn't safe to open. A damaged one passes, as nothing opens that. */
export function checkModelFile(path: string, name: string): void {
  const file = fs.openSync(path, "r");
  try {
    const { size } = fs.fstatSync(file);
    if (size > maxModelBytes) throw new CatkitError("bad_input", `${name} must be under 80 MB.`);
    const texts = textsOf(size, (from, length) => {
      const bytes = Buffer.alloc(length);
      fs.readSync(file, bytes, 0, length, from);
      return bytes;
    });
    for (const text of texts) if (text) checkDocument(text, name);
  } finally {
    fs.closeSync(file);
  }
}
