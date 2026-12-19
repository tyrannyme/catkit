import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { addGlbCollision, chooseCollisionShape, fitCapsule } from "./glb-collision.ts";
import { parseGlb, writeGlb } from "../shared/glb.ts";

type Box = { min: number[]; max: number[] };

const fixture = (name: string) =>
  new Uint8Array(fs.readFileSync(new URL(`../../fixtures/${name}`, import.meta.url)));
const doorGlb = fixture("hinged-door.glb");
const critter = fixture("jointed-critter.glb");
const worm = fixture("skinned-worm.glb");

/** A GLB of closed axis-aligned boxes, each its own node, in the order `boxes` lists them. */
function boxesGlb(boxes: Box[], extra: Record<string, unknown> = {}): Uint8Array {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const { min, max } of boxes) {
    const start = positions.length / 3;
    for (const z of [min[2]!, max[2]!])
      for (const y of [min[1]!, max[1]!])
        for (const x of [min[0]!, max[0]!]) positions.push(x, y, z);
    for (const face of [
      [0, 2, 3, 1],
      [4, 5, 7, 6],
      [0, 1, 5, 4],
      [2, 6, 7, 3],
      [0, 4, 6, 2],
      [1, 3, 7, 5],
    ]) {
      const [a, b, c, d] = face.map((corner) => start + corner) as [number, number, number, number];
      indices.push(a, b, c, a, c, d);
    }
  }
  const position = Float32Array.from(positions);
  const index = Uint16Array.from(indices);
  const padded = Math.ceil(index.byteLength / 4) * 4;
  const binary = new Uint8Array(position.byteLength + padded);
  binary.set(new Uint8Array(position.buffer));
  binary.set(new Uint8Array(index.buffer), position.byteLength);
  const all = position.reduce(
    (bounds, value, at) => {
      bounds.min[at % 3] = Math.min(bounds.min[at % 3]!, value);
      bounds.max[at % 3] = Math.max(bounds.max[at % 3]!, value);
      return bounds;
    },
    { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
  );
  return writeGlb(
    {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "Piece", mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      buffers: [{ byteLength: binary.length }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: position.byteLength },
        { buffer: 0, byteOffset: position.byteLength, byteLength: index.byteLength },
      ],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: position.length / 3,
          type: "VEC3",
          min: all.min,
          max: all.max,
        },
        { bufferView: 1, componentType: 5123, count: index.length, type: "SCALAR" },
      ],
      ...extra,
    },
    binary,
  );
}

type Glb = {
  scenes: Array<{ nodes: number[] }>;
  nodes: Array<{
    name?: string;
    mesh?: number;
    children?: number[];
    translation?: number[];
    extensions?: {
      OMI_physics_body?: { motion?: { type: string }; collider?: { shape: number } };
    };
  }>;
  meshes: unknown[];
  extensionsUsed?: string[];
  extensions?: {
    OMI_physics_shape?: {
      shapes: Array<{
        type: string;
        box?: { size: number[] };
        convex?: { mesh: number };
        trimesh?: { mesh: number };
        capsule?: { radius: number; height: number };
      }>;
    };
  };
};
const manifest = (bytes: Uint8Array) => parseGlb(bytes).document as Glb;

/** A piece's collision without its nodes' names or the boxes its moving shapes are held to. */
const plain = (collision: ReturnType<typeof addGlbCollision>["collision"]) => {
  const { node: _node, size: _size, ...still } = collision ?? {};
  return collision?.moving
    ? {
        ...still,
        moving: collision.moving.map(
          ({ node: _name, size: _dimensions, min: _min, max: _max, ...rest }) => rest,
        ),
      }
    : still;
};

test("a piece's collision names each node that carries a shape, as the GLB has it", () => {
  for (const [glb, nodes] of [
    [boxesGlb([crate]), [["Collision", undefined]]],
    [
      doorGlb,
      [
        ["Collision", undefined],
        ["leaf collision", "leaf"],
      ],
    ],
    [worm, [["Collision", undefined]]],
  ] as const) {
    const { bytes, collision } = addGlbCollision(glb);
    const told = [
      ...(collision!.shape ? [[collision!.node, undefined]] : []),
      ...(collision!.moving ?? []).map(({ node, part }) => [node, part]),
    ];
    assert.deepEqual(told, nodes);
    assert.deepEqual(
      told.map(([node]) => node),
      manifest(bytes)
        .nodes.filter((node) => node.extensions?.OMI_physics_body)
        .map(({ name }) => name),
    );
  }
});

/** The GLB with one more clip: two keys on one node, half a second apart. */
function withClip(
  bytes: Uint8Array,
  node: string,
  path: "translation" | "rotation" | "scale",
  from: number[],
  to: number[],
  change: (document: Glb) => void = () => {},
): Uint8Array {
  const { document, binary } = parseGlb(bytes) as { document: Glb; binary: Uint8Array };
  const keys = new Uint8Array(Float32Array.from([0, 0.5, ...from, ...to]).buffer);
  const start = Math.ceil(binary.length / 4) * 4;
  const joined = new Uint8Array(start + keys.length);
  joined.set(binary);
  joined.set(keys, start);
  const glb = document as unknown as {
    buffers: Array<{ byteLength: number }>;
    bufferViews: unknown[];
    accessors: unknown[];
    animations: unknown[];
  };
  glb.buffers[0]!.byteLength = joined.length;
  glb.bufferViews.push(
    { buffer: 0, byteOffset: start, byteLength: 8 },
    { buffer: 0, byteOffset: start + 8, byteLength: keys.length - 8 },
  );
  glb.accessors.push(
    { bufferView: glb.bufferViews.length - 2, componentType: 5126, count: 2, type: "SCALAR" },
    {
      bufferView: glb.bufferViews.length - 1,
      componentType: 5126,
      count: 2,
      type: from.length === 4 ? "VEC4" : "VEC3",
    },
  );
  glb.animations.push({
    name: "extra",
    samplers: [{ input: glb.accessors.length - 2, output: glb.accessors.length - 1 }],
    channels: [
      { sampler: 0, target: { node: document.nodes.findIndex((n) => n.name === node), path } },
    ],
  });
  change(document);
  return writeGlb(document, joined);
}

const crate: Box = { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] };
/** A square table: most of its hull is the air under the top. */
const table: Box[] = [
  { min: [-1, 0.9, -1], max: [1, 1, 1] },
  { min: [-1, 0, -1], max: [-0.9, 0.9, -0.9] },
  { min: [0.9, 0, -1], max: [1, 0.9, -0.9] },
  { min: [-1, 0, 0.9], max: [-0.9, 0.9, 1] },
  { min: [0.9, 0, 0.9], max: [1, 0.9, 1] },
];
/** Stepped outline: fills its hull well but not its box. */
const steps: Box[] = [
  { min: [-0.5, 0, -0.5], max: [0.5, 0.5, 0.5] },
  { min: [-0.25, 0.5, -0.25], max: [0.25, 1, 0.25] },
];

test("a solid crate collides as its box, centred on it", () => {
  const { bytes, collision } = addGlbCollision(boxesGlb([crate]));
  assert.deepEqual(plain(collision), { shape: "box" });
  const glb = manifest(bytes);
  assert.deepEqual(glb.extensionsUsed, ["OMI_physics_shape", "OMI_physics_body"]);
  assert.deepEqual(glb.extensions?.OMI_physics_shape?.shapes, [
    { type: "box", box: { size: [1, 1, 1] } },
  ]);
  const node = glb.nodes.at(-1)!;
  assert.equal(node.name, "Collision");
  assert.equal(node.mesh, undefined, "a renderer has nothing to draw on it");
  assert.deepEqual(node.translation, [0, 0.5, 0]);
  assert.deepEqual(node.extensions?.OMI_physics_body, { collider: { shape: 0 } });
  assert.deepEqual(glb.scenes[0]!.nodes, [0, glb.nodes.length - 1]);
});

test("a flat decal collides as a box with some thickness", () => {
  const { bytes, collision } = addGlbCollision(boxesGlb([{ min: [-1, 0, -1], max: [1, 0, 1] }]));
  assert.deepEqual(plain(collision), { shape: "box" });
  assert.deepEqual(
    manifest(bytes).extensions?.OMI_physics_shape?.shapes[0]?.box?.size,
    [2, 0.01, 2],
  );
});

test("a stepped piece collides as its hull, in a mesh no node draws", () => {
  const { bytes, collision } = addGlbCollision(boxesGlb(steps));
  assert.equal(collision?.shape, "convex");
  assert.equal(collision?.points, 12);
  const glb = manifest(bytes);
  const mesh = glb.extensions?.OMI_physics_shape?.shapes[0]?.convex?.mesh;
  assert.equal(mesh, 1);
  assert.equal(glb.meshes.length, 2);
  assert.ok(!glb.nodes.some((node) => node.mesh === mesh));
});

test("a table collides as its triangles, since a hull would fill the air under it", () => {
  const { bytes, collision } = addGlbCollision(boxesGlb(table));
  assert.equal(collision?.shape, "trimesh");
  assert.equal(collision?.triangles, 12 * table.length);
  assert.equal(manifest(bytes).extensions?.OMI_physics_shape?.shapes[0]?.type, "trimesh");
});

test("a triangle mesh above the limit keeps at most 4,000 triangles", () => {
  const blocks: Box[] = [];
  for (let x = 0; x < 19; x++)
    for (let z = 0; z < 19; z++)
      blocks.push({
        min: [x * 0.2, 0, z * 0.2],
        max: [x * 0.2 + 0.05, 0.05 + x * 0.01, z * 0.2 + 0.05],
      });
  const { collision } = addGlbCollision(boxesGlb(blocks), "trimesh");
  assert.equal(collision?.shape, "trimesh");
  assert.ok(collision.triangles! <= 4000 && collision.triangles! > 0);
});

test("wide, low ground follows its surface even when a hull would fill it", () => {
  assert.equal(chooseCollisionShape({ box: 0.6, hull: 0.9 }, [4, 0.3, 4], true), "trimesh");
  // A beam is long and low, but not ground.
  assert.equal(chooseCollisionShape({ box: 0.6, hull: 0.9 }, [2, 0.37, 0.32], true), "convex");
  // A plate is flat and small.
  assert.equal(chooseCollisionShape({ box: 0.6, hull: 0.9 }, [0.3, 0.02, 0.3], true), "convex");
});

test("a shape the model asks for wins over the one that fits", () => {
  assert.equal(addGlbCollision(boxesGlb(table), "box").collision?.shape, "box");
  assert.equal(addGlbCollision(boxesGlb(table), "convex").collision?.shape, "convex");
  assert.equal(addGlbCollision(boxesGlb([crate]), "trimesh").collision?.shape, "trimesh");
  const flat = boxesGlb([{ min: [-1, 0, -1], max: [1, 0, 1] }]);
  assert.equal(addGlbCollision(flat, "convex").collision?.shape, "box");
});

test("a mirrored piece's triangle mesh still faces outward", () => {
  /** The signed volume of the collision mesh: its sign says which way the faces point. */
  const facing = (bytes: Uint8Array) => {
    const { document, binary } = parseGlb(bytes) as {
      document: {
        meshes: Array<{ primitives: Array<{ attributes: { POSITION: number }; indices: number }> }>;
        accessors: Array<{ bufferView: number; count: number; componentType: number }>;
        bufferViews: Array<{ byteOffset?: number }>;
        extensions: { OMI_physics_shape: { shapes: Array<{ trimesh: { mesh: number } }> } };
      };
      binary: Uint8Array;
    };
    const mesh = document.extensions.OMI_physics_shape.shapes[0]!.trimesh.mesh;
    const primitive = document.meshes[mesh]!.primitives[0]!;
    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
    const start = (accessor: number) =>
      document.bufferViews[document.accessors[accessor]!.bufferView]!.byteOffset ?? 0;
    const corner = (vertex: number) =>
      [0, 1, 2].map((axis) =>
        view.getFloat32(start(primitive.attributes.POSITION) + 12 * vertex + 4 * axis, true),
      ) as [number, number, number];
    const indices = document.accessors[primitive.indices]!;
    const index = (at: number) =>
      indices.componentType === 5125
        ? view.getUint32(start(primitive.indices) + 4 * at, true)
        : view.getUint16(start(primitive.indices) + 2 * at, true);
    let volume = 0;
    for (let at = 0; at + 2 < indices.count; at += 3) {
      const [a, b, c] = [corner(index(at)), corner(index(at + 1)), corner(index(at + 2))];
      volume +=
        a[0] * (b[1] * c[2] - b[2] * c[1]) -
        a[1] * (b[0] * c[2] - b[2] * c[0]) +
        a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    return Math.sign(volume);
  };
  const plain = addGlbCollision(boxesGlb(table), "trimesh").bytes;
  const mirrored = addGlbCollision(
    boxesGlb(table, { nodes: [{ name: "Piece", mesh: 0, scale: [-1, 1, 1] }] }),
    "trimesh",
  ).bytes;
  assert.notEqual(facing(plain), 0);
  assert.equal(facing(mirrored), facing(plain));
});

test("collision turned off, or a piece that brings its own, leaves the GLB untouched", () => {
  const still = boxesGlb([crate]);
  for (const [bytes, setting] of [
    [still, "none"],
    [doorGlb, "none"],
    [boxesGlb([crate], { extensions: { OMI_physics_shape: { shapes: [] } } }), undefined],
  ] as const) {
    const result = addGlbCollision(bytes, setting);
    assert.equal(result.bytes, bytes);
    assert.equal(result.collision, undefined);
    assert.ok(result.without);
  }
});

/**
 * One primitive per box, each with its own accessors as Blender exports them; those
 * listed in `cards` are drawn with a double-sided alpha MASK material.
 */
function cardsGlb(boxes: Box[], cards: number[], material = "CatKit cards: Leaves"): Uint8Array {
  type Part = {
    document: {
      bufferViews: Array<{ byteLength: number }>;
      accessors: Array<Record<string, unknown>>;
    };
    binary: Uint8Array;
  };
  const parts = boxes.map((box) => parseGlb(boxesGlb([box])) as unknown as Part);
  const bufferViews: unknown[] = [];
  const accessors: unknown[] = [];
  let offset = 0;
  for (const { document } of parts) {
    for (const view of document.bufferViews) {
      bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: view.byteLength });
      offset += Math.ceil(view.byteLength / 4) * 4;
    }
    for (const accessor of document.accessors)
      accessors.push({
        ...accessor,
        bufferView: bufferViews.length - 2 + (accessor.bufferView as number),
      });
  }
  const binary = new Uint8Array(offset);
  let at = 0;
  for (const { document, binary: part } of parts) {
    let from = 0;
    for (const view of document.bufferViews) {
      binary.set(part.subarray(from, from + view.byteLength), at);
      from += view.byteLength;
      at += Math.ceil(view.byteLength / 4) * 4;
    }
  }
  return writeGlb(
    {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "Piece", mesh: 0 }],
      materials: [{ name: "Bark" }, { name: material, alphaMode: "MASK", doubleSided: true }],
      meshes: [
        {
          primitives: boxes.map((_, index) => ({
            attributes: { POSITION: index * 2 },
            indices: index * 2 + 1,
            material: cards.includes(index) ? 1 : 0,
          })),
        },
      ],
      buffers: [{ byteLength: binary.length }],
      bufferViews,
      accessors,
    },
    binary,
  );
}

const trunk: Box = { min: [-0.125, 0, -0.125], max: [0.125, 2, 0.125] };
const crown: Box = { min: [-1, 1.5, -1], max: [1, 3, 1] };

test("cutout cards are left out of the shape that fits: a tree collides as its trunk", () => {
  const tree = addGlbCollision(cardsGlb([trunk, crown], [1]));
  assert.deepEqual(plain(tree.collision), { shape: "box", fitted: trunk });
  assert.deepEqual(manifest(tree.bytes).extensions?.OMI_physics_shape?.shapes, [
    { type: "box", box: { size: [0.25, 2, 0.25] } },
  ]);
  // A tuft of nothing but cards has none; a shape chosen by hand still covers everything.
  const grass = addGlbCollision(cardsGlb([crown], [0]));
  assert.equal(grass.collision, undefined);
  assert.match(grass.without!, /cutout cards/);
  assert.deepEqual(plain(addGlbCollision(cardsGlb([trunk, crown], [1]), "box").collision), {
    shape: "box",
  });
});

test("a cutout that isn't a card material is solid: a PS1 atlas with a hole still collides", () => {
  // catkit_psx_material exports double-sided MASK as soon as its atlas has a hole, on
  // crates and gates that are solid; only catkit_cutout_material's cards are left out.
  const crateOnHoledAtlas = cardsGlb([crown], [0], "PSX atlas");
  assert.deepEqual(plain(addGlbCollision(crateOnHoledAtlas).collision), { shape: "box" });
  const gate = addGlbCollision(cardsGlb([trunk, crown], [1], "PSX atlas"));
  assert.equal(gate.collision?.fitted, undefined);
  assert.deepEqual(
    manifest(gate.bytes).extensions?.OMI_physics_shape?.shapes,
    manifest(addGlbCollision(cardsGlb([trunk, crown], [])).bytes).extensions?.OMI_physics_shape
      ?.shapes,
  );
});

test("a piece whose clips move nothing collides as a static piece", () => {
  const { collision } = addGlbCollision(
    boxesGlb([crate], {
      animations: [{ channels: [], samplers: [] }],
      skins: [{ joints: [0] }],
    }),
  );
  assert.deepEqual(plain(collision), { shape: "box" });
});

test("a door's frame stays a static shape and its leaf's shape swings on the hinge", () => {
  const { bytes, collision } = addGlbCollision(doorGlb);
  // The frame is open in the middle; the handle sticks out of the leaf it rides on.
  assert.deepEqual(plain(collision), {
    shape: "trimesh",
    triangles: 36,
    moving: [{ part: "leaf", shape: "convex", points: 16 }],
  });
  const glb = manifest(bytes);
  const still = glb.nodes.find((node) => node.name === "Collision")!;
  assert.deepEqual(still.extensions?.OMI_physics_body, { collider: { shape: 0 } });
  assert.ok(glb.scenes[0]!.nodes.includes(glb.nodes.indexOf(still)));
  const leaf = glb.nodes.find((node) => node.name === "leaf collision")!;
  // No motion: a static body goes where its node goes.
  assert.deepEqual(leaf.extensions?.OMI_physics_body, { collider: { shape: 1 } });
  assert.equal(leaf.mesh, undefined);
  // On the joint the clips turn, so it follows the leaf and the handle riding on it.
  const joint = glb.nodes.find((node) => node.children?.includes(glb.nodes.indexOf(leaf)));
  assert.equal(joint?.name, "leaf_joint");
  assert.deepEqual(
    glb.extensions?.OMI_physics_shape?.shapes.map((shape) => shape.type),
    ["trimesh", "convex"],
  );
});

test("a part a clip scales to nothing gets no shape, and neither does what rides on it", () => {
  // A leaf that pops in from nothing: its body would have no size.
  const pop = withClip(doorGlb, "leaf_joint", "scale", [0, 0, 0], [1, 1, 1]);
  const { bytes, collision } = addGlbCollision(pop);
  assert.deepEqual(plain(collision), { shape: "trimesh", triangles: 36, vanishing: ["leaf"] });
  assert.ok(!manifest(bytes).nodes.some((node) => node.name === "leaf collision"));
  // A squash that only resizes it keeps its shape.
  const squash = withClip(doorGlb, "leaf_joint", "scale", [1, 1, 1], [1.2, 0.8, 1.2]);
  assert.deepEqual(
    addGlbCollision(squash).collision?.moving?.map((item) => item.part),
    ["leaf"],
  );
  // A piece that is nothing else has no collision, and says why.
  const gone = withClip(critter, "CatKit rig", "scale", [1, 1, 1], [0, 0, 0]);
  assert.match(addGlbCollision(gone).without ?? "", /scale to nothing/);
});

test("a shape is named after the part it covers, not a child that moves by itself", () => {
  // The handle's mesh hangs straight from the leaf's joint, listed first, and twists.
  const twist = withClip(
    doorGlb,
    "handle",
    "rotation",
    [0, 0, 0, 1],
    [0, 0.7071, 0, 0.7071],
    (glb) => {
      const index = (name: string) => glb.nodes.findIndex((node) => node.name === name);
      glb.nodes[index("handle_joint")]!.children = [];
      glb.nodes[index("leaf_joint")]!.children = [index("handle"), index("leaf")];
    },
  );
  const { collision } = addGlbCollision(twist);
  assert.deepEqual(collision?.moving?.map((item) => item.part).sort(), ["handle", "leaf"]);
});

test("a moving shape records the box around what it covers at rest", () => {
  const leaf = addGlbCollision(doorGlb).collision!.moving![0]!;
  assert.equal(leaf.min!.length, 3);
  // A door leaf: tall, about a metre wide, and thin.
  const size = leaf.max!.map((high, axis) => high - leaf.min![axis]!);
  assert.ok(size[1]! > 1.5 && size[0]! > 0.5 && size[0]! < 1.5, `size ${size}`);
});

test("a box on the origin still says where it is, so a static piece's bytes don't change", () => {
  const { bytes } = addGlbCollision(boxesGlb([{ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }]));
  assert.deepEqual(manifest(bytes).nodes.at(-1)!.translation, [0, 0, 0]);
});

test("a moving part never collides as a triangle mesh", () => {
  const moving = (setting?: "box" | "convex" | "trimesh") =>
    plain(addGlbCollision(doorGlb, setting).collision);
  assert.deepEqual(moving("box"), { shape: "box", moving: [{ part: "leaf", shape: "box" }] });
  assert.equal(moving("trimesh")?.shape, "trimesh");
  assert.equal(moving("trimesh")?.moving?.[0]?.shape, "convex");
  assert.equal(moving("convex")?.shape, "convex");
  assert.equal(moving("convex")?.moving?.[0]?.shape, "convex");
});

test("a jointed critter whose every part moves has no static shape", () => {
  const { bytes, collision } = addGlbCollision(critter);
  assert.equal(collision?.shape, undefined);
  assert.deepEqual(
    collision?.moving?.map(({ part, shape }) => [part, shape]),
    [
      ["body", "box"],
      ["head", "box"],
      ["leg_l", "box"],
      ["leg_r", "box"],
    ],
  );
  const glb = manifest(bytes);
  assert.ok(!glb.nodes.some((node) => node.name === "Collision"));
  // A leg's box, placed under its joint, stands where the leg does at rest.
  const leg = glb.extensions!.OMI_physics_shape!.shapes[2]!.box!.size;
  assert.deepEqual(
    leg.map((side) => Math.round(side * 1000) / 1000),
    [0.1, 0.3, 0.1],
  );
});

test("a skinned worm gets a capsule on its root, sized from its rest pose", () => {
  const { bytes, collision } = addGlbCollision(worm);
  assert.deepEqual(plain(collision), { moving: [{ shape: "capsule" }] });
  // What the pack check holds the capsule's height to.
  assert.ok(
    Math.abs(collision!.moving![0]!.max![1]! - collision!.moving![0]!.min![1]! - 1.045) < 1e-6,
  );
  const glb = manifest(bytes);
  const capsule = glb.extensions!.OMI_physics_shape!.shapes[0]!.capsule!;
  assert.ok(Math.abs(capsule.radius - 0.12) < 1e-6, `radius ${capsule.radius}`);
  assert.ok(Math.abs(capsule.height - 1.045) < 1e-6, `height ${capsule.height}`);
  const body = glb.nodes.at(-1)!;
  assert.equal(body.name, "Collision");
  assert.deepEqual(body.extensions?.OMI_physics_body, {
    motion: { type: "kinematic" },
    collider: { shape: 0 },
  });
  assert.ok(glb.scenes[0]!.nodes.includes(glb.nodes.length - 1));
  assert.ok(Math.abs(body.translation![1]! - 1.045 / 2) < 1e-6);
  // Asked for, a box or a hull; a triangle mesh can't move, so it gets the hull.
  assert.equal(addGlbCollision(worm, "box").collision?.moving?.[0]?.shape, "box");
  assert.equal(addGlbCollision(worm, "convex").collision?.moving?.[0]?.shape, "convex");
  assert.equal(addGlbCollision(worm, "trimesh").collision?.moving?.[0]?.shape, "convex");
});

test("a capsule leaves out arms held out, and a body wider than it is tall gets none", () => {
  /** Points on rings round a vertical axis, one ring per height. */
  const rings = (heights: number[], radius: (height: number) => number) => {
    const positions: number[] = [];
    for (const y of heights)
      for (let step = 0; step < 8; step++) {
        const angle = (step / 8) * Math.PI * 2;
        positions.push(Math.cos(angle) * radius(y), y, Math.sin(angle) * radius(y));
      }
    return { positions, triangles: [] };
  };
  const heights = Array.from({ length: 33 }, (_, step) => (step / 32) * 1.8);
  // Shoulders at 1.4 m reach 0.8 m out; the rest of the body is 0.2 m round.
  const person = rings(heights, (y) => (Math.abs(y - 1.4) < 0.05 ? 0.8 : 0.2));
  const fitted = fitCapsule(person, { min: [-0.8, 0, -0.8], max: [0.8, 1.8, 0.8] });
  assert.ok(fitted && Math.abs(fitted.radius - 0.2) < 1e-6, `radius ${fitted?.radius}`);
  assert.equal(fitted.height, 1.8);
  // A long, low creature: half a metre tall, its legs a metre and a half apart.
  const long = rings([0, 0.25, 0.5], () => 0.75);
  assert.equal(fitCapsule(long, { min: [-0.75, 0, -0.75], max: [0.75, 0.5, 0.75] }), undefined);
});

test("a GLB with no geometry to read gets none", () => {
  const empty = writeGlb({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }] });
  assert.ok(addGlbCollision(empty).without);
});

test("the same GLB always gives the same bytes", () => {
  for (const glb of [boxesGlb([crate]), boxesGlb(steps), boxesGlb(table)])
    assert.deepEqual(addGlbCollision(glb).bytes, addGlbCollision(glb).bytes);
});

test("the original chunks stay as they were", () => {
  const glb = boxesGlb(steps);
  const before = parseGlb(glb);
  const after = parseGlb(addGlbCollision(glb).bytes);
  assert.deepEqual(after.binary!.subarray(0, before.binary!.length), before.binary);
  assert.equal(manifest(addGlbCollision(glb).bytes).nodes[0]!.name, "Piece");
});
