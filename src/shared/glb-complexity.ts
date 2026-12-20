import { parseGlb } from "./glb.ts";

type Primitive = {
  attributes?: Record<string, number> & { POSITION?: number };
  indices?: number;
  material?: number;
  mode?: number;
};
type Mesh = { name?: string; primitives?: Primitive[] };
type Node = {
  name?: string;
  mesh?: number;
  skin?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  extensions?: { EXT_mesh_gpu_instancing?: unknown };
};
type Image = { bufferView?: number; uri?: string; mimeType?: string };
type TextureInfo = {
  index?: number;
  texCoord?: number;
  extensions?: { KHR_texture_transform?: { texCoord?: number; scale?: number[] } };
};
type Material = {
  name?: string;
  alphaMode?: string;
  doubleSided?: boolean;
  pbrMetallicRoughness?: { baseColorTexture?: TextureInfo; metallicRoughnessTexture?: TextureInfo };
  normalTexture?: TextureInfo;
  occlusionTexture?: TextureInfo;
  emissiveTexture?: TextureInfo;
};
export type GlbDocument = {
  scene?: number;
  scenes?: Array<{ name?: string; nodes?: number[] }>;
  nodes?: Node[];
  meshes?: Mesh[];
  skins?: Array<{ joints?: number[]; inverseBindMatrices?: number }>;
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType?: number;
    normalized?: boolean;
    type?: string;
    sparse?: unknown;
    count?: number;
    min?: number[];
    max?: number[];
  }>;
  materials?: Material[];
  textures?: Array<{
    source?: number;
    extensions?: { EXT_texture_webp?: { source?: number } };
  }>;
  images?: Image[];
  bufferViews?: Array<{
    buffer?: number;
    byteOffset?: number;
    byteLength?: number;
    byteStride?: number;
  }>;
};

export type ComplexityPart = {
  name: string;
  triangles: number;
  vertices: number;
};

/** catkit_paint_surface names its materials so; a painted texture is not a palette atlas. */
export const paintedMaterialPrefix = "CatKit paint";
/**
 * catkit_cutout_material names its materials "CatKit cards: <name>". Cards are known by
 * that name, not by cutting out: a PS1 atlas with a hole and a face patch are alpha MASK
 * too, on solid pieces that collide and are checked as any other.
 */
export const cardMaterialPrefix = "CatKit cards";
export const isCardMaterial = (material: { name?: string } | undefined): boolean =>
  material?.name?.startsWith(cardMaterialPrefix) === true;

/**
 * Whether a material's base colour repeats over a surface, such as wood grain or a Poly Haven
 * scan: its UVs are scaled, which an atlas's never are.
 */
const isTiling = ({ pbrMetallicRoughness }: Material): boolean =>
  pbrMetallicRoughness?.baseColorTexture?.extensions?.KHR_texture_transform?.scale?.some(
    (by) => Math.abs(by) !== 1,
  ) ?? false;

export type GlbComplexity = {
  triangles: number;
  exportedVertices: number;
  primitivePasses: number;
  meshInstances: number;
  uniqueMaterials: number;
  /** Used materials without a base colour texture: flat colours rather than the palette atlas. */
  untexturedMaterials: number;
  /** Used materials catkit_paint_surface made: one painted texture instead of the palette atlas. */
  paintedMaterials: number;
  /** Used card materials, from catkit_cutout_material: the cutout cards of foliage or hair. */
  cutoutMaterials: number;
  /** Used materials whose base colour texture repeats over a surface, such as wood grain. */
  tilingMaterials: number;
  /** Different images the other used materials take their base colour from. */
  colorTextures: number;
  images: number;
  embeddedImageBytes: number;
  fileBytes: number;
  parts: ComplexityPart[];
  dimensions?: [number, number, number];
  /** Bounds of the vertices themselves, so rotated parts do not inflate them. */
  bounds?: { min: [number, number, number]; max: [number, number, number] };
  warnings: string[];
};

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function multiply(a: number[], b: number[]): number[] {
  const result = Array.from({ length: 16 }, () => 0);
  for (let column = 0; column < 4; column++)
    for (let row = 0; row < 4; row++)
      result[column * 4 + row] = [0, 1, 2, 3].reduce(
        (sum, k) => sum + a[k * 4 + row]! * b[column * 4 + k]!,
        0,
      );
  return result;
}

export function localMatrix(node: Node): number[] {
  if (node.matrix?.length === 16 && node.matrix.every(Number.isFinite)) return node.matrix;
  const [x, y, z, w] = node.rotation?.length === 4 ? node.rotation : [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale?.length === 3 ? node.scale : [1, 1, 1];
  const [tx, ty, tz] = node.translation?.length === 3 ? node.translation : [0, 0, 0];
  return [
    (1 - 2 * (y! * y! + z! * z!)) * sx!,
    2 * (x! * y! + z! * w!) * sx!,
    2 * (x! * z! - y! * w!) * sx!,
    0,
    2 * (x! * y! - z! * w!) * sy!,
    (1 - 2 * (x! * x! + z! * z!)) * sy!,
    2 * (y! * z! + x! * w!) * sy!,
    0,
    2 * (x! * z! + y! * w!) * sz!,
    2 * (y! * z! - x! * w!) * sz!,
    (1 - 2 * (x! * x! + y! * y!)) * sz!,
    0,
    tx!,
    ty!,
    tz!,
    1,
  ];
}

function validIndex(value: number | undefined, length: number): value is number {
  return Number.isInteger(value) && value !== undefined && value >= 0 && value < length;
}

function accessorCount(document: GlbDocument, index: number | undefined): number {
  if (!validIndex(index, document.accessors?.length ?? 0)) return 0;
  const count = document.accessors![index]!.count;
  return Number.isSafeInteger(count) && count! >= 0 ? count! : 0;
}

function triangleCount(mode: number | undefined, elements: number): number {
  switch (mode ?? 4) {
    case 4:
      return Math.floor(elements / 3);
    case 5:
    case 6:
      return Math.max(0, elements - 2);
    default:
      return 0;
  }
}

function missingTextureCoordinates(primitive: Primitive, material: Material | undefined): boolean {
  if (!material) return false;
  const textureInfos = [
    material.pbrMetallicRoughness?.baseColorTexture,
    material.pbrMetallicRoughness?.metallicRoughnessTexture,
    material.normalTexture,
    material.occlusionTexture,
    material.emissiveTexture,
  ];
  return textureInfos.some(
    (info) =>
      info?.index !== undefined &&
      primitive.attributes?.[
        `TEXCOORD_${info.extensions?.KHR_texture_transform?.texCoord ?? info.texCoord ?? 0}`
      ] === undefined,
  );
}

/** The image a texture shows; textures that differ only in their sampler share one. */
function imageOf(document: GlbDocument, texture = -1): number | string {
  const { source, extensions } = document.textures?.[texture] ?? {};
  return extensions?.EXT_texture_webp?.source ?? source ?? `texture ${texture}`;
}

/** Visits float VEC3 positions in the GLB binary chunk. Returns false for other encodings. */
export function forEachPosition(
  document: GlbDocument,
  binary: Uint8Array | undefined,
  index: number | undefined,
  visit: (point: number[]) => void,
): boolean {
  if (!binary || !validIndex(index, document.accessors?.length ?? 0)) return false;
  const accessor = document.accessors![index]!;
  if (
    accessor.componentType !== 5126 ||
    accessor.type !== "VEC3" ||
    accessor.sparse ||
    !validIndex(accessor.bufferView, document.bufferViews?.length ?? 0)
  )
    return false;
  const view = document.bufferViews![accessor.bufferView]!;
  const stride = view.byteStride ?? 12;
  const viewStart = view.byteOffset ?? 0;
  const viewEnd = viewStart + (view.byteLength ?? 0);
  const start = viewStart + (accessor.byteOffset ?? 0);
  const count = accessor.count ?? 0;
  if (
    (view.buffer ?? 0) !== 0 ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    stride < 12 ||
    viewEnd > binary.length ||
    start + (count - 1) * stride + 12 > viewEnd
  )
    return false;
  const data = new DataView(binary.buffer, binary.byteOffset + start);
  for (let vertex = 0; vertex < count; vertex++)
    visit([0, 4, 8].map((offset) => data.getFloat32(vertex * stride + offset, true)));
  return true;
}

const componentBytes: Record<number, number> = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};
const typeWidths: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

type AccessorView = {
  count: number;
  width: number;
  start: number;
  stride: number;
  elementBytes: number;
  /** One component of one element, read straight from the binary chunk. */
  read: (element: number, component: number) => number;
};

/** Reads an accessor in place; undefined for sparse, external or malformed data. */
export function accessorView(
  document: GlbDocument,
  binary: Uint8Array | undefined,
  index: number | undefined,
): AccessorView | undefined {
  if (!binary || !validIndex(index, document.accessors?.length ?? 0)) return undefined;
  const accessor = document.accessors![index]!;
  const type = accessor.componentType ?? 0;
  const size = componentBytes[type];
  const width = typeWidths[accessor.type ?? ""];
  if (!size || !width || accessor.sparse) return undefined;
  if (!validIndex(accessor.bufferView, document.bufferViews?.length ?? 0)) return undefined;
  const view = document.bufferViews![accessor.bufferView]!;
  const stride = view.byteStride ?? size * width;
  const viewStart = view.byteOffset ?? 0;
  const start = viewStart + (accessor.byteOffset ?? 0);
  const count = accessor.count ?? 0;
  if (
    (view.buffer ?? 0) !== 0 ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    viewStart + (view.byteLength ?? 0) > binary.length ||
    start + (count - 1) * stride + size * width > viewStart + (view.byteLength ?? 0)
  )
    return undefined;
  const data = new DataView(binary.buffer, binary.byteOffset + start);
  const get: (offset: number) => number =
    type === 5126
      ? (offset) => data.getFloat32(offset, true)
      : type === 5125
        ? (offset) => data.getUint32(offset, true)
        : type === 5123
          ? (offset) => data.getUint16(offset, true)
          : type === 5122
            ? (offset) => data.getInt16(offset, true)
            : type === 5121
              ? (offset) => data.getUint8(offset)
              : (offset) => data.getInt8(offset);
  // Normalized integers map to 0..1, or -1..1 when signed.
  const scale = accessor.normalized
    ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[type]
    : undefined;
  const read = scale
    ? (element: number, component: number) =>
        Math.max(get(element * stride + component * size) / scale, -1)
    : (element: number, component: number) => get(element * stride + component * size);
  return { count, width, read, start, stride, elementBytes: size * width };
}

/**
 * Extends the bounds by a skinned primitive's rest positions, each vertex moved by
 * its joints as glTF skins it: the mesh node's own transform does not apply. False,
 * leaving the bounds alone, when the skin can't be read.
 */
function extendSkinned(
  document: GlbDocument,
  binary: Uint8Array | undefined,
  primitive: Primitive,
  matrices: number[][],
  bounds: number[][],
): boolean {
  const positions = accessorView(document, binary, primitive.attributes?.POSITION);
  const joints = accessorView(document, binary, primitive.attributes?.JOINTS_0);
  const weights = accessorView(document, binary, primitive.attributes?.WEIGHTS_0);
  if (!positions || !joints || !weights || positions.width !== 3) return false;
  if (joints.width !== 4 || weights.width !== 4) return false;
  if (joints.count !== positions.count || weights.count !== positions.count) return false;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let vertex = 0; vertex < positions.count; vertex++) {
    const px = positions.read(vertex, 0);
    const py = positions.read(vertex, 1);
    const pz = positions.read(vertex, 2);
    let x = 0;
    let y = 0;
    let z = 0;
    let total = 0;
    for (let influence = 0; influence < 4; influence++) {
      const weight = weights.read(vertex, influence);
      if (!weight) continue;
      const m = matrices[joints.read(vertex, influence)];
      if (!m) return false;
      total += weight;
      x += weight * (m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!);
      y += weight * (m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!);
      z += weight * (m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!);
    }
    if (total <= 0) return false;
    x /= total;
    y /= total;
    z /= total;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  for (const [low, high] of [bounds.slice(0, 2), bounds.slice(2, 4)]) {
    for (const [axis, lowest, highest] of [
      [0, minX, maxX],
      [1, minY, maxY],
      [2, minZ, maxZ],
    ] as const) {
      low![axis] = Math.min(low![axis]!, lowest);
      high![axis] = Math.max(high![axis]!, highest);
    }
  }
  return true;
}

/** Each joint's world matrix times its inverse bind matrix: where it carries the mesh at rest. */
export function bindMatrices(
  document: GlbDocument,
  binary: Uint8Array | undefined,
  skin: number,
  worlds: Map<number, number[]>,
): number[][] | undefined {
  const joints = document.skins?.[skin]?.joints;
  if (!joints?.length || joints.some((joint) => !worlds.has(joint))) return undefined;
  const index = document.skins![skin]!.inverseBindMatrices;
  const inverse = index === undefined ? undefined : accessorView(document, binary, index);
  if (index !== undefined && (inverse?.width !== 16 || inverse.count < joints.length))
    return undefined;
  return joints.map((joint, i) =>
    multiply(
      worlds.get(joint)!,
      inverse ? Array.from({ length: 16 }, (_, c) => inverse.read(i, c)) : identity,
    ),
  );
}

function embeddedImageSize(image: Image, document: GlbDocument, binary?: Uint8Array): number {
  if (validIndex(image.bufferView, document.bufferViews?.length ?? 0)) {
    const view = document.bufferViews![image.bufferView]!;
    const offset = view.byteOffset ?? 0;
    const length = view.byteLength ?? 0;
    return (view.buffer ?? 0) === 0 &&
      binary &&
      Number.isSafeInteger(offset) &&
      Number.isSafeInteger(length) &&
      offset >= 0 &&
      length >= 0 &&
      offset <= binary.length - length
      ? length
      : 0;
  }
  const encoded = /^data:[^,]+;base64,([A-Za-z0-9+/=]+)$/.exec(image.uri ?? "")?.[1];
  if (!encoded) return 0;
  return (
    Math.floor((encoded.length * 3) / 4) -
    (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0)
  );
}

/** Counts primitives in the GLB's selected scene before renderer batching or extra render passes. */
export function inspectGlbComplexity(bytes: Uint8Array): GlbComplexity {
  const { document: raw, binary } = parseGlb(bytes);
  const document = raw as GlbDocument;
  const parts: ComplexityPart[] = [];
  const materials = new Set<number>();
  let triangles = 0;
  let exportedVertices = 0;
  const usedPositionAccessors = new Set<number>();
  let primitivePasses = 0;
  let meshInstances = 0;
  let hasGpuInstancing = false;
  let hasCompressedGeometry = false;
  let missingUvParts = 0;
  let boundsComplete = true;
  let hasBounds = false;
  const lower = [Infinity, Infinity, Infinity];
  const upper = [-Infinity, -Infinity, -Infinity];
  const vertexLower = [Infinity, Infinity, Infinity];
  const vertexUpper = [-Infinity, -Infinity, -Infinity];
  const extend = (transform: number[], point: number[], low: number[], high: number[]) => {
    for (let axis = 0; axis < 3; axis++) {
      const value =
        transform[12 + axis]! +
        [0, 1, 2].reduce(
          (sum, component) => sum + transform[component * 4 + axis]! * point[component]!,
          0,
        );
      low[axis] = Math.min(low[axis]!, value);
      high[axis] = Math.max(high[axis]!, value);
    }
  };

  const worlds = new Map<number, number[]>();
  const countMesh = (
    meshIndex: number,
    nodeTransform: number[],
    nodeName?: string,
    skin?: number,
  ) => {
    if (!validIndex(meshIndex, document.meshes?.length ?? 0)) return;
    const skinned = skin !== undefined && validIndex(skin, document.skins?.length ?? 0);
    // A skinned mesh goes where its joints carry it; unreadable weights fall back to the first joint.
    const matrices = skinned ? bindMatrices(document, binary, skin, worlds) : undefined;
    const transform = matrices?.[0] ?? nodeTransform;
    const mesh = document.meshes![meshIndex]!;
    meshInstances++;
    for (const [partIndex, primitive] of (mesh.primitives ?? []).entries()) {
      if (
        (primitive as Primitive & { extensions?: { KHR_draco_mesh_compression?: unknown } })
          .extensions?.KHR_draco_mesh_compression
      )
        hasCompressedGeometry = true;
      if (missingTextureCoordinates(primitive, document.materials?.[primitive.material ?? -1]))
        missingUvParts++;
      const vertices = accessorCount(document, primitive.attributes?.POSITION);
      const accessor = validIndex(primitive.attributes?.POSITION, document.accessors?.length ?? 0)
        ? document.accessors![primitive.attributes!.POSITION!]
        : undefined;
      if (
        matrices &&
        extendSkinned(document, binary, primitive, matrices, [
          lower,
          upper,
          vertexLower,
          vertexUpper,
        ])
      ) {
        hasBounds = true;
      } else if (
        accessor?.min?.length === 3 &&
        accessor.max?.length === 3 &&
        [...accessor.min, ...accessor.max].every(Number.isFinite)
      ) {
        hasBounds = true;
        const corners: number[][] = [];
        for (const px of [accessor.min[0]!, accessor.max[0]!])
          for (const py of [accessor.min[1]!, accessor.max[1]!])
            for (const pz of [accessor.min[2]!, accessor.max[2]!]) corners.push([px, py, pz]);
        for (const corner of corners) extend(transform, corner, lower, upper);
        // Positions that cannot be read fall back to the accessor's bounding box.
        if (
          !forEachPosition(document, binary, primitive.attributes?.POSITION, (point) =>
            extend(transform, point, vertexLower, vertexUpper),
          )
        )
          for (const corner of corners) extend(transform, corner, vertexLower, vertexUpper);
      } else boundsComplete = false;
      const elements =
        primitive.indices === undefined ? vertices : accessorCount(document, primitive.indices);
      const faces = triangleCount(primitive.mode, elements);
      const name = nodeName || mesh.name || `Mesh ${meshIndex + 1}`;
      parts.push({
        name: (mesh.primitives?.length ?? 0) > 1 ? `${name} · part ${partIndex + 1}` : name,
        triangles: faces,
        vertices,
      });
      triangles += faces;
      if (
        validIndex(primitive.attributes?.POSITION, document.accessors?.length ?? 0) &&
        !usedPositionAccessors.has(primitive.attributes!.POSITION!)
      ) {
        usedPositionAccessors.add(primitive.attributes!.POSITION!);
        exportedVertices += vertices;
      }
      primitivePasses++;
      if (validIndex(primitive.material, document.materials?.length ?? 0))
        materials.add(primitive.material);
    }
  };

  const nodes = document.nodes ?? [];
  const scene = document.scenes?.[document.scene ?? 0];
  // Meshes are counted after every node is placed, since a skin's joints may come later.
  const placed: Array<[node: Node, transform: number[]]> = [];
  if (scene) {
    const visit = (index: number, ancestors: Set<number>, parent: number[]) => {
      if (!validIndex(index, nodes.length) || ancestors.has(index)) return;
      const node = nodes[index]!;
      if (node.extensions?.EXT_mesh_gpu_instancing) hasGpuInstancing = true;
      const transform = multiply(parent, localMatrix(node));
      worlds.set(index, transform);
      placed.push([node, transform]);
      const next = new Set(ancestors);
      next.add(index);
      for (const child of node.children ?? []) visit(child, next, transform);
    };
    for (const index of scene.nodes ?? []) visit(index, new Set(), identity);
  } else if (nodes.length) {
    const children = new Set(nodes.flatMap((node) => node.children ?? []));
    const roots = nodes.map((_, index) => index).filter((index) => !children.has(index));
    const visited = new Set<number>();
    const visit = (index: number, parent: number[]) => {
      if (!validIndex(index, nodes.length) || visited.has(index)) return;
      visited.add(index);
      const node = nodes[index]!;
      if (node.extensions?.EXT_mesh_gpu_instancing) hasGpuInstancing = true;
      const transform = multiply(parent, localMatrix(node));
      worlds.set(index, transform);
      placed.push([node, transform]);
      for (const child of node.children ?? []) visit(child, transform);
    };
    for (const root of roots) visit(root, identity);
  } else {
    for (const index of (document.meshes ?? []).keys()) countMesh(index, identity);
  }
  for (const [node, transform] of placed)
    if (node.mesh !== undefined) countMesh(node.mesh, transform, node.name, node.skin);

  return {
    triangles,
    exportedVertices,
    primitivePasses,
    meshInstances,
    uniqueMaterials: materials.size,
    untexturedMaterials: [...materials].filter(
      (index) => document.materials![index]!.pbrMetallicRoughness?.baseColorTexture === undefined,
    ).length,
    paintedMaterials: [...materials].filter((index) =>
      document.materials![index]!.name?.startsWith(paintedMaterialPrefix),
    ).length,
    cutoutMaterials: [...materials].filter((index) => {
      const material = document.materials![index]!;
      return isCardMaterial(material);
    }).length,
    tilingMaterials: [...materials].filter((index) => isTiling(document.materials![index]!)).length,
    colorTextures: new Set(
      [...materials].flatMap((index) => {
        const material = document.materials![index]!;
        const color = material.pbrMetallicRoughness?.baseColorTexture;
        return color && !isTiling(material) ? [imageOf(document, color.index)] : [];
      }),
    ).size,
    images: document.images?.length ?? 0,
    embeddedImageBytes: (document.images ?? []).reduce(
      (total, image) => total + embeddedImageSize(image, document, binary),
      0,
    ),
    fileBytes: bytes.length,
    parts: parts.sort((a, b) => b.triangles - a.triangles),
    ...(hasBounds && boundsComplete && !hasGpuInstancing
      ? {
          dimensions: [upper[0]! - lower[0]!, upper[1]! - lower[1]!, upper[2]! - lower[2]!] as [
            number,
            number,
            number,
          ],
          bounds: {
            min: vertexLower as [number, number, number],
            max: vertexUpper as [number, number, number],
          },
        }
      : {}),
    warnings: [
      ...(hasGpuInstancing
        ? ["GPU instance repetitions are not included in these geometry totals."]
        : []),
      ...(hasCompressedGeometry ? ["Compressed geometry counts use GLB accessor metadata."] : []),
      ...(missingUvParts
        ? [
            `${missingUvParts} textured mesh ${missingUvParts === 1 ? "part lacks" : "parts lack"} its requested UV coordinates.`,
          ]
        : []),
    ],
  };
}
