import { createHash } from "node:crypto";
import type { ModelCollision } from "../shared/collision.ts";
import { accessorView, type GlbDocument } from "../shared/glb-complexity.ts";
import { parseGlb, writeGlb } from "../shared/glb.ts";
import { addGlbCollision } from "./glb-collision.ts";
import { mergeGlbParts } from "./glb-parts.ts";
import { orderTextureSets } from "./glb-texture-sets.ts";

type Attributes = Record<string, number>;
type Primitive = { attributes: Attributes; targets?: Attributes[]; indices?: number };
type Accessor = NonNullable<GlbDocument["accessors"]>[number];
type Channel = { sampler: number; target: { node: number; path: string } };
type Animation = {
  channels: Channel[];
  samplers: { input: number; output: number; interpolation?: string }[];
};
type Model = Omit<GlbDocument, "meshes"> & {
  asset: { generator?: string };
  buffers: { byteLength: number; uri?: string }[];
  extensionsUsed?: string[];
  meshes: { primitives: Primitive[] }[];
  animations?: Animation[];
};
type View = NonNullable<ReturnType<typeof accessorView>>;

/** A decimal in the manifest only has to round back to the binary32 value. */
function shortest(value: number) {
  const exact = Math.fround(value);
  for (let digits = 1; digits <= 9; digits++) {
    const decimal = Number(exact.toPrecision(digits));
    if (Math.fround(decimal) === exact) return decimal;
  }
  return exact;
}

function trimClips(doc: Model, read: Read, copy: (index: number) => number) {
  const animations = doc.animations ?? [];
  // Merging CatKit's joints rounds the rest transform to six decimals. The keys
  // still carry the noise of turning into the part's coordinate system.
  const merged =
    !doc.skins?.length &&
    doc.nodes?.some((node) => (node as { extras?: { catkit_rig?: boolean } }).extras?.catkit_rig);
  const moving = new Set<string>();
  const held = new Map<string, number[]>();
  const key = ({ target }: Channel) => target.node + "/" + target.path;
  for (const { channels, samplers } of animations) {
    for (const channel of channels) {
      const { node, path } = channel.target;
      const part = doc.nodes![node]!;
      const rest =
        path === "translation"
          ? (part.translation ?? [0, 0, 0])
          : path === "scale"
            ? (part.scale ?? [1, 1, 1])
            : path === "rotation"
              ? (part.rotation ?? [0, 0, 0, 1])
              : undefined;
      const sampler = samplers[channel.sampler]!;
      // Equal spline keys can still move between keys. Keep morph weights too.
      if (!rest || sampler.interpolation === "CUBICSPLINE") {
        moving.add(key(channel));
        continue;
      }
      const output = read(sampler.output);
      const pose = rest.map((_, axis) => output.read(0, axis));
      const previous = held.get(key(channel));
      const atRest = rest.every((value, axis) => {
        const first = pose[axis]!;
        if (previous && previous[axis] !== first) return false;
        if (Math.fround(value) !== first && (!merged || Math.abs(value - first) >= 1e-7))
          return false;
        for (let i = 1; i < output.count; i++) if (output.read(i, axis) !== first) return false;
        return true;
      });
      if (!atRest) moving.add(key(channel));
      else held.set(key(channel), pose);
    }
  }
  // Blending from another clip needs even the keys that put a moving part back at rest.
  for (const clip of animations) {
    const kept = new Set(clip.channels.filter((channel) => moving.has(key(channel))));
    // Preserve the clip's time range and at least one channel, even for a held pose.
    let start = Infinity,
      end = -Infinity;
    let earliest = clip.channels[0]!,
      latest = earliest;
    for (const channel of [...kept, ...clip.channels]) {
      const input = read(clip.samplers[channel.sampler]!.input);
      const first = input.read(0, 0),
        last = input.read(input.count - 1, 0);
      if (first < start) {
        earliest = channel;
        start = first;
      }
      if (last > end) {
        latest = channel;
        end = last;
      }
    }
    kept.add(earliest);
    kept.add(latest);
    clip.channels = clip.channels.filter((channel) => kept.has(channel));
    const distinct = new Map<string, number>();
    const samplers: Animation["samplers"] = [];
    for (const channel of clip.channels) {
      const sampler = { ...clip.samplers[channel.sampler]! };
      sampler.input = copy(sampler.input);
      sampler.output = copy(sampler.output);
      if (sampler.interpolation === "LINEAR") delete sampler.interpolation;
      const id = JSON.stringify(sampler);
      if (!distinct.has(id)) distinct.set(id, samplers.push(sampler) - 1);
      channel.sampler = distinct.get(id)!;
    }
    clip.samplers = samplers;
  }
}

type Transform = { translation?: number[]; rotation?: number[]; scale?: number[] };
const defaults = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

/**
 * Engines read node transforms and material factors as binary32, like the
 * binary data, so the shortest decimal that rounds back loses nothing. A
 * transform equal to the default says nothing an importer doesn't assume.
 */
function shortenNumbers(doc: Model) {
  for (const node of (doc.nodes ?? []) as Transform[])
    for (const key of ["translation", "rotation", "scale"] as const) {
      const value = node[key]?.map(shortest);
      if (!value || value.every((v, axis) => v === defaults[key][axis])) delete node[key];
      else node[key] = value;
    }
  const shorten = (value: unknown): unknown =>
    typeof value === "number"
      ? shortest(value)
      : Array.isArray(value)
        ? value.map(shorten)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value).map(([key, item]) => [
                key,
                key === "extras" ? item : shorten(item),
              ]),
            )
          : value;
  if (doc.materials) doc.materials = doc.materials.map(shorten) as typeof doc.materials;
}

const align = (size: number) => Math.ceil(size / 4) * 4;

/** Separate streams for indices, vertex attributes of each stride, and non-mesh data. */
type Usage = 34962 | 34963 | "skin" | "animation";
function writer() {
  const accessors: Accessor[] = [];
  const streams: {
    usage: Usage;
    view: { buffer: number; byteLength: number; byteStride?: number; target?: number };
    chunks: Uint8Array[];
  }[] = [];
  const seen = new Map<string, number>();
  function append(data: Uint8Array, usage: Usage, byteStride?: number) {
    let bufferView = streams.findIndex(
      ({ view, usage: kind }) => kind === usage && view.byteStride === byteStride,
    );
    if (bufferView < 0) {
      bufferView = streams.length;
      streams.push({
        usage,
        view: {
          buffer: 0,
          byteLength: 0,
          ...(typeof usage === "number" && { target: usage }),
          ...(byteStride && { byteStride }),
        },
        chunks: [],
      });
    }
    const { view, chunks } = streams[bufferView]!;
    const byteOffset = view.byteLength;
    chunks.push(data);
    view.byteLength += align(data.length);
    return { bufferView, ...(byteOffset && { byteOffset }) };
  }
  function add(info: Accessor, data: Uint8Array, usage: Usage, stride?: number) {
    if (info.componentType === 5126) {
      if (info.min) info.min = info.min.map(shortest);
      if (info.max) info.max = info.max.map(shortest);
    }
    const hash = createHash("sha256").update(data).digest("base64");
    const key = JSON.stringify([usage, info, hash]);
    const known = seen.get(key);
    if (known !== undefined) return known;
    seen.set(key, accessors.length);
    return accessors.push({ ...info, ...append(data, usage, stride) }) - 1;
  }
  function finish(doc: Model, binary: Uint8Array) {
    const output: Uint8Array[] = [];
    let length = 0;
    const views = streams.map(({ view, chunks }) => {
      const byteOffset = length;
      output.push(...chunks);
      length += view.byteLength;
      return { ...view, ...(byteOffset && { byteOffset }) };
    });
    for (const image of doc.images ?? []) {
      if (image.bufferView === undefined) continue;
      const view = doc.bufferViews![image.bufferView]!;
      const start = view.byteOffset ?? 0;
      image.bufferView = views.length;
      views.push({ buffer: 0, byteOffset: length, byteLength: view.byteLength! });
      output.push(binary.subarray(start, start + view.byteLength!));
      length += align(view.byteLength!);
    }
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const chunk of output) {
      bytes.set(chunk, at);
      at += align(chunk.length);
    }
    doc.buffers[0]!.byteLength = length;
    doc.bufferViews = views;
    doc.accessors = accessors;
    return writeGlb(doc, bytes);
  }
  return { add, finish };
}

type Source = View & { info: Accessor };
type Read = (index: number) => Source;
type Add = ReturnType<typeof writer>["add"];

function writeIndices(indices: Uint32Array, max: number, add: Add) {
  // The largest value of each unsigned type is reserved for primitive restart.
  const values =
    max < 255 ? Uint8Array.from(indices) : max < 65535 ? Uint16Array.from(indices) : indices;
  return add(
    {
      type: "SCALAR",
      count: indices.length,
      componentType:
        values.BYTES_PER_ELEMENT === 1 ? 5121 : values.BYTES_PER_ELEMENT === 2 ? 5123 : 5125,
    },
    new Uint8Array(values.buffer),
    34963,
  );
}

/** A vertex includes every attribute and morph delta, so seams stay split. */
function shareVertices(primitives: Primitive[], binary: Buffer, read: Read, add: Add) {
  const columns = (primitive: Primitive) =>
    [primitive.attributes, ...(primitive.targets ?? [])].flatMap((attributes, set) =>
      Object.keys(attributes)
        .sort()
        .map((name) => ({ attributes, set, name, source: read(attributes[name]!) })),
    );
  const groups = Map.groupBy(primitives, (primitive) =>
    JSON.stringify(
      columns(primitive).map(({ set, name, source }) => [
        set,
        name,
        source.info.type,
        source.info.componentType,
        source.info.normalized,
      ]),
    ),
  );
  for (const group of groups.values()) {
    const first = columns(group[0]!);
    const ids = new Map<string, number>();
    const vertices: { sources: Source[]; index: number }[] = [];
    for (const primitive of group) {
      const sources = columns(primitive).map((column) => column.source);
      const original = primitive.indices === undefined ? undefined : read(primitive.indices);
      const indices = new Uint32Array(original?.count ?? sources[0]!.count);
      let max = 0;
      for (let i = 0; i < indices.length; i++) {
        const index = original?.read(i, 0) ?? i;
        let key = "";
        for (const source of sources) {
          if (index >= source.count) throw new Error("Missing vertex.");
          const start = source.start + index * source.stride;
          key += binary.toString("latin1", start, start + source.elementBytes);
        }
        let id = ids.get(key);
        if (id === undefined) {
          id = ids.size;
          ids.set(key, id);
          vertices.push({ sources, index });
        }
        indices[i] = id;
        max = Math.max(max, id);
      }
      primitive.indices = writeIndices(indices, max, add);
    }
    const shared = first.map(({ name, source }, column) => {
      const stride = align(source.elementBytes);
      const data = Buffer.alloc(stride * vertices.length);
      const info = { ...source.info, count: vertices.length };
      if (name === "POSITION" || info.min || info.max) {
        info.min = Array<number>(source.width).fill(Infinity);
        info.max = Array<number>(source.width).fill(-Infinity);
      }
      for (const [row, { sources, index }] of vertices.entries()) {
        const attr = sources[column]!;
        const start = attr.start + index * attr.stride;
        binary.copy(data, row * stride, start, start + attr.elementBytes);
        if (info.min && info.max)
          for (let axis = 0; axis < attr.width; axis++) {
            const value = attr.read(index, axis);
            info.min[axis] = Math.min(info.min[axis]!, value);
            info.max[axis] = Math.max(info.max[axis]!, value);
          }
      }
      return add(info, data, 34962, stride);
    });
    for (const primitive of group)
      columns(primitive).forEach(({ attributes, name }, index) => {
        attributes[name] = shared[index]!;
      });
  }
}

/** Unknown extensions can contain their own accessor and view indices. Leave those files intact. */
export function compactGlb(bytes: Uint8Array): Uint8Array {
  const { document, binary } = parseGlb(bytes);
  const doc = document as Model;
  if (
    !binary ||
    !doc.meshes?.length ||
    doc.buffers?.length !== 1 ||
    doc.buffers[0]?.uri ||
    doc.extensionsUsed?.some(
      (name) =>
        !/^(?:KHR_(?:materials_|texture_|lights_)|EXT_texture_(?:webp|avif)$|OMI_physics_)/.test(
          name,
        ),
    ) ||
    doc.bufferViews?.some((view) => "extras" in view) ||
    doc.accessors?.some((a) => "extras" in a || a.sparse || (a.normalized && (a.min || a.max)))
  )
    return bytes;
  const buffer = Buffer.from(binary.buffer, binary.byteOffset, binary.length);
  const sources = new Map<number, Source>();
  const read: Read = (index) => {
    let source = sources.get(index);
    if (!source) {
      const view = accessorView(doc, binary, index);
      if (!view || view.start < 0 || view.stride < view.elementBytes)
        throw new Error("Unreadable accessor.");
      const info = { ...doc.accessors![index]! };
      delete info.bufferView;
      delete info.byteOffset;
      source = { ...view, info };
      sources.set(index, source);
    }
    return source;
  };
  try {
    const { add, finish } = writer();
    for (const mesh of doc.meshes) shareVertices(mesh.primitives, buffer, read, add);
    const copies = new Map<number, number>();
    function copy(index: number) {
      const known = copies.get(index);
      if (known !== undefined) return known;
      const { info, start, count, stride, elementBytes } = read(index);
      if (stride !== elementBytes) throw new Error("Unexpected byte stride.");
      const next = add(
        info,
        buffer.subarray(start, start + count * stride),
        info.type === "MAT4" ? "skin" : "animation",
      );
      copies.set(index, next);
      return next;
    }
    for (const skin of doc.skins ?? [])
      if (skin.inverseBindMatrices !== undefined)
        skin.inverseBindMatrices = copy(skin.inverseBindMatrices);
    trimClips(doc, read, copy);
    shortenNumbers(doc);
    if (doc.asset?.generator?.startsWith("Khronos glTF Blender I/O ")) delete doc.asset.generator;
    const compact = finish(doc, binary);
    return compact.length < bytes.length ? compact : bytes;
  } catch {
    // Importers may understand data the local accessor reader can't decode.
    return bytes;
  }
}

export function releaseGlb(
  bytes: Uint8Array,
  slug: string,
  collision?: ModelCollision,
  tile = false,
  keepPartNames = false,
) {
  const model = mergeGlbParts(orderTextureSets(bytes), slug, keepPartNames);
  const fitted = addGlbCollision(model, collision, tile);
  return { ...fitted, bytes: compactGlb(fitted.bytes) };
}
