import { forEachPosition, localMatrix, multiply, type GlbDocument } from "./glb-complexity.ts";
import { parseGlb } from "./glb.ts";

type Document = GlbDocument & { animations?: unknown[]; skins?: unknown[] };

/** Positions may round differently once moved; a tenth of a millimetre is the same place. */
const tolerance = 1e-4;
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * How far `after` moved `before` as a whole, such as a corrected pivot: the GLBs
 * must match in everything but node translations and vertex positions, and every
 * vertex must sit at the same offset. Undefined when anything else changed, or for
 * animated and skinned models, whose motion a move also rewrites.
 */
export function glbOffset(
  before: Uint8Array,
  after: Uint8Array,
): [number, number, number] | undefined {
  try {
    const a = parseGlb(before);
    const b = parseGlb(after);
    const first = a.document as Document;
    const second = b.document as Document;
    if (first.animations?.length || first.skins?.length) return undefined;
    if (JSON.stringify(placeless(first)) !== JSON.stringify(placeless(second))) return undefined;
    if (!a.binary || !b.binary || a.binary.length !== b.binary.length) return undefined;
    const moved = positionBytes(first, a.binary.length);
    if (!moved || a.binary.some((byte, index) => !moved[index] && byte !== b.binary![index]))
      return undefined;
    const from = worldPositions(first, a.binary);
    const to = worldPositions(second, b.binary);
    if (!from?.length || from.length !== to?.length) return undefined;
    const offset = [0, 1, 2].map((axis) => to[0]![axis]! - from[0]![axis]!);
    const same = from.every((point, index) =>
      point.every(
        (value, axis) => Math.abs(value + offset[axis]! - to[index]![axis]!) <= tolerance,
      ),
    );
    return same ? (offset as [number, number, number]) : undefined;
  } catch {
    return undefined;
  }
}

/** The manifest without what a move changes. */
function placeless(document: Document): unknown {
  const positions = new Set(positionAccessors(document));
  return {
    ...document,
    nodes: document.nodes?.map(({ translation: _translation, ...node }) =>
      node.matrix ? { ...node, matrix: [...node.matrix.slice(0, 12), 0, 0, 0, 1] } : node,
    ),
    accessors: document.accessors?.map((accessor, index) => {
      if (!positions.has(index)) return accessor;
      const { min: _min, max: _max, ...rest } = accessor;
      return rest;
    }),
  };
}

function positionAccessors(document: Document): number[] {
  return (document.meshes ?? []).flatMap((mesh) =>
    (mesh.primitives ?? []).flatMap((primitive) =>
      primitive.attributes?.POSITION === undefined ? [] : [primitive.attributes.POSITION],
    ),
  );
}

/** Marks the binary chunk's bytes that hold vertex positions; undefined when one can't be placed. */
function positionBytes(document: Document, length: number): Uint8Array | undefined {
  const marked = new Uint8Array(length);
  for (const index of positionAccessors(document)) {
    const accessor = document.accessors?.[index];
    const view = document.bufferViews?.[accessor?.bufferView ?? -1];
    if (!accessor || !view || accessor.sparse || accessor.componentType !== 5126) return undefined;
    const stride = view.byteStride ?? 12;
    const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const count = accessor.count ?? 0;
    if (start + (count - 1) * stride + 12 > length) return undefined;
    for (let vertex = 0; vertex < count; vertex++)
      marked.fill(1, start + vertex * stride, start + vertex * stride + 12);
  }
  return marked;
}

/** Every drawn vertex in the scene's space, in node order. */
function worldPositions(document: Document, binary: Uint8Array): number[][] | undefined {
  const scene = document.scenes?.[document.scene ?? 0];
  const nodes = document.nodes ?? [];
  if (!scene) return undefined;
  const points: number[][] = [];
  let readable = true;
  const visit = (index: number, depth: number, parent: number[]) => {
    const node = nodes[index];
    if (!node || depth > nodes.length) return;
    const transform = multiply(parent, localMatrix(node));
    for (const primitive of document.meshes?.[node.mesh ?? -1]?.primitives ?? [])
      readable &&= forEachPosition(document, binary, primitive.attributes?.POSITION, (point) =>
        points.push(
          [0, 1, 2].map(
            (axis) =>
              transform[12 + axis]! +
              point.reduce(
                (sum, value, component) => sum + transform[component * 4 + axis]! * value,
                0,
              ),
          ),
        ),
      );
    for (const child of node.children ?? []) visit(child, depth + 1, transform);
  };
  for (const index of scene.nodes ?? []) visit(index, 0, identity);
  return readable ? points : undefined;
}
