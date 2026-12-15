import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pack } from "../src/shared/pack.ts";
import { checkPiece, planPackCheck, type GodotMeasurement } from "../src/shared/pack-check.ts";

const piece = {
  modelId: "00000000-0000-4000-8000-000000000001",
  name: "Crate",
  revisionId: "00000000-0000-4000-8000-000000000002",
  file: "models/crate.glb",
  triangleBudget: { triangles: 25_000, source: "default" as const },
};

function measured(patch: Partial<GodotMeasurement> = {}): GodotMeasurement {
  return {
    id: piece.revisionId,
    importErrors: [],
    triangles: 120,
    materials: 2,
    min: [-0.5, 0, -0.4],
    max: [0.5, 0.8, 0.4],
    baseSupport: 0.8,
    sideSupport: 0.64,
    ...patch,
  };
}

test("a piece's collision must import in Godot and fit its mesh", () => {
  const box = { ...piece, collision: { shape: "box" as const } };
  const still = { class: "BoxShape3D", body: "StaticBody3D" };
  const fits = { shapes: [still], min: [-0.5, 0, -0.4], max: [0.5, 0.8, 0.4] };
  const good = checkPiece(box, measured({ collision: fits }));
  assert.equal(good.status, "pass");
  assert.deepEqual(good.collision, { shape: "box" });

  const missing = checkPiece(box, measured({ collision: { shapes: [], min: [], max: [] } }));
  assert.equal(missing.status, "fail");
  assert.deepEqual(missing.issues, ["Godot did not import its Box collision."]);
  const other = checkPiece(
    box,
    measured({ collision: { ...fits, shapes: [{ ...still, class: "ConcavePolygonShape3D" }] } }),
  );
  assert.equal(other.status, "fail");
  // A static piece's shape on a moving body isn't the one it ships.
  const kinematic = { ...fits, shapes: [{ ...still, body: "AnimatableBody3D" }] };
  assert.equal(checkPiece(box, measured({ collision: kinematic })).status, "fail");

  // Within 5% of the largest dimension is a fit; beyond it the shape is off.
  const close = { ...fits, max: [0.5, 0.84, 0.4] };
  assert.equal(checkPiece(box, measured({ collision: close })).status, "pass");
  const off = checkPiece(box, measured({ collision: { ...fits, max: [0.5, 1.2, 0.4] } }));
  assert.equal(off.status, "warn");
  assert.deepEqual(off.issues, [
    "Collision shape is 40.0 cm off the mesh's bounds (limit 5.0 cm).",
  ]);

  // A tree's shape fitted to its trunk, cards left out, is held to the trunk, not the crown.
  const trunk = { min: [-0.1, 0, -0.1], max: [0.1, 0.5, 0.1] };
  const tree = { ...piece, collision: { shape: "convex" as const, points: 20, fitted: trunk } };
  const hull = { shapes: [{ class: "ConvexPolygonShape3D", body: "StaticBody3D" }], ...trunk };
  assert.equal(checkPiece(tree, measured({ collision: hull })).status, "pass");
  assert.equal(
    checkPiece(tree, measured({ collision: { ...hull, max: [0.5, 0.8, 0.4] } })).status,
    "warn",
  );

  // A piece without collision isn't asked for one, and reports before collision still read.
  assert.equal(checkPiece(piece, measured()).status, "pass");
  assert.equal(checkPiece(piece, measured()).collision, undefined);
});

test("a moving part's collision must import on its part and stay with it", () => {
  const door = {
    ...piece,
    name: "Door",
    collision: { shape: "trimesh" as const, moving: [{ part: "leaf.001", shape: "box" as const }] },
  };
  const frame = { class: "ConcavePolygonShape3D", body: "StaticBody3D" };
  const leaf = {
    class: "BoxShape3D",
    body: "StaticBody3D",
    part: "leaf_001",
    drift: { move: 0.0004, turn: 0.1, clip: "open" },
  };
  const bounds = { min: [-0.5, 0, -0.4], max: [0.5, 0.8, 0.4] };
  const follows = checkPiece(door, measured({ collision: { shapes: [frame, leaf], ...bounds } }));
  assert.deepEqual(follows.issues, []);
  assert.equal(follows.status, "pass");

  const strays = checkPiece(
    door,
    measured({
      collision: {
        shapes: [frame, { ...leaf, drift: { move: 0.42, turn: 90, clip: "open" } }],
        ...bounds,
      },
    }),
  );
  assert.equal(strays.status, "fail");
  assert.deepEqual(strays.issues, [
    "The collision on leaf.001 strays 42.0 cm and 90° from it in open.",
  ]);

  // It follows its part, but from 15 cm away: at rest it isn't on what it covers.
  const cover = { min: [0, 0, -0.02], max: [0.9, 2, 0.02] };
  const placed = {
    ...door,
    collision: { ...door.collision!, moving: [{ ...door.collision!.moving![0]!, ...cover }] },
  };
  const on = checkPiece(
    placed,
    measured({ collision: { shapes: [frame, { ...leaf, ...cover }], ...bounds } }),
  );
  assert.deepEqual(on.issues, []);
  const off = checkPiece(
    placed,
    measured({
      collision: {
        shapes: [frame, { ...leaf, min: [0.15, 0, -0.02], max: [1.05, 2, 0.02] }],
        ...bounds,
      },
    }),
  );
  assert.equal(off.status, "warn");
  assert.deepEqual(off.issues, [
    "The collision on leaf.001 is 15.0 cm off what it covers at rest (limit 10.0 cm).",
  ]);

  // Left on the root, put on another part, or on a body that stays behind, it isn't the leaf's.
  for (const shapes of [
    [frame, { ...leaf, body: "AnimatableBody3D" }],
    [frame, { ...frame, class: "BoxShape3D" }],
    [frame, { ...leaf, part: "post" }],
  ]) {
    const lost = checkPiece(door, measured({ collision: { shapes, ...bounds } }));
    assert.equal(lost.status, "fail");
    assert.deepEqual(lost.issues, ["Godot did not import the Box collision on leaf.001."]);
  }
});

test("a skinned body's capsule only has to fit the piece's height", () => {
  const character = { ...piece, collision: { moving: [{ shape: "capsule" as const }] } };
  const capsule = {
    class: "CapsuleShape3D",
    body: "AnimatableBody3D",
    part: "Scene",
    drift: { move: 0, turn: 0, clip: "" },
  };
  // Arms out to ±0.75 m, a body 0.16 m round.
  const tPose: Partial<GodotMeasurement> = { min: [-0.75, 0, -0.17], max: [0.75, 1.75, 0.17] };
  const fits = { shapes: [capsule], min: [-0.16, 0, -0.16], max: [0.16, 1.75, 0.16] };
  assert.equal(checkPiece(character, measured({ ...tPose, collision: fits })).status, "pass");
  const short = { ...fits, max: [0.16, 1.2, 0.16] };
  assert.equal(checkPiece(character, measured({ ...tPose, collision: short })).status, "warn");
  const none = { ...fits, shapes: [] };
  assert.deepEqual(checkPiece(character, measured({ ...tPose, collision: none })).issues, [
    "Godot did not import the Capsule collision.",
  ]);
});

test("a centred piece standing on the origin passes", () => {
  const result = checkPiece(piece, measured());
  assert.equal(result.status, "pass");
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.dimensions, [1, 0.8, 0.8]);
  assert.equal(result.baseHeight, 0);
  assert.deepEqual(result.footprintCentre, [0, 0]);
  assert.equal(result.lyingOnSide, false);
  assert.equal(result.revisionId, piece.revisionId);
});

test("the base must be within 1 cm of the origin", () => {
  assert.equal(checkPiece(piece, measured({ min: [-0.5, -0.009, -0.4] })).status, "pass");
  const sunk = checkPiece(piece, measured({ min: [-0.5, -0.087, -0.4] }));
  assert.equal(sunk.status, "fail");
  assert.deepEqual(sunk.issues, [
    "Base is 8.7 cm below the origin (limit 1.0 cm). It declares no pivot, so it is held to its bottom centre, as a piece that stands on the ground.",
  ]);
  assert.match(checkPiece(piece, measured({ min: [-0.5, 0.02, -0.4] })).issues[0]!, /above/);
});

test("the footprint centre must be within 1 cm unless the model declares its pivot", () => {
  const offset = measured({ min: [-0.4, 0, -0.4], max: [0.6, 0.8, 0.4] });
  const result = checkPiece(piece, offset);
  assert.equal(result.status, "fail");
  assert.deepEqual(result.footprintCentre, [0.1, 0]);
  assert.deepEqual(result.issues, [
    "Footprint centre is 10.0 cm from the origin (limit 1.0 cm). It declares no pivot, so it is held to its bottom centre, as a piece that stands on the ground.",
  ]);

  const free = { x: "any", y: "any", z: "min", reason: "Arm reaches to one side." } as const;
  const declared = checkPiece({ ...piece, pivot: free }, offset);
  assert.equal(declared.status, "pass");
  assert.deepEqual(declared.pivot, free);
});

test("a declared pivot reads Blender's axes from the file's Y-up bounds", () => {
  // Blender's -Y, the front, is the file's +Z, so a wall lamp's back (Blender Y max)
  // on the origin has its bounds run from file Z 0 to the front at 0.3.
  const wall = { x: "center", y: "max", z: "any", reason: "Mounts on a wall." } as const;
  const lamp = measured({ min: [-0.1, 1.5, 0], max: [0.1, 1.9, 0.3] });
  assert.equal(checkPiece({ ...piece, pivot: wall }, lamp).status, "pass");
  // Modelled with its front on the origin instead: the wall side is 30 cm out.
  const reversed = measured({ min: [-0.1, 1.5, -0.3], max: [0.1, 1.9, 0] });
  const wrong = checkPiece({ ...piece, pivot: wall }, reversed);
  assert.equal(wrong.status, "fail");
  assert.match(wrong.issues[0]!, /^Declared pivot: the Y max is 30\.0 cm from the origin/);
  // Hung from its top: Blender's Z max is the file's Y max.
  const hung = { x: "center", y: "center", z: "max", reason: "Hangs from a hook." } as const;
  const lantern = measured({ min: [-0.1, -0.5, -0.1], max: [0.1, 0, 0.1] });
  assert.equal(checkPiece({ ...piece, pivot: hung }, lantern).status, "pass");
});

test("a clip that only keys expressions moves something, and its FBX must keep them", () => {
  const clips = [{ name: "blink", seconds: 0.17, loop: false }];
  const played = (expression?: number) => ({
    name: "blink",
    seconds: 0.17,
    tracks: 2,
    move: 0,
    turn: 0,
    lowest: 0,
    errors: [],
    ...(expression === undefined ? {} : { expression }),
  });
  const glb = measured({ clips: [played(1)] });
  const check = (fbx: number) =>
    checkPiece({ ...piece, clips }, glb, { ...measured({ clips: [played(fbx)] }) });
  assert.deepEqual(check(1).issues, []);
  assert.deepEqual(check(0).issues, ["The FBX copy's blink clip loses its expressions."]);
  const still = checkPiece({ ...piece, clips }, measured({ clips: [played(0)] }));
  assert.deepEqual(still.issues, ["blink moves nothing in Godot."]);
});

test("a kit piece must span whole cells, read on Blender's axes", () => {
  // A wall 2 m along X, 3 m tall and 0.2 m thick; in the file, height is Y and depth Z.
  type Box = { min: [number, number, number]; max: [number, number, number] };
  const wall: Box = { min: [0, 0, -0.2], max: [2, 3, 0] };
  const walls = (grid: { x?: number; y?: number; z?: number }, bounds = wall) =>
    checkPiece(
      { ...piece, grid, pivot: { x: "min", y: "any", z: "min", reason: "Kit corner." } },
      measured(bounds),
    );
  assert.equal(walls({ x: 2, z: 3 }).status, "pass");
  assert.equal(walls({ x: 1, z: 1.5 }).status, "pass", "several cells count");
  assert.equal(walls({ y: 0.2 }).status, "pass", "Blender's Y is the file's depth");
  const short = walls({ x: 2 }, { min: [0, 0, -0.2], max: [1.96, 3, 0] });
  assert.equal(short.status, "fail");
  assert.deepEqual(short.issues, [
    "Kit grid: X is 1.960 m, 4.0 cm off 1 of its 2 m cell (limit 0.2 cm), on Blender's axes: Z up.",
  ]);
  assert.equal(
    walls({ x: 2 }, { min: [0, 0, -0.2], max: [2.0015, 3, 0] }).status,
    "pass",
    "within 2 mm",
  );
  assert.match(
    walls({ z: 2 }).issues[0]!,
    /^Kit grid: Z is 3\.000 m, 100\.0 cm off 2 of its 2 m cells/,
  );
});

test("a declared pivot or grid says a flat piece stands as it should", () => {
  // A door: tall and thin, so a side offers far more contact than its base.
  const door = measured({
    min: [0, 0, -0.03],
    max: [0.9, 2, 0.03],
    baseSupport: 0.05,
    sideSupport: 1.8,
  });
  const offCentre = checkPiece(piece, door);
  assert.equal(offCentre.lyingOnSide, true);
  const hinged = checkPiece(
    { ...piece, pivot: { x: "min", y: "center", z: "min", reason: "Door hinge." } },
    door,
  );
  assert.equal(hinged.lyingOnSide, false);
  assert.equal(hinged.status, "pass");
});

test("size warns only on implausible dimensions", () => {
  assert.equal(
    checkPiece(piece, measured({ min: [-40, 0, -40], max: [40, 1, 40] })).status,
    "pass",
  );
  const huge = checkPiece(piece, measured({ min: [-50, 0, -50], max: [50, 180, 50] }));
  assert.equal(huge.status, "warn");
  assert.match(huge.issues[0]!, /180 m.*export scale/);
  const tiny = checkPiece(piece, measured({ min: [-0.01, 0, -0.01], max: [0.01, 0.03, 0.01] }));
  assert.equal(tiny.status, "warn");
  const coin = { min: [-0.01, 0, -0.01] as const, max: [0.01, 0.03, 0.01] as const };
  assert.equal(
    checkPiece({ ...piece, sized: true }, measured({ min: [...coin.min], max: [...coin.max] }))
      .status,
    "pass",
  );
});

test("a side clearly flatter than the base reads as lying on its side", () => {
  const lying = checkPiece(piece, measured({ baseSupport: 0.02, sideSupport: 0.6 }));
  assert.equal(lying.lyingOnSide, true);
  assert.equal(lying.status, "warn");
  // Foliage has no flat base or side; it is not flagged either way.
  assert.equal(
    checkPiece(piece, measured({ baseSupport: 0, sideSupport: 0.02 })).lyingOnSide,
    false,
  );
  assert.equal(
    checkPiece(piece, measured({ baseSupport: 2.0, sideSupport: 1.4 })).lyingOnSide,
    false,
  );
});

test("import errors and missing geometry fail", () => {
  const broken = checkPiece(piece, { id: piece.revisionId, importErrors: ["Bad JSON"] });
  assert.equal(broken.status, "fail");
  assert.deepEqual(broken.issues, ["Godot reported 1 import error."]);
  assert.equal(broken.triangles, null);
  assert.equal(broken.dimensions, null);
  const empty = checkPiece(piece, { id: piece.revisionId, importErrors: [], triangles: 0 });
  assert.deepEqual(empty.issues, ["Godot found no mesh geometry."]);
});

test("only finished models with a selected version are checked", () => {
  const revision = (id: string) => ({
    id,
    path: `models/${id}.glb`,
    source: "import" as const,
    note: "",
    createdAt: "",
  });
  const model = (id: string, status: "ready" | "in-progress", selected: string | null) => ({
    id,
    name: id,
    brief: "",
    tags: [],
    status,
    references: [],
    revisions: [revision("r1"), revision("r2")],
    selectedRevisionId: selected,
  });
  const pack = {
    models: [
      model("done", "ready", "r1"),
      model("wip", "in-progress", "r2"),
      model("none", "ready", null),
    ],
  } as unknown as Pack;
  const plan = planPackCheck(pack);
  assert.deepEqual(plan.pieces, [
    {
      modelId: "done",
      name: "done",
      revisionId: "r1",
      file: "models/r1.glb",
      triangleBudget: { triangles: 25_000, source: "default" },
    },
  ]);
  assert.deepEqual(
    plan.skipped.map((item) => [item.modelId, item.reason]),
    [
      ["wip", "Not marked ready."],
      ["none", "No selected version."],
    ],
  );
});

test("a piece over its effective triangle budget fails, saying whose budget it is", () => {
  const budgeted = { ...piece, triangleBudget: { triangles: 100, source: "pack" as const } };
  const over = checkPiece(budgeted, measured());
  assert.equal(over.status, "fail");
  assert.deepEqual(over.issues, ["Triangles: 120 of 100 (pack budget)."]);
  assert.deepEqual(over.triangleBudget, { triangles: 100, source: "pack" });
  assert.equal(checkPiece(budgeted, measured({ triangles: 100 })).status, "pass");
});

test("the plan gives each finished model its effective budget", () => {
  const model = (id: string, triangleBudget?: number) => ({
    id,
    name: id,
    status: "ready" as const,
    selectedRevisionId: "r",
    revisions: [{ id: "r", path: `${id}.glb` }],
    ...(triangleBudget ? { triangleBudget } : {}),
  });
  const pack = {
    triangleBudget: 16_000,
    models: [model("own", 2_600), model("follows")],
  } as unknown as Pack;
  assert.deepEqual(
    planPackCheck(pack).pieces.map((item) => item.triangleBudget),
    [
      { triangles: 2_600, source: "model" },
      { triangles: 16_000, source: "pack" },
    ],
  );
});
