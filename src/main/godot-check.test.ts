import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parseGlb, writeGlb } from "../shared/glb.ts";
import { inspectGlbComplexity } from "../shared/glb-complexity.ts";
import { checkPiece, GODOT_VERSION, type GodotMeasurement } from "../shared/pack-check.ts";
import { addGlbCollision } from "./glb-collision.ts";
import { mergeGlbParts } from "./glb-parts.ts";
import { godotVersion, measureInGodot, validateGodotVersion } from "./godot-check.ts";
import {
  addModel,
  addRevision,
  checkPack,
  createPack,
  latestPackCheck,
  packFile,
  updateModel,
  updateModelReviews,
} from "./store.ts";

const cart = fs.readFileSync(new URL("../../fixtures/cart.glb", import.meta.url));
const critter = fs.readFileSync(new URL("../../fixtures/jointed-critter.glb", import.meta.url));
const expressiveHead = fs.readFileSync(
  new URL("../../fixtures/expressive-head.glb", import.meta.url),
);
const worm = fs.readFileSync(new URL("../../fixtures/skinned-worm.glb", import.meta.url));
const adult = fs.readFileSync(new URL("../../fixtures/humanoid-adult.glb", import.meta.url));
const chibi = fs.readFileSync(new URL("../../fixtures/humanoid-chibi.glb", import.meta.url));
const door = fs.readFileSync(new URL("../../fixtures/hinged-door.glb", import.meta.url));
const godot = process.env.CATKIT_GODOT || "godot";
const blender = process.env.CATKIT_BLENDER || "blender";
const skip =
  spawnSync(godot, ["--version"], { encoding: "utf8" }).stdout?.trim() === GODOT_VERSION
    ? false
    : `Godot ${GODOT_VERSION} is not installed`;
let directory: string;
let previous: string | undefined;

beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-godot-test-"));
  process.env.CATKIT_DATA_DIR = directory;
});

afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

/** Wraps the GLB's scene in a parent node with the given transform. */
function transformed(
  bytes: Buffer,
  transform: { rotation?: number[]; translation?: number[] },
): Buffer {
  const { document, binary } = parseGlb(bytes) as {
    document: { scenes: Array<{ nodes: number[] }>; nodes: object[] };
    binary: Uint8Array;
  };
  const scene = document.scenes[0]!;
  document.nodes.push({ name: "Transform", children: scene.nodes, ...transform });
  scene.nodes = [document.nodes.length - 1];
  const json = Buffer.from(JSON.stringify(document));
  const jsonChunk = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, " ")]);
  const header = (length: number, kind: string) => {
    const bytes = Buffer.alloc(8);
    bytes.writeUInt32LE(length, 0);
    bytes.write(kind, 4, "latin1");
    return bytes;
  };
  const body = Buffer.concat([
    header(jsonChunk.length, "JSON"),
    jsonChunk,
    header(binary.length, "BIN\0"),
    binary,
  ]);
  const glb = Buffer.alloc(12);
  glb.write("glTF", 0, "latin1");
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([glb, body]);
}

function withGodot<T>(binary: string, work: () => Promise<T>): Promise<T> {
  const old = process.env.CATKIT_GODOT;
  process.env.CATKIT_GODOT = binary;
  return work().finally(() => {
    if (old === undefined) delete process.env.CATKIT_GODOT;
    else process.env.CATKIT_GODOT = old;
  });
}

test("the check refuses any Godot build except the pinned one", async () => {
  assert.equal(validateGodotVersion(`${GODOT_VERSION}\r\n`), GODOT_VERSION);
  assert.throws(
    () => validateGodotVersion("4.7.1.stable.official.aaaaaaaaa\r\n"),
    /needs Godot 4\.7\.2\.stable\.official\.ed1daf0bf.*4\.7\.1/,
  );
  await withGodot(path.join(directory, "missing"), () =>
    assert.rejects(godotVersion(), /Godot was not found.*CATKIT_GODOT/),
  );
});

test("Godot reports import errors for each piece", { skip }, async () => {
  const broken = path.join(directory, "broken.glb");
  fs.writeFileSync(broken, "not a model");
  const good = path.join(directory, "cart.glb");
  fs.writeFileSync(good, cart);
  const { version, measurements } = await measureInGodot([
    { id: "broken", file: broken },
    { id: "cart", file: good },
  ]);
  assert.equal(version, GODOT_VERSION);
  assert.equal(measurements[0]!.id, "broken");
  assert.ok(measurements[0]!.importErrors.length > 0);
  assert.equal(measurements[0]!.triangles, undefined);
  assert.deepEqual(measurements[1]!.importErrors, []);
  assert.equal(measurements[1]!.triangles, inspectGlbComplexity(cart).triangles);
});

test("a model whose text only Godot could read isn't given to it", { skip }, async () => {
  const pack = createPack("Lenient");
  const model = addModel(pack.id, "Cart");
  const saved = addRevision(pack.id, model.id, cart, "blender", "Built");
  updateModel(pack.id, model.id, { status: "ready" });
  // A comma too many, which Godot passes over: it would then open the picture.
  const outside = path.join(directory, "outside.png");
  const body = `{"asset":{"version":"2.0"},"images":[{"uri":${JSON.stringify(outside)}},]}`;
  const json = Buffer.from(body.padEnd(Math.ceil(body.length / 4) * 4));
  const header = Buffer.from("glTF\u0002\0\0\0\0\0\0\0\0\0\0\0JSON", "latin1");
  header.writeUInt32LE(20 + json.length, 8);
  header.writeUInt32LE(json.length, 12);
  const file = saved.models[0]!.revisions[0]!.path;
  fs.writeFileSync(packFile(pack.id, file), Buffer.concat([header, json]));
  const [checked] = (await checkPack(pack.id)).pieces;
  assert.deepEqual(checked!.importErrors, ["Cart is damaged or isn't a GLB."]);
});

test("Godot imports the collision a release adds, and it fits the mesh", { skip }, async () => {
  const pack = createPack("Collision");
  const add = (name: string, patch = {}) => {
    const model = addModel(pack.id, name);
    addRevision(pack.id, model.id, cart, "blender", "Built");
    updateModel(pack.id, model.id, { status: "ready", ...patch });
    return name;
  };
  const shapes = {
    [add("Fitted")]: undefined,
    [add("As box", { collision: "box" })]: "box",
    [add("As hull", { collision: "convex" })]: "convex",
    [add("As triangles", { collision: "trimesh" })]: "trimesh",
    [add("Off", { collision: "none" })]: undefined,
  };
  const report = await checkPack(pack.id);
  for (const piece of report.pieces) {
    assert.deepEqual(
      piece.issues.filter((issue) => /collision/i.test(issue)),
      [],
      piece.name,
    );
    if (shapes[piece.name]) assert.equal(piece.collision?.shape, shapes[piece.name], piece.name);
  }
  const named = (name: string) => report.pieces.find((piece) => piece.name === name)!;
  assert.ok(named("Fitted").collision, "a fitted shape was chosen");
  assert.equal(named("Off").collision, undefined);
});

test("Godot plays expressions from the GLB and its FBX copy", { skip }, async () => {
  const pack = createPack("Expressions");
  const model = addModel(pack.id, "Talking head");
  addRevision(pack.id, model.id, expressiveHead, "blender", "Built");
  updateModel(pack.id, model.id, { status: "ready" });
  const report = await checkPack(pack.id);
  const [piece] = report.pieces;
  assert.deepEqual(
    piece!.issues.filter((issue) => /clip|FBX|moves nothing|express/i.test(issue)),
    [],
  );
  assert.deepEqual(piece!.clips?.map((clip) => [clip.name, clip.fbx]).sort(), [
    ["blink", true],
    // Holds a weight: Godot must not count it for nod, the clip after it, in the GLB alone.
    ["grin", true],
    ["nod", true],
    ["talk", true],
  ]);
});

test(
  "a door's leaf collision swings with the leaf in the pack check",
  {
    skip:
      skip || (spawnSync(blender, ["--version"]).status === 0 ? false : "Blender is not installed"),
    timeout: 180_000,
  },
  async () => {
    const pack = createPack("Door");
    const model = addModel(pack.id, "Door");
    addRevision(pack.id, model.id, door, "blender", "Open and close");
    updateModel(pack.id, model.id, { status: "ready" });
    const [checked] = (await checkPack(pack.id)).pieces;
    assert.deepEqual(checked!.importErrors, []);
    const { min: _min, max: _max, size: leafSize, ...leaf } = checked!.collision!.moving![0]!;
    const { size, ...collision } = checked!.collision!;
    const rounded = (sides?: number[]) => sides?.map((side) => +side.toFixed(4));
    assert.deepEqual(rounded(size), [1.24, 2.2, 0.2]);
    assert.equal(leafSize?.length, 3);
    assert.deepEqual(
      { ...collision, moving: [leaf] },
      {
        shape: "trimesh",
        node: "Collision",
        triangles: 36,
        moving: [{ part: "leaf", node: "leaf collision", shape: "convex", points: 16 }],
      },
    );
    assert.deepEqual(
      checked!.issues.filter((issue) => /collision/i.test(issue)),
      [],
    );
    assert.deepEqual(
      checked!.clips?.map((clip) => [clip.name, Math.round(clip.turn!)]),
      [
        ["close", 100],
        ["open", 100],
      ],
    );
  },
);

/**
 * Closes and opens a door four ways, and says each time what stands in the doorway: what a
 * ray hits there and where the leaf now is, and how far a walking character gets.
 */
const DOORWAY = `extends SceneTree
var place := Transform3D.IDENTITY
var leaf: Node3D
var middle: Vector3

func ray(from: Vector3, to: Vector3) -> String:
	var hit := root.world_3d.direct_space_state.intersect_ray(
		PhysicsRayQueryParameters3D.create(place * from, place * to))
	return String(hit.collider.name) if hit else "nothing"

func state() -> Array:
	for tick in 3:
		await physics_frame
	var now := place.affine_inverse() * leaf.global_transform * middle
	var across := (place.affine_inverse().basis * leaf.global_basis * Vector3(0, 0, 0.5))
	var walker := CharacterBody3D.new()
	var shape := CollisionShape3D.new()
	shape.shape = CapsuleShape3D.new()
	shape.shape.radius = 0.2
	shape.shape.height = 1.2
	walker.add_child(shape)
	walker.motion_mode = CharacterBody3D.MOTION_MODE_FLOATING
	walker.transform = place * Transform3D(Basis(), Vector3(0.1, 1, 1.2))
	root.add_child(walker)
	for tick in 72:
		walker.velocity = place.basis * Vector3(0, 0, -2)
		walker.move_and_slide()
		await physics_frame
	var through := (place.affine_inverse() * walker.position).z < -1.0
	walker.free()
	return [ray(Vector3(0.1, 1, 1), Vector3(0.1, 1, -1)), ray(now + across, now - across), through]

func _initialize() -> void:
	await physics_frame
	var found := {}
	for how: String in ["clip", "code", "moved, then clip", "moved, then code"]:
		var document := GLTFDocument.new()
		var gltf := GLTFState.new()
		document.append_from_file(OS.get_cmdline_user_args()[0], gltf)
		var door: Node3D = document.generate_scene(gltf)
		root.add_child(door)
		leaf = door.find_child("leaf", true, false)
		middle = (leaf as MeshInstance3D).get_aabb().get_center()
		await physics_frame
		place = Transform3D.IDENTITY
		if how.begins_with("moved"):
			place = Transform3D(Basis(Vector3.UP, 1.1), Vector3(5, 1, 3))
			door.transform = place
		var closed: Array = await state()
		if how.ends_with("clip"):
			var player: AnimationPlayer = door.find_children("*", "AnimationPlayer")[0]
			player.play("open")
			await player.animation_finished
		else:
			leaf.rotation_degrees.y -= 100
		found[how] = {"closed": closed, "open": await state()}
		door.free()
	print("FOUND ", JSON.stringify(found))
	quit()
`;

test("an opened door lets a character through, however it was opened", { skip }, () => {
  const project = path.join(directory, "game");
  fs.mkdirSync(project);
  const file = path.join(project, "door.glb");
  fs.writeFileSync(file, addGlbCollision(mergeGlbParts(door)).bytes);
  fs.writeFileSync(path.join(project, "doorway.gd"), DOORWAY);
  const each = {
    closed: ["leaf collision", "leaf collision", false],
    open: ["nothing", "leaf collision", true],
  };
  for (const engine of ["Jolt Physics", "GodotPhysics3D"]) {
    fs.writeFileSync(
      path.join(project, "project.godot"),
      `config_version=5\n[physics]\n3d/physics_engine="${engine}"\n`,
    );
    const { stdout, stderr } = spawnSync(
      godot,
      ["--headless", "--fixed-fps", "60", "--path", project, "-s", "doorway.gd", "--", file],
      {
        encoding: "utf8",
        timeout: 60_000,
        env: {
          ...process.env,
          XDG_CONFIG_HOME: path.join(directory, "config"),
          XDG_DATA_HOME: path.join(directory, "data"),
          XDG_CACHE_HOME: path.join(directory, "cache"),
        },
      },
    );
    const found = /^FOUND (.*)$/m.exec(stdout)?.[1];
    assert.ok(found, stdout + stderr);
    assert.deepEqual(
      JSON.parse(found),
      { clip: each, code: each, "moved, then clip": each, "moved, then code": each },
      engine,
    );
  }
});

test("the check fails a moving part's collision that isn't on its part", { skip }, async () => {
  const { bytes, collision } = addGlbCollision(door);
  const { document, binary } = parseGlb(bytes) as {
    document: { nodes: Array<{ name: string; children?: number[] }> };
    binary: Uint8Array;
  };
  const follows = path.join(directory, "door.glb");
  fs.writeFileSync(follows, bytes);
  // Moved from the leaf's joint to a post's, where it never swings.
  const shape = document.nodes.findIndex((node) => node.name === "leaf collision");
  for (const node of document.nodes)
    if (node.children) node.children = node.children.filter((child) => child !== shape);
  document.nodes.find((node) => node.name === "post_l_joint")!.children!.push(shape);
  const strays = path.join(directory, "strays.glb");
  fs.writeFileSync(strays, writeGlb(document, binary));
  // On its joint, but 15 cm from where the leaf stands: it follows, from the wrong place.
  const misplaced = parseGlb(bytes) as {
    document: { nodes: Array<{ name: string; matrix?: number[]; translation?: number[] }> };
    binary: Uint8Array;
  };
  const off = misplaced.document.nodes.find((node) => node.name === "leaf collision")!;
  if (off.matrix) off.matrix = off.matrix.map((entry, at) => (at === 12 ? entry + 0.15 : entry));
  else
    off.translation = [
      (off.translation?.[0] ?? 0) + 0.15,
      ...(off.translation ?? [0, 0, 0]).slice(1),
    ];
  const shifted = path.join(directory, "shifted.glb");
  fs.writeFileSync(shifted, writeGlb(misplaced.document, misplaced.binary));
  // On a body that syncs to physics, the node swings and what others bump into doesn't.
  const synced = parseGlb(bytes) as {
    document: {
      nodes: Array<{ name: string; extensions?: { OMI_physics_body: { motion?: object } } }>;
    };
    binary: Uint8Array;
  };
  synced.document.nodes.find(
    (node) => node.name === "leaf collision",
  )!.extensions!.OMI_physics_body.motion = { type: "kinematic" };
  const stays = path.join(directory, "stays.glb");
  fs.writeFileSync(stays, writeGlb(synced.document, synced.binary));
  const { measurements } = await measureInGodot([
    { id: "follows", file: follows },
    { id: "strays", file: strays },
    { id: "shifted", file: shifted },
    { id: "stays", file: stays },
  ]);
  const { body, drift } = measurements[3]!.collision!.shapes.find(({ part }) => part)!;
  assert.equal(body, "AnimatableBody3D");
  assert.ok(drift!.turn > 90, `turned ${drift!.turn}° away`);
  const piece = {
    modelId: "door",
    name: "Door",
    revisionId: "door",
    file: follows,
    triangleBudget: { triangles: 25_000, source: "default" as const },
    collision: collision!,
  };
  assert.deepEqual(
    checkPiece(piece, measurements[0]!).issues.filter((issue) => /collision/i.test(issue)),
    [],
  );
  // The leaf is found by name, so a shape left behind on a post is seen to stray.
  const left = checkPiece(piece, measurements[1]!);
  assert.equal(left.status, "fail");
  assert.match(left.issues.join("\n"), /The collision on leaf strays .* from it in (open|close)\./);
  assert.match(
    checkPiece(piece, measurements[2]!).issues.join("\n"),
    /The collision on leaf is 1[45]\.\d cm off what it covers at rest/,
  );
});

test("a pack check covers finished pieces and is saved with the pack", { skip }, async () => {
  const pack = createPack("Godot check");
  const add = (name: string, bytes: Buffer, ready = true) => {
    const model = addModel(pack.id, name);
    const revision = addRevision(pack.id, model.id, bytes, "import", name).models.find(
      (item) => item.id === model.id,
    )!.selectedRevisionId!;
    if (ready) updateModel(pack.id, model.id, { status: "ready" });
    return { modelId: model.id, revision };
  };
  const upright = add("Cart", cart);
  const sunk = add("Sunk cart", transformed(cart, { translation: [0, -0.05, 0] }));
  const s = Math.SQRT1_2;
  const tipped = add("Tipped cart", transformed(cart, { rotation: [0, 0, s, s] }));
  add("Draft cart", cart, false);

  const report = await checkPack(pack.id);
  assert.equal(report.godotVersion, GODOT_VERSION);
  assert.ok(!Number.isNaN(Date.parse(report.checkedAt)));
  assert.deepEqual(
    report.pieces.map((item) => [item.name, item.revisionId]),
    [
      ["Cart", upright.revision],
      ["Sunk cart", sunk.revision],
      ["Tipped cart", tipped.revision],
    ],
  );
  assert.deepEqual(
    report.skipped.map((item) => item.name),
    ["Draft cart"],
  );
  const [first, second, third] = report.pieces;
  assert.equal(first!.triangles, inspectGlbComplexity(cart).triangles);
  assert.equal(first!.materials, 1);
  assert.equal(first!.baseHeight, 0);
  assert.equal(first!.lyingOnSide, false);
  assert.match(second!.issues.join("\n"), /Base is 5\.0 cm below the origin/);
  assert.equal(second!.status, "fail");
  assert.equal(third!.lyingOnSide, true);
  assert.deepEqual(latestPackCheck(pack.id), report);
});

const piece = {
  modelId: "critter",
  name: "Critter",
  revisionId: "v1",
  file: "critter.glb",
  triangleBudget: { triangles: 25_000, source: "default" as const },
  clips: [
    { name: "walk", seconds: 1, loop: true },
    { name: "die", seconds: 1, loop: false },
  ],
};
const measured = (clips: NonNullable<GodotMeasurement["clips"]>): GodotMeasurement => ({
  id: "v1",
  importErrors: [],
  triangles: 48,
  materials: 1,
  min: [-0.2, 0, -0.15],
  max: [0.2, 0.9, 0.15],
  baseSupport: 0.03,
  sideSupport: 0.03,
  clips,
});
const played = (
  name: string,
  extra: Partial<NonNullable<GodotMeasurement["clips"]>[number]> = {},
) => ({
  name,
  seconds: 1,
  tracks: 3,
  move: 0.1,
  turn: 30,
  lowest: 0,
  errors: [],
  ...extra,
});

test("the check reports a root with a different name", () => {
  const result = checkPiece(piece, { ...measured([]), rootName: "Temporary" });
  assert.match(result.issues.join(" "), /Temporary.*critter/);
  const fbx = checkPiece(piece, measured([]), { ...measured([]), rootName: "Unexpected" });
  assert.match(fbx.issues.join(" "), /FBX.*Unexpected.*critter/);
});

test("every clip must play and move in Godot, from the GLB and the FBX copy", () => {
  const good = checkPiece(piece, measured([played("walk"), played("die")]), {
    ...measured([played("walk"), played("die")]),
    id: "v1.fbx",
  });
  assert.equal(good.status, "pass");
  assert.deepEqual(
    good.clips?.map((clip) => [clip.name, clip.loop, clip.fbx]),
    [
      ["walk", true, true],
      ["die", false, true],
    ],
  );

  const broken = checkPiece(
    piece,
    measured([
      played("walk", { move: 0, turn: 0, errors: ["Couldn't resolve track"] }),
      played("die", { lowest: -0.06, seconds: 1.5 }),
    ]),
    { ...measured([played("walk")]), id: "v1.fbx" },
  );
  assert.equal(broken.status, "fail");
  assert.deepEqual(broken.issues, [
    "Godot reported 1 error playing walk.",
    "walk moves nothing in Godot.",
    "The FBX copy has no die clip.",
    "die takes a part 6.0 cm below the ground.",
    "die lasts 1.5 s in Godot but 1 s in the GLB.",
  ]);
  assert.deepEqual(broken.importErrors, ["walk: Couldn't resolve track"]);

  const missing = checkPiece(piece, measured([played("walk")]), {
    error: "Blender is not installed",
  });
  assert.deepEqual(missing.issues, [
    "Could not make the FBX copy: Blender is not installed",
    "Godot did not import the die clip.",
  ]);
  assert.equal(missing.clips?.[1]?.move, null);
});

test(
  "a pack check plays a jointed model's clips from its GLB and its FBX copy",
  {
    skip:
      skip || (spawnSync(blender, ["--version"]).status === 0 ? false : "Blender is not installed"),
    timeout: 180_000,
  },
  async () => {
    const pack = createPack("Jointed check");
    const model = addModel(pack.id, "Critter");
    addRevision(pack.id, model.id, critter, "blender", "Walk, hit and die");
    updateModel(pack.id, model.id, { status: "ready" });
    const [checked] = (await checkPack(pack.id)).pieces;
    // The box critter stands on two small feet, which reads as lying on a side.
    assert.deepEqual(checked!.issues, [
      "Looks like it is lying on its side: a side is flatter than the base.",
    ]);
    assert.equal(checked!.status, "warn");
    assert.deepEqual(checked!.importErrors, []);
    assert.deepEqual(
      checked!.clips?.map((clip) => [clip.name, clip.loop, clip.fbx]),
      [
        ["die", false, true],
        ["hit", false, true],
        ["walk", true, true],
      ],
    );
    for (const clip of checked!.clips!) assert.ok(clip.move! > 0.03 || clip.turn! > 15, clip.name);
    assert.equal(checked!.dimensions?.[1], 0.875);
    // Every part moves, so each has its own box, and they stayed on their parts.
    assert.deepEqual(
      checked!.collision?.moving?.map((item) => item.part),
      ["body", "head", "leg_l", "leg_r"],
    );
  },
);

test(
  "a pack check bends a skinned model's mesh as its clips play",
  {
    skip:
      skip || (spawnSync(blender, ["--version"]).status === 0 ? false : "Blender is not installed"),
    timeout: 180_000,
  },
  async () => {
    const pack = createPack("Skinned check");
    const model = addModel(pack.id, "Worm");
    addRevision(pack.id, model.id, worm, "blender", "Sway and die");
    updateModel(pack.id, model.id, { status: "ready" });
    const [checked] = (await checkPack(pack.id)).pieces;
    assert.deepEqual(checked!.importErrors, []);
    const clips = checked!.clips!;
    assert.deepEqual(
      clips.map((clip) => [clip.name, clip.loop, clip.fbx]),
      [
        ["die", false, true],
        ["sway", true, true],
      ],
    );
    // Bones carry the motion; the mesh's own node never moves.
    const sway = clips.find((clip) => clip.name === "sway")!;
    assert.ok(Math.abs(sway.turn! - 60) < 1, `sway turns ${sway.turn}`);
    // Halfway through tipping over, the bent body's base edge dips 1 cm below the
    // ground, as in CatKit's viewport; unbent vertices would never leave it.
    const die = clips.find((clip) => clip.name === "die")!;
    assert.ok(Math.abs(die.lowest! + 0.01) < 0.001, `die reaches ${die.lowest}`);
    assert.equal(checked!.dimensions?.[1], 1.045);
    assert.deepEqual(
      checked!.collision?.moving?.map((item) => item.shape),
      ["capsule"],
    );
    assert.deepEqual(
      checked!.issues.filter((issue) => /collision/i.test(issue)),
      [],
    );
  },
);

test(
  "a pack check plays each humanoid's clips on the other, root motion and all",
  {
    skip:
      skip || (spawnSync(blender, ["--version"]).status === 0 ? false : "Blender is not installed"),
    timeout: 240_000,
  },
  async () => {
    const pack = createPack("Humanoids");
    for (const [name, glb] of [
      ["Adult", adult],
      ["Chibi", chibi],
    ] as const) {
      const model = addModel(pack.id, name);
      addRevision(pack.id, model.id, glb, "blender", "Idle, walk and wave");
      updateModelReviews(pack.id, model.id, { acceptance: { skeleton: "humanoid" } });
      updateModel(pack.id, model.id, { status: "ready" });
    }
    const pieces = (await checkPack(pack.id)).pieces;
    for (const piece of pieces) {
      // The test characters are boxes whose toes reach under the ground; only their rig counts here.
      assert.deepEqual(
        piece.issues.filter((issue) => !/origin|lying on its side/.test(issue)),
        [],
        piece.name,
      );
      const other = piece.name === "Adult" ? "Chibi" : "Adult";
      assert.equal(piece.shared?.from, other);
      assert.deepEqual(piece.shared?.clips.map((clip) => clip.name).sort(), [
        "idle",
        "walk",
        "wave",
      ]);
      // The other's walk, scaled to this one's hips, keeps the feet where its own walk puts them.
      for (const clip of piece.shared!.clips)
        assert.ok(
          clip.groundDifference < 0.03,
          `${piece.name} ${clip.name} ${clip.groundDifference}`,
        );
      // The walk carries Root 0.9 leg lengths forward in the GLB, in Godot and in the FBX.
      const walk = piece.clips!.find((clip) => clip.name === "walk")!;
      const leg = piece.name === "Adult" ? 0.8405 : 0.2903;
      assert.ok(
        Math.abs(walk.rootTravel! - 0.9 * leg) < 0.005,
        `${piece.name} walk ${walk.rootTravel}`,
      );
      assert.equal(piece.clips!.find((clip) => clip.name === "idle")!.rootTravel, undefined);
    }
  },
);

test("a humanoid off the standard fails the pack check", () => {
  const base = {
    modelId: "m",
    name: "Bent",
    revisionId: "r",
    file: "r.glb",
    triangleBudget: { triangles: 25_000, source: "default" as const },
    skeleton: "humanoid" as const,
  };
  const measured: GodotMeasurement = {
    id: "r",
    importErrors: [],
    min: [-0.5, 0, -0.2],
    max: [0.5, 1.8, 0.2],
  };
  assert.equal(
    checkPiece({ ...base, skeletonIssues: ["Standard humanoid skeleton: off."] }, measured).status,
    "fail",
  );
  const shared = {
    id: "r",
    source: "s",
    missing: ["LeftToes", "ankle_l_joint"],
    parents: [],
    rest: [{ bone: "Hat_joint", degrees: 40 }],
    clips: [{ name: "walk", unbound: [], lowest: 0, groundDifference: 0.2 }],
    errors: [],
  };
  const checked = checkPiece(base, measured, undefined, {
    result: shared,
    from: "Tall",
    clips: ["walk", "run"],
  });
  assert.equal(checked.status, "fail");
  assert.deepEqual(
    checked.issues.map((issue) => issue.split(/[,:]/)[0]),
    ["Lacks Tall's standard bones LeftToes", "Tall's walk", "Lacks clips Tall has"],
  );
});
