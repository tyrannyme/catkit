import { inflateSync } from "node:zlib";
import { parseGlb } from "../../src/shared/glb.ts";
import {
  isCardMaterial,
  localMatrix,
  multiply,
  paintedMaterialPrefix,
} from "../../src/shared/glb-complexity.ts";
import {
  atlasSwatches,
  hexOf,
  swatchName,
  type ColorSlot,
  type Rgb,
} from "../../src/shared/instance-colors.ts";
import type { ProjectPalette } from "../../src/shared/project-palette.ts";

/** One dominant base colour: sRGB hex, HSV saturation and value (0–1), share of the surface. */
export type PaletteColor = { hex: string; saturation: number; value: number; share: number };

type TextureInfo = {
  index?: number;
  texCoord?: number;
  extensions?: {
    KHR_texture_transform?: { texCoord?: number; offset?: number[]; scale?: number[] };
  };
};
type Document = {
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: Array<{
    mesh?: number;
    children?: number[];
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
  }>;
  meshes?: Array<{
    primitives?: Array<{
      attributes?: Record<string, number>;
      indices?: number;
      material?: number;
      mode?: number;
    }>;
  }>;
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType?: number;
    normalized?: boolean;
    type?: string;
    count?: number;
  }>;
  bufferViews?: Array<{
    buffer?: number;
    byteOffset?: number;
    byteLength?: number;
    byteStride?: number;
  }>;
  materials?: Array<{
    name?: string;
    pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: TextureInfo };
  }>;
  textures?: Array<{ source?: number; sampler?: number }>;
  samplers?: Array<{ wrapS?: number; wrapT?: number }>;
  images?: Array<{ bufferView?: number; mimeType?: string }>;
};

type Image = { width: number; height: number; rgba: Uint8Array };

const channels: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** The most pixels a PNG may have: a small file can say it holds far more than memory does. */
const maxPngPixels = 100_000_000;

/** Decodes an 8-bit, non-interlaced PNG, which is what Blender and Kenney export. */
export function decodePng(bytes: Uint8Array): Image {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || view.getUint32(0) !== 0x89504e47) throw new Error("Not a PNG.");
  let width = 0;
  let height = 0;
  let type = 0;
  let palette: Uint8Array | undefined;
  let alpha: Uint8Array | undefined;
  const data: Uint8Array[] = [];
  for (let offset = 8; offset + 8 <= bytes.length;) {
    const length = view.getUint32(offset);
    const kind = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (kind === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      type = body[9]!;
      if (body[8] !== 8 || body[12] !== 0 || channels[type] === undefined)
        throw new Error("Only 8-bit, non-interlaced PNGs are read.");
    } else if (kind === "PLTE") palette = body;
    else if (kind === "tRNS") alpha = body;
    else if (kind === "IDAT") data.push(body);
    else if (kind === "IEND") break;
    offset += 12 + length;
  }
  const size = channels[type]!;
  const stride = width * size;
  if (!(width > 0 && height > 0 && width * height <= maxPngPixels))
    throw new Error("The PNG has no size, or is too large to read.");
  const raw = inflateSync(Buffer.concat(data), { maxOutputLength: (stride + 1) * height });
  const pixels = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)]!;
    const line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    const out = row * stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= size ? pixels[out + i - size]! : 0;
      const up = row ? pixels[out - stride + i]! : 0;
      const corner = row && i >= size ? pixels[out - stride + i - size]! : 0;
      const guess = left + up - corner;
      const nearest =
        Math.abs(guess - left) <= Math.abs(guess - up) &&
        Math.abs(guess - left) <= Math.abs(guess - corner)
          ? left
          : Math.abs(guess - up) <= Math.abs(guess - corner)
            ? up
            : corner;
      const predicted = [0, left, up, (left + up) >> 1, nearest][filter] ?? 0;
      pixels[out + i] = (line[i]! + predicted) & 255;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const source = pixels.subarray(pixel * size, pixel * size + size);
    const rgb =
      type === 3
        ? [...palette!.subarray(source[0]! * 3, source[0]! * 3 + 3)]
        : size < 3
          ? [source[0]!, source[0]!, source[0]!]
          : [source[0]!, source[1]!, source[2]!];
    const a = type === 3 ? (alpha?.[source[0]!] ?? 255) : size % 2 === 0 ? source[size - 1]! : 255;
    rgba.set([...rgb, a], pixel * 4);
  }
  return { width, height, rgba };
}

const components: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const reads: Record<number, [number, (data: DataView, at: number) => number, number]> = {
  5120: [1, (data, at) => data.getInt8(at), 127],
  5121: [1, (data, at) => data.getUint8(at), 255],
  5122: [2, (data, at) => data.getInt16(at, true), 32767],
  5123: [2, (data, at) => data.getUint16(at, true), 65535],
  5125: [4, (data, at) => data.getUint32(at, true), 4294967295],
  5126: [4, (data, at) => data.getFloat32(at, true), 1],
};

/** An accessor's elements as numbers, normalized where the accessor says so. */
function accessor(document: Document, binary: Uint8Array, index: number | undefined) {
  const item = index === undefined ? undefined : document.accessors?.[index];
  const view = item?.bufferView === undefined ? undefined : document.bufferViews?.[item.bufferView];
  const read = reads[item?.componentType ?? -1];
  const width = components[item?.type ?? ""];
  if (!item || !view || !read || !width || (view.buffer ?? 0) !== 0) return undefined;
  const [bytes, get, max] = read;
  const stride = view.byteStride ?? bytes * width;
  const start = (view.byteOffset ?? 0) + (item.byteOffset ?? 0);
  const count = item.count ?? 0;
  if (start + (count - 1) * stride + bytes * width > binary.length) return undefined;
  const data = new DataView(binary.buffer, binary.byteOffset + start);
  const scale = item.normalized ? 1 / max : 1;
  return {
    count,
    get: (element: number, component = 0) =>
      get(data, element * stride + component * bytes) * scale,
  };
}

const toLinear = (value: number) =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const toSrgb = (value: number) =>
  value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;

/**
 * Every triangle's base colour (sRGB 0–255) and world-space area: the material's
 * colour factor times its base colour texture at the triangle's centre, and vertex
 * colours where there are any. Lighting and normals play no part.
 */
export function glbSurfaceColors(
  bytes: Uint8Array,
): Array<{ rgb: [number, number, number]; area: number }> {
  const { document: raw, binary } = parseGlb(bytes);
  const document = raw as Document;
  if (!binary) return [];
  const images = new Map<number, Image | null>();
  const image = (index: number) => {
    if (!images.has(index)) {
      const source = document.images?.[index];
      const view =
        source?.bufferView === undefined ? undefined : document.bufferViews?.[source.bufferView];
      try {
        const start = view?.byteOffset ?? 0;
        images.set(
          index,
          view && (source?.mimeType ?? "image/png") === "image/png"
            ? decodePng(binary.subarray(start, start + (view.byteLength ?? 0)))
            : null,
        );
      } catch {
        images.set(index, null);
      }
    }
    return images.get(index) ?? undefined;
  };
  const found: Array<{ rgb: [number, number, number]; area: number }> = [];
  const draw = (meshIndex: number, transform: number[]) => {
    for (const primitive of document.meshes?.[meshIndex]?.primitives ?? []) {
      if ((primitive.mode ?? 4) !== 4) continue;
      const positions = accessor(document, binary, primitive.attributes?.POSITION);
      if (!positions) continue;
      const material = document.materials?.[primitive.material ?? -1]?.pbrMetallicRoughness;
      const factor = material?.baseColorFactor ?? [1, 1, 1, 1];
      const info = material?.baseColorTexture;
      const transformInfo = info?.extensions?.KHR_texture_transform;
      const texture = info?.index === undefined ? undefined : document.textures?.[info.index];
      const pixels = texture?.source === undefined ? undefined : image(texture.source);
      const sampler = document.samplers?.[texture?.sampler ?? -1];
      const uvs = accessor(
        document,
        binary,
        primitive.attributes?.[`TEXCOORD_${transformInfo?.texCoord ?? info?.texCoord ?? 0}`],
      );
      const colors = accessor(document, binary, primitive.attributes?.COLOR_0);
      const indices = accessor(document, binary, primitive.indices);
      const corners = indices?.count ?? positions.count;
      const world = (vertex: number) =>
        [0, 1, 2].map(
          (axis) =>
            transform[12 + axis]! +
            [0, 1, 2].reduce(
              (sum, component) =>
                sum + transform[component * 4 + axis]! * positions.get(vertex, component),
              0,
            ),
        );
      const wrap = (value: number, mode?: number) =>
        mode === 33071 ? Math.min(1, Math.max(0, value)) : value - Math.floor(value);
      for (let corner = 0; corner + 2 < corners; corner += 3) {
        const vertices = [0, 1, 2].map((k) => (indices ? indices.get(corner + k) : corner + k));
        const [a, b, c] = vertices.map(world) as [number[], number[], number[]];
        const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
        const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
        const area =
          Math.hypot(
            u[1]! * v[2]! - u[2]! * v[1]!,
            u[2]! * v[0]! - u[0]! * v[2]!,
            u[0]! * v[1]! - u[1]! * v[0]!,
          ) / 2;
        if (!(area > 0)) continue;
        const linear = [0, 1, 2].map((channel) => factor[channel] ?? 1);
        if (pixels && uvs) {
          const offset = transformInfo?.offset ?? [0, 0];
          const scale = transformInfo?.scale ?? [1, 1];
          const centre = [0, 1].map(
            (axis) =>
              (vertices.reduce((sum, vertex) => sum + uvs.get(vertex, axis), 0) / 3) *
                scale[axis]! +
              offset[axis]!,
          );
          const x = Math.min(
            pixels.width - 1,
            Math.floor(wrap(centre[0]!, sampler?.wrapS) * pixels.width),
          );
          const y = Math.min(
            pixels.height - 1,
            Math.floor(wrap(centre[1]!, sampler?.wrapT) * pixels.height),
          );
          const at = (y * pixels.width + x) * 4;
          for (const channel of [0, 1, 2])
            linear[channel]! *= toLinear(pixels.rgba[at + channel]! / 255);
        }
        if (colors)
          for (const channel of [0, 1, 2])
            linear[channel]! *=
              vertices.reduce((sum, vertex) => sum + colors.get(vertex, channel), 0) / 3;
        found.push({
          rgb: linear.map((value) => Math.round(toSrgb(Math.min(1, Math.max(0, value))) * 255)) as [
            number,
            number,
            number,
          ],
          area,
        });
      }
    }
  };
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const visit = (index: number, parent: number[], seen: Set<number>) => {
    const node = document.nodes?.[index];
    if (!node || seen.has(index)) return;
    seen.add(index);
    const transform = multiply(parent, localMatrix(node));
    if (node.mesh !== undefined) draw(node.mesh, transform);
    for (const child of node.children ?? []) visit(child, transform, seen);
  };
  for (const index of document.scenes?.[document.scene ?? 0]?.nodes ?? [])
    visit(index, identity, new Set());
  return found;
}

const hex = (rgb: number[]) =>
  `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`;

/**
 * The dominant base colours of a GLB's surface, largest share first: similar
 * colours merge, and colours under 2% of the area are left out.
 */
export function glbPalette(bytes: Uint8Array, most = 6): PaletteColor[] {
  const clusters: Array<{ sum: number[]; area: number }> = [];
  const samples = glbSurfaceColors(bytes).sort((a, b) => b.area - a.area);
  const total = samples.reduce((sum, sample) => sum + sample.area, 0);
  for (const { rgb, area } of samples) {
    const near = clusters.find((cluster) => {
      const centre = cluster.sum.map((value) => value / cluster.area);
      return Math.hypot(...centre.map((value, channel) => value - rgb[channel]!)) < 28;
    });
    const cluster = near ?? clusters[clusters.push({ sum: [0, 0, 0], area: 0 }) - 1]!;
    cluster.area += area;
    for (const channel of [0, 1, 2]) cluster.sum[channel]! += rgb[channel]! * area;
  }
  return clusters
    .filter((cluster) => total > 0 && cluster.area / total >= 0.02)
    .sort((a, b) => b.area - a.area)
    .slice(0, most)
    .map((cluster) => {
      const rgb = cluster.sum.map((value) => Math.round(value / cluster.area));
      const high = Math.max(...rgb);
      const low = Math.min(...rgb);
      return {
        hex: hex(rgb),
        saturation: high ? Number(((high - low) / high).toFixed(2)) : 0,
        value: Number((high / 255).toFixed(2)),
        share: Number((cluster.area / total).toFixed(2)),
      };
    });
}

/**
 * The colours a placed copy can override (see instance-colors.ts): each named
 * material, or for a palette atlas each palette colour its faces actually use.
 */
export function glbColorSlots(bytes: Uint8Array, palettes: ProjectPalette[]): ColorSlot[] {
  return glbColorSlotReport(bytes, palettes).slots;
}

/** The slots, and how many materials have no name and so can't be addressed. */
export function glbColorSlotReport(
  bytes: Uint8Array,
  palettes: ProjectPalette[],
): { slots: ColorSlot[]; unnamed: number } {
  const { document: raw, binary } = parseGlb(bytes);
  const document = raw as Document;
  if (!binary) return { slots: [], unnamed: 0 };
  const slots = new Map<string, ColorSlot>();
  const unnamed = new Set<number>();
  const decoded = new Map<
    number,
    { image: Image; swatches: ReturnType<typeof atlasSwatches> } | null
  >();
  const decode = (imageIndex: number) => {
    if (!decoded.has(imageIndex)) {
      const source = document.images?.[imageIndex];
      const view =
        source?.bufferView === undefined ? undefined : document.bufferViews?.[source.bufferView];
      let result = null;
      try {
        const start = view?.byteOffset ?? 0;
        if (view && (source?.mimeType ?? "image/png") === "image/png") {
          const image = decodePng(binary.subarray(start, start + (view.byteLength ?? 0)));
          const pixels = { width: image.width, height: image.height, data: image.rgba };
          result = { image, swatches: atlasSwatches(pixels) };
        }
      } catch {
        // Not a PNG this reads, so not a CatKit atlas.
      }
      decoded.set(imageIndex, result);
    }
    return decoded.get(imageIndex) ?? null;
  };
  for (const mesh of document.meshes ?? [])
    for (const primitive of mesh.primitives ?? []) {
      const material = document.materials?.[primitive.material ?? -1];
      if (!material) continue;
      const name = material.name ?? "";
      const pbr = material.pbrMetallicRoughness;
      const info = pbr?.baseColorTexture;
      const source =
        info?.index === undefined ? undefined : document.textures?.[info.index]?.source;
      const texture = source === undefined ? null : decode(source);
      // A painted texture is the whole model's colour, not palette columns, whatever its pixels.
      const swatches = name.startsWith(paintedMaterialPrefix) ? null : texture?.swatches;
      if (swatches) {
        const uvs = accessor(
          document,
          binary,
          primitive.attributes?.[`TEXCOORD_${info?.texCoord ?? 0}`],
        );
        const used = new Set<number>();
        for (let vertex = 0; uvs && vertex < uvs.count; vertex++) {
          const u = Math.min(1, Math.max(0, uvs.get(vertex, 0)));
          used.add(Math.min(swatches.length - 1, Math.floor(u * swatches.length)));
        }
        for (const column of [...used].sort((a, b) => a - b)) {
          const swatch = swatches[column]!;
          const slot = swatchName(swatch.color, palettes);
          if (!slots.has(slot))
            slots.set(slot, {
              name: slot,
              kind: "palette",
              material: name,
              color: hexOf(swatch.color),
              shadow: hexOf(swatch.shadow),
              highlight: hexOf(swatch.highlight),
            });
        }
      } else if (!name) {
        unnamed.add(primitive.material!);
      } else if (!slots.has(name)) {
        // A textured material shows its texture's average colour times its factor. On
        // cards it is weighted by alpha, so the leaves count and the texels cut away don't.
        const cards = isCardMaterial({ name });
        const factor = [0, 1, 2].map((channel) => pbr?.baseColorFactor?.[channel] ?? 1);
        if (texture) {
          const { rgba } = texture.image;
          let shown = 0;
          for (let at = 3; at < rgba.length; at += 4) shown += cards ? rgba[at]! / 255 : 1;
          for (const channel of [0, 1, 2]) {
            let sum = 0;
            for (let at = channel; at < rgba.length; at += 4)
              sum += toLinear(rgba[at]! / 255) * (cards ? rgba[at + 3 - channel]! / 255 : 1);
            if (shown) factor[channel]! *= sum / shown;
          }
        }
        slots.set(name, {
          name,
          kind: source === undefined ? "material" : "texture",
          material: name,
          color: hexOf(
            [0, 1, 2].map((channel) =>
              Math.round(toSrgb(Math.min(1, Math.max(0, factor[channel] ?? 1))) * 255),
            ) as Rgb,
          ),
        });
      }
    }
  return { slots: [...slots.values()], unnamed: unnamed.size };
}
