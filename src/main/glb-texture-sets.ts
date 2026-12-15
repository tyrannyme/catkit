import { parseGlb, writeGlb } from "../shared/glb.ts";

type Attributes = Record<string, number>;
interface TextureInfo {
  index?: number;
  texCoord?: number;
  extensions?: { KHR_texture_transform?: { texCoord?: number } };
}
interface Primitive {
  attributes: Attributes;
  targets?: Attributes[];
  material?: number;
  indices?: number;
  extensions?: unknown;
}
interface Accessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  sparse?: { indices: { bufferView: number }; values: { bufferView: number } };
}
interface View {
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}
interface Glb {
  extensionsUsed?: string[];
  materials?: unknown[];
  meshes?: Array<{ primitives: Primitive[] }>;
  accessors?: Accessor[];
  bufferViews?: View[];
  buffers?: Array<{ uri?: string; byteLength: number }>;
  images?: Array<{ bufferView?: number }>;
  skins?: Array<{ inverseBindMatrices?: number }>;
  animations?: Array<{ samplers?: Array<{ input: number; output: number }> }>;
}

/** Extensions that name no accessor and no buffer view, and give a primitive no second material. */
const understood =
  /^(?:KHR_(?:materials_(?!variants)|texture_|lights_)|EXT_texture_(?:webp|avif)$|OMI_physics_)/;
const setOf = (name: string) => Number(/^TEXCOORD_(\d+)$/.exec(name)?.[1] ?? NaN);
const setsOf = (attributes: Attributes) =>
  Object.keys(attributes)
    .map(setOf)
    .filter((set) => !Number.isNaN(set))
    .sort((a, b) => a - b);

/** Every texture a material names, in its extensions too. */
function texturesOf(value: unknown): TextureInfo[] {
  if (!value || typeof value !== "object") return [];
  const own = typeof (value as TextureInfo).index === "number" ? [value as TextureInfo] : [];
  return [
    ...own,
    ...Object.entries(value).flatMap(([key, item]) => (key === "extras" ? [] : texturesOf(item))),
  ];
}

/** The same attributes with their texture sets under other numbers; one without a number goes. */
function renumbered(attributes: Attributes, places: Map<number, number>): Attributes {
  const sets = Object.entries(attributes).flatMap(([name, accessor]) => {
    const place = places.get(setOf(name));
    return place === undefined ? [] : [[place, accessor] as const];
  });
  return Object.fromEntries([
    ...Object.entries(attributes).filter(([name]) => Number.isNaN(setOf(name))),
    ...sets.sort(([a], [b]) => a - b).map(([place, accessor]) => [`TEXCOORD_${place}`, accessor]),
  ]);
}

/**
 * The GLB with the texture coordinates its materials read first, from TEXCOORD_0 on, where
 * engines and their shaders look for them. A set nothing reads stays behind those, such as one
 * for baked light, unless it is empty: with every corner at one point it holds nothing, so its
 * data leaves the file.
 *
 * A palette's UV map is a mesh's second in Blender, because Blender writes a material out twice
 * when its map has another place on another mesh, and an empty first one stands before it.
 * A GLB that is in order comes back as it is, and so does one with extensions that could hide
 * another use of the data.
 */
export function orderTextureSets(bytes: Uint8Array): Uint8Array {
  const { document, binary } = parseGlb(bytes) as { document: Glb; binary?: Uint8Array };
  const { accessors = [], bufferViews = [], buffers = [], materials = [], meshes = [] } = document;
  if (!binary || buffers.length !== 1 || buffers[0]!.uri !== undefined) return bytes;
  if (!(document.extensionsUsed ?? []).every((name) => understood.test(name))) return bytes;

  const data = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
  const empty = (index: number): boolean => {
    const { bufferView, byteOffset = 0, componentType, count, type, sparse } = accessors[index]!;
    const view = bufferViews[bufferView ?? -1];
    if (!view || sparse || componentType !== 5126 || type !== "VEC2") return false;
    const at = (corner: number, axis: number) =>
      data.getFloat32(
        (view.byteOffset ?? 0) + byteOffset + corner * (view.byteStride ?? 8) + axis * 4,
        true,
      );
    for (let corner = 1; corner < count; corner += 1)
      if (at(corner, 0) !== at(0, 0) || at(corner, 1) !== at(0, 1)) return false;
    return true;
  };

  const primitives = meshes.flatMap((mesh) => mesh.primitives);
  const dropped = new Set<number>();
  let changed = false;
  for (const material of [undefined, ...materials.keys()]) {
    const textures = material === undefined ? [] : texturesOf(materials[material]);
    const read = [
      ...new Set(
        textures.flatMap(({ texCoord = 0, extensions }) => [
          texCoord,
          extensions?.KHR_texture_transform?.texCoord ?? texCoord,
        ]),
      ),
    ].sort((a, b) => a - b);
    const drawn = primitives.filter((primitive) => primitive.material === material);
    // Its textures can't be told another number if one primitive has nothing under the old one.
    if (drawn.some(({ attributes }) => read.some((set) => !(`TEXCOORD_${set}` in attributes))))
      continue;
    const first = new Map(read.map((set, place) => [set, place]));
    for (const primitive of drawn) {
      const { attributes, targets = [] } = primitive;
      const places = new Map(first);
      for (const set of setsOf(attributes)) {
        if (places.has(set)) continue;
        const name = `TEXCOORD_${set}`;
        if (!targets.some((target) => name in target) && empty(attributes[name]!))
          dropped.add(attributes[name]!);
        else places.set(set, places.size);
      }
      if (setsOf(attributes).every((set) => places.get(set) === set)) continue;
      changed = true;
      primitive.attributes = renumbered(attributes, places);
      if (primitive.targets)
        primitive.targets = targets.map((target) => renumbered(target, places));
    }
    for (const info of textures) {
      const transform = info.extensions?.KHR_texture_transform;
      const place = first.get(info.texCoord ?? 0)!;
      if (place) info.texCoord = place;
      else delete info.texCoord;
      if (transform?.texCoord !== undefined) transform.texCoord = first.get(transform.texCoord)!;
    }
  }
  if (!changed) return bytes;

  // Take out the data of the empty sets, and move every index after it up.
  type Holder = Record<string, number>;
  const uses: Array<[Holder, string]> = [];
  const use = (holder: object | undefined, ...keys: string[]) => {
    for (const key of keys)
      if (typeof (holder as Holder | undefined)?.[key] === "number")
        uses.push([holder as Holder, key]);
  };
  const reindex = <T>(list: T[], gone: (index: number) => boolean): T[] => {
    const places = new Map<number, number>();
    for (const index of list.keys()) if (!gone(index)) places.set(index, places.size);
    for (const [holder, key] of uses.splice(0)) holder[key] = places.get(holder[key]!)!;
    return list.filter((_, index) => places.has(index));
  };
  for (const primitive of primitives) {
    use(primitive, "indices");
    for (const item of [primitive.attributes, ...(primitive.targets ?? [])])
      use(item, ...Object.keys(item));
  }
  for (const skin of document.skins ?? []) use(skin, "inverseBindMatrices");
  for (const { samplers = [] } of document.animations ?? [])
    for (const sampler of samplers) use(sampler, "input", "output");
  const used = new Set(uses.map(([holder, key]) => holder[key]));
  const unused = (index: number) => dropped.has(index) && !used.has(index);
  const left = new Set(
    accessors.flatMap(({ bufferView }, index) => (unused(index) ? [bufferView] : [])),
  );
  document.accessors = reindex(accessors, unused);

  for (const accessor of document.accessors) {
    use(accessor, "bufferView");
    use(accessor.sparse?.indices, "bufferView");
    use(accessor.sparse?.values, "bufferView");
  }
  for (const image of document.images ?? []) use(image, "bufferView");
  for (const [holder, key] of uses) left.delete(holder[key]);
  const gone = [...left].map((index) => bufferViews[index!]!);
  document.bufferViews = reindex(bufferViews, (index) => left.has(index));

  // Cut whole words only, so that everything after a cut stays as aligned as it was.
  const start = (view: View) => view.byteOffset ?? 0;
  const end = (view: View) => start(view) + view.byteLength;
  const cuts = gone.flatMap((view) => {
    const from = Math.ceil(start(view) / 4) * 4;
    const next = Math.min(
      binary.length,
      ...document.bufferViews!.filter((other) => end(other) > from).map(start),
    );
    const to = Math.min(Math.ceil(end(view) / 4), Math.floor(next / 4)) * 4;
    return to > from ? [{ from, to }] : [];
  });
  const before = (at: number) =>
    cuts.reduce((sum, { from, to }) => sum + (from < at ? to - from : 0), 0);
  for (const view of document.bufferViews) view.byteOffset = start(view) - before(start(view));
  const whole = new Uint8Array(binary.length - before(Infinity));
  let at = 0;
  let read = 0;
  for (const { from, to } of [
    ...cuts.sort((a, b) => a.from - b.from),
    { from: binary.length, to: 0 },
  ]) {
    whole.set(binary.subarray(read, from), at);
    at += from - read;
    read = to;
  }
  document.buffers = [{ ...buffers[0]!, byteLength: whole.length }];
  return writeGlb(document, whole);
}
