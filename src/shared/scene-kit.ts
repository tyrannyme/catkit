import { localMatrix, type GlbDocument } from "./glb-complexity.ts";
import { documentSpots } from "./glb-spots.ts";

/** A placed part starts at its own pivot, without its offset on the kit's display. */
export function sceneKit(doc: GlbDocument) {
  const nodes = doc.nodes ?? [];
  const byName = new Map<string, number>();
  const children = new Set(nodes.flatMap((n) => n.children ?? []));
  const roots =
    doc.scenes?.[doc.scene ?? 0]?.nodes ?? nodes.map((_, i) => i).filter((i) => !children.has(i));
  const reachable = new Set(roots);
  for (const i of reachable) {
    const node = nodes[i];
    if (!node) throw new Error("Invalid kit node.");
    if (node.name) byName.set(node.name, byName.has(node.name) ? -1 : i);
    for (const child of node.children ?? []) reachable.add(child);
  }
  const dynamic =
    (doc as { animations?: unknown[] }).animations?.length ||
    nodes.some((node) => node.skin !== undefined || node.extensions?.EXT_mesh_gpu_instancing) ||
    doc.meshes?.some((mesh) =>
      mesh.primitives?.some((p) => (p as { targets?: unknown[] }).targets?.length),
    );
  function part(name: string) {
    if (dynamic) throw new Error("Place animated, skinned or instanced models whole.");
    const root = byName.get(name);
    if (root === undefined || root < 0) throw new Error("Missing or ambiguous kit part: " + name);
    const indices = new Map([[root, 0]]);
    let mesh = false;
    for (const index of indices.keys()) {
      const node = nodes[index]!;
      mesh ||= node.mesh !== undefined;
      for (const child of node.children ?? []) {
        if (indices.has(child)) throw new Error("Invalid kit hierarchy.");
        indices.set(child, indices.size);
      }
    }
    if (!mesh) throw new Error("No mesh in kit part: " + name);
    const branch = Array.from(indices.keys(), (i) => {
      const node = { ...nodes[i]! };
      if (node.children) node.children = node.children.map((child) => indices.get(child)!);
      if (i === root) {
        node.matrix = [...localMatrix(node)];
        node.matrix.fill(0, 12, 15);
        delete node.translation;
        delete node.rotation;
        delete node.scale;
      }
      return node;
    });
    const document = { ...doc, nodes: branch, scene: 0, scenes: [{ nodes: [0] }] };
    return { root, document, spots: documentSpots({ nodes: branch }).spots };
  }
  function all() {
    const names: string[] = [];
    for (const i of reachable) {
      const node = nodes[i]!;
      if (node.mesh === undefined) continue;
      if (!node.name) throw new Error("Give each mesh node a name to lay out the whole kit.");
      names.push(node.name);
    }
    return names;
  }
  return { part, all };
}
