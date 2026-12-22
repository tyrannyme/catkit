import { Matrix4, Quaternion, Vector3 } from "three";
import { localMatrix, type GlbDocument } from "../shared/glb-complexity.ts";
import { parseGlb, writeGlb } from "../shared/glb.ts";

type Node = NonNullable<GlbDocument["nodes"]>[number] & {
  extras?: { catkit_rig?: unknown };
  extensions?: unknown;
};
type Sampler = { input: number; output: number; interpolation?: string };
type RiggedGlb = Omit<GlbDocument, "nodes" | "skins"> & {
  nodes?: Node[];
  buffers?: Array<{ byteLength: number }>;
  skins?: Array<{ name?: string; joints: number[]; inverseBindMatrices?: number }>;
  animations?: Array<{
    channels?: Array<{ sampler: number; target: { node?: number; path?: string } }>;
    samplers?: Sampler[];
  }>;
};
/** A joint of CatKit's rig and the part on it, with the part's own transform. */
interface Pair {
  part: number;
  rotation: Quaternion;
  scale: Vector3;
}

/** Below this, in metres or as a share, a difference is rounding. */
const NOTHING = 1e-5;
const even = ({ x, y, z }: Vector3) =>
  Math.max(Math.abs(x - y), Math.abs(y - z)) < NOTHING * Math.abs(x);
const tidy = (values: number[]) => values.map((value) => Math.round(value * 1e6) / 1e6 || 0);

/** CatKit's rig, if the model has one that moves whole parts only and bends no mesh. */
function partRig({ nodes = [] }: RiggedGlb): Node | undefined {
  if (nodes.some(({ mesh, skin }) => mesh !== undefined && skin !== undefined)) return undefined;
  return nodes.find(({ extras }) => extras?.catkit_rig);
}

/**
 * Where a vector scales after a turn: the scale that does the same before it. Undefined
 * when the turn isn't by quarters and the scale isn't even, which no node can hold.
 */
function scaleBefore(turn: Quaternion) {
  const { elements } = new Matrix4().makeRotationFromQuaternion(turn);
  const axes = [0, 1, 2].map((column) =>
    [0, 1, 2].find((row) => Math.abs(Math.abs(elements[column * 4 + row]!) - 1) < NOTHING),
  );
  const quarters = axes.every((axis) => axis !== undefined);
  return (scale: Vector3) => {
    if (quarters) return new Vector3(...axes.map((axis) => scale.getComponent(axis!)));
    return even(scale) ? scale.clone() : undefined;
  };
}

/**
 * Names the scene, which engines make the model's root. Godot numbers a name it has seen, so a
 * part of the same name would make the root "crate2". The pack chooses which to rename.
 * A bone keeps its name, which says what it is.
 */
function nameScene(document: RiggedGlb, name: string, keepPartNames: boolean): void {
  const scene = document.scenes?.[document.scene ?? 0];
  if (!scene) return;
  scene.name = name;
  const nodes = document.nodes ?? [];
  const joints = new Set((document.skins ?? []).flatMap((skin) => skin.joints));
  // Godot writes these characters as underscores.
  const inGodot = (text = "") => text.replace(/[.:@/"%]/g, "_");
  const taken = new Set(nodes.map((node) => inGodot(node.name)));
  const available = (base: string) => {
    let other = base;
    for (let number = 2; taken.has(inGodot(other)); number++) other = `${base}${number}`;
    taken.add(inGodot(other));
    return other;
  };
  if (keepPartNames) {
    if (taken.has(inGodot(name))) scene.name = available(`${name}_root`);
    return;
  }
  for (const [index, node] of nodes.entries()) {
    if (inGodot(node.name) === inGodot(name) && !joints.has(index))
      node.name = available(`${name}_part`);
  }
}

/**
 * The GLB with each part a clip can move as one node under its own name, turned as it was
 * modelled, for whoever plays or turns it in an engine.
 *
 * A pack's GLB has two: CatKit animates parts through an armature, whose bones rest at 90° to
 * glTF's axes, so "Lid" hangs turned back from a node "Lid_joint", and engines import a
 * skeleton. Here the two become one node with the transform they had together, and each clip is
 * rewritten to match. A GLB whose skeleton bends a mesh keeps it, and comes back unchanged.
 */
export function mergeGlbParts(bytes: Uint8Array, name?: string, keepPartNames = false): Uint8Array {
  const { document: raw, binary } = parseGlb(bytes);
  const document = raw as RiggedGlb;
  const unmerged = () => {
    if (!name) return bytes;
    nameScene(document, name, keepPartNames);
    return writeGlb(document, binary);
  };
  const rig = partRig(document);
  const nodes = document.nodes ?? [];
  if (!rig || !binary) return unmerged();

  // Two parts can share a sampler on import. Each joint changes its keys in its
  // own coordinates, so both must start from the original output accessor.
  const clips = document.animations?.map((clip) => ({
    ...clip,
    samplers: (clip.channels ?? []).map(({ sampler }) => ({ ...clip.samplers![sampler]! })),
    channels: (clip.channels ?? []).map((channel, sampler) => ({ ...channel, sampler })),
  }));
  const channels = (clips ?? []).flatMap(({ channels, samplers }) =>
    channels.map(({ target, sampler }) => ({ ...target, sampler: samplers[sampler]! })),
  );
  /** Every value the clips give a channel of the node, after where it rests. */
  const floats = (index: number) => {
    const {
      bufferView,
      byteOffset = 0,
      componentType,
      sparse,
      count = 0,
      type,
    } = document.accessors?.[index] ?? {};
    const view = document.bufferViews?.[bufferView ?? -1];
    if (!view || componentType !== 5126 || sparse || view.byteStride) return undefined;
    const width = type === "VEC4" ? 4 : 3;
    const start = binary.byteOffset + (view.byteOffset ?? 0) + byteOffset;
    return new Float32Array(binary.buffer.slice(start, start + count * width * 4));
  };

  const pairs = new Map<number, Pair>();
  const inside = new Set<number>();
  const collect = (index: number) => {
    const joint = nodes[index]!;
    inside.add(index);
    for (const child of joint.children ?? []) collect(child);
    const part = joint.children?.find((child) => joint.name === `${nodes[child]!.name}_joint`);
    if (part === undefined || joint.mesh !== undefined) return;
    if (channels.some(({ node, path }) => node === part && path !== "weights")) return;
    const [at, rotation, scale] = [new Vector3(), new Quaternion(), new Vector3()];
    new Matrix4().fromArray(localMatrix(nodes[part]!)).decompose(at, rotation, scale);
    if (at.length() > NOTHING) return;
    if (Math.abs(scale.x - 1) + Math.abs(scale.y - 1) + Math.abs(scale.z - 1) < NOTHING)
      scale.set(1, 1, 1);
    // What else hangs from the joint would be skewed by a part scaled unevenly.
    if (!even(scale) && joint.children!.length > 1) return;
    const before = scaleBefore(rotation);
    const scales = channels.filter((item) => item.node === index && item.path === "scale");
    for (const values of [
      joint.scale ?? [1, 1, 1],
      ...scales.map((item) => floats(item.sampler.output) ?? [1, 1, 1]),
    ])
      for (let key = 0; key < values.length; key += 3)
        if (!before(new Vector3().fromArray(values, key))) return;
    pairs.set(index, { part, rotation, scale });
  };
  for (const root of rig.children ?? []) collect(root);
  if (!pairs.size || [...inside].some((index) => nodes[index]!.matrix)) return unmerged();
  if (
    channels.some(
      ({ node = -1, path, sampler }) =>
        inside.has(node) && path !== "weights" && !floats(sampler.output),
    )
  )
    return unmerged();

  const parents = new Map(
    nodes.flatMap(({ children = [] }, index) => children.map((child) => [child, index] as const)),
  );
  /** How the node's translation, rotation and scale read once it and its parent are merged. */
  const change = (index: number) => {
    const above = pairs.get(parents.get(index)!);
    const own = pairs.get(index);
    if (!above && !own) return undefined;
    const back = above?.rotation.clone().invert() ?? new Quaternion();
    const shrink = 1 / (above?.scale.x ?? 1);
    const before = scaleBefore(own?.rotation ?? new Quaternion());
    return {
      key: [back, own?.rotation, shrink, own?.scale].map((part) => JSON.stringify(part)).join(),
      translation: (values: number[]) =>
        new Vector3().fromArray(values).applyQuaternion(back).multiplyScalar(shrink).toArray(),
      rotation: (values: number[]) =>
        back
          .clone()
          .multiply(new Quaternion().fromArray(values))
          .multiply(own?.rotation ?? new Quaternion())
          .toArray(),
      scale: (values: number[]) =>
        // A cubic spline's tangents may be uneven where its values aren't.
        (before(new Vector3().fromArray(values)) ?? new Vector3().fromArray(values))
          .multiply(own?.scale ?? new Vector3(1, 1, 1))
          .multiplyScalar(shrink)
          .toArray(),
    };
  };

  // Clips first: where nodes rest is still as it was.
  if (clips) document.animations = clips;
  const added: Uint8Array[] = [];
  let length = Math.ceil(binary.length / 4) * 4;
  const rewritten = new Map<string, number>();
  for (const { node = -1, path, sampler } of channels) {
    if (!inside.has(node)) continue;
    if (path !== "translation" && path !== "rotation" && path !== "scale") continue;
    const changed = change(node);
    if (!changed) continue;
    const key = `${sampler.output} ${path} ${changed.key}`;
    let output = rewritten.get(key);
    if (output === undefined) {
      const values = floats(sampler.output)!;
      const width = path === "rotation" ? 4 : 3;
      for (let at = 0; at < values.length; at += width)
        values.set(changed[path]([...values.subarray(at, at + width)]), at);
      const { count, componentType, type } = document.accessors![sampler.output]!;
      document.bufferViews!.push({ buffer: 0, byteOffset: length, byteLength: values.byteLength });
      output = document.accessors!.length;
      document.accessors!.push({
        bufferView: document.bufferViews!.length - 1,
        componentType: componentType!,
        count: count!,
        type: type!,
      });
      added.push(new Uint8Array(values.buffer));
      length += values.byteLength;
      rewritten.set(key, output);
    }
    sampler.output = output;
  }

  const parts = new Map([...pairs].map(([joint, { part }]) => [part, joint]));
  const changes = [...inside].map((index) => [index, change(index)] as const);
  for (const [index, changed] of changes) {
    const node = nodes[index]!;
    if (parts.has(index) || !changed) continue;
    const { translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1] } = node;
    Object.assign(node, {
      translation: tidy(changed.translation(translation)),
      rotation: tidy(changed.rotation(rotation)),
      scale: tidy(changed.scale(scale)),
    });
    const pair = pairs.get(index);
    if (!pair) continue;
    const { children = [], name, mesh, extras, extensions } = nodes[pair.part]!;
    Object.assign(node, { name, mesh, extras, extensions });
    node.children = [...node.children!.filter((child) => child !== pair.part), ...children];
    if (!node.children.length) delete node.children;
  }

  // The parts' old nodes go, and every index after them moves up.
  const kept = nodes.flatMap((_, index) => (parts.has(index) ? [] : [index]));
  const places = new Map(kept.map((index, place) => [index, place]));
  const placeOf = (index: number) => places.get(parts.get(index) ?? index)!;
  for (const node of nodes) if (node.children) node.children = node.children.map(placeOf);
  for (const scene of document.scenes ?? [])
    if (scene.nodes) scene.nodes = scene.nodes.map(placeOf);
  for (const { channels = [] } of document.animations ?? [])
    for (const { target } of channels)
      if (target.node !== undefined) target.node = placeOf(target.node);
  document.nodes = kept.map((index) => nodes[index]!);
  // Nothing is skinned, so the skin only made engines import a skeleton.
  delete document.skins;

  const output = new Uint8Array(length);
  output.set(binary);
  let at = Math.ceil(binary.length / 4) * 4;
  for (const part of added) {
    output.set(part, at);
    at += part.length;
  }
  document.buffers = [{ ...document.buffers?.[0], byteLength: output.length }];
  if (name) nameScene(document, name, keepPartNames);
  return writeGlb(document, output);
}

/**
 * The reverse of mergeGlbParts, for a GLB that comes back into a pack: each part hangs from a
 * joint again and the joints are a skin's, so Blender gives CatKit's rig its armature and the
 * clips can be changed and converted. Other GLBs come back unchanged.
 */
export function restoreGlbRig(bytes: Uint8Array): Uint8Array {
  const { document: raw, binary } = parseGlb(bytes);
  const document = raw as RiggedGlb;
  const rig = partRig(document);
  const nodes = document.nodes ?? [];
  if (!rig || !binary || document.skins?.length) return bytes;
  const joints: number[] = [];
  const inverses: number[] = [];
  const parts = new Map<number, number>();
  const visit = (index: number, parent: Matrix4) => {
    const node = nodes[index]!;
    // A release's collision follows its part without being one.
    if ((node.extensions as { OMI_physics_body?: unknown } | undefined)?.OMI_physics_body) return;
    const world = parent.clone().multiply(new Matrix4().fromArray(localMatrix(node)));
    joints.push(index);
    inverses.push(...world.clone().invert().elements);
    const children = node.children ?? [];
    for (const child of children) visit(child, world);
    const { name, mesh, extras, extensions } = node;
    nodes.push({ name, mesh, extras, extensions } as Node);
    for (const key of ["mesh", "extras", "extensions"] as const) delete node[key];
    node.name = `${name}_joint`;
    node.children = [nodes.length - 1, ...children];
    parts.set(index, nodes.length - 1);
  };
  for (const child of rig.children ?? []) visit(child, new Matrix4());
  if (!joints.length) return bytes;
  // Expressions belong to the mesh, everything else a clip moves to the joint.
  for (const { channels = [] } of document.animations ?? [])
    for (const { target } of channels)
      if (target.path === "weights") target.node = parts.get(target.node!) ?? target.node!;
  const start = Math.ceil(binary.length / 4) * 4;
  const output = new Uint8Array(start + inverses.length * 4);
  output.set(binary);
  output.set(new Uint8Array(Float32Array.from(inverses).buffer), start);
  const views = (document.bufferViews ??= []);
  const accessors = (document.accessors ??= []);
  views.push({ buffer: 0, byteOffset: start, byteLength: inverses.length * 4 });
  accessors.push({
    bufferView: views.length - 1,
    componentType: 5126,
    count: joints.length,
    type: "MAT4",
  });
  document.skins = [
    { name: rig.name ?? "CatKit rig", joints, inverseBindMatrices: accessors.length - 1 },
  ];
  document.buffers = [{ ...document.buffers?.[0], byteLength: output.length }];
  return writeGlb(document, output);
}
