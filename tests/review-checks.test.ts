import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { buildBlenderJobScript } from "../agent/lib/blender-job.ts";
import {
  checksNext,
  evaluateChecks,
  partMatches,
  type CheckFacts,
  type Finding,
} from "../agent/lib/model-checks.ts";
import { checksReviewer, readyReviewer } from "../agent/lib/ready-review.ts";
import { cleanAcceptance } from "../src/shared/model-review.ts";
import { rememberReviewRequest } from "../agent/lib/review-request.ts";
import editModel from "../agent/tools/edit_model.ts";
import planModel from "../agent/tools/plan_model.ts";
import { addRevision, createPack, getPack, updateModel } from "../src/main/store.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import { glbCutouts } from "../agent/lib/glb-cutouts.ts";
import { moveGlb, texturedGlb } from "./glb-builder.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

const blender = process.env.CATKIT_TEST_BLENDER ?? "blender";
const available = spawnSync(blender, ["--version"], { timeout: 10_000 }).status === 0;

const box = (name: string, min: number[], max: number[], triangles = 12) => ({
  name,
  triangles,
  degenerate: 0,
  min,
  max,
});

/** A chest: a body on the ground, a lid on it and a hinge between them. */
const chest = (extra: Partial<CheckFacts> = {}): CheckFacts => ({
  objects: [
    box("Body", [-0.5, -0.3, 0], [0.5, 0.3, 0.5]),
    box("Lid", [-0.5, -0.3, 0.5], [0.5, 0.3, 0.6]),
    box("Hinge.001", [-0.05, 0.3, 0.45], [0.05, 0.32, 0.55]),
  ],
  materials: ["Wood", "Brass"],
  parts: 3,
  bounds: { min: [-0.5, -0.3, 0], max: [0.5, 0.32, 0.6] },
  touch: 0.008,
  pairs: [
    { parts: ["Body", "Lid"], distance: 0, crossing: false },
    { parts: ["Body", "Hinge.001"], distance: 0, crossing: true },
    { parts: ["Hinge.001", "Lid"], distance: 0.001, crossing: false },
  ],
  floating: [],
  overlaps: [],
  gaps: [],
  inverted: [],
  ...extra,
});

test("an empty counts as a required part, though it has no mesh", () => {
  const wanted = { requiredParts: ["SocketLamp"] };
  const { errors } = evaluateChecks(chest(), undefined, wanted, undefined);
  assert.match(errors.join(), /Missing parts: "SocketLamp"/);
  const marked = { ...chest(), empties: ["SocketLamp"] };
  assert.equal(evaluateChecks(marked, undefined, wanted, undefined).status, "pass");
});

test("a sound model passes; part names ignore case, Blender suffixes and match prefixes", () => {
  assert.ok(partMatches("hinge", "Hinge.001"));
  assert.ok(partMatches("Leg*", "Leg_L"));
  assert.equal(partMatches("Leg", "Leg_L"), false);
  const checks = evaluateChecks(
    chest(),
    undefined,
    {
      maxMaterials: 2,
      size: { width: 1, height: 0.62 },
      requiredParts: ["Lid", "Hinge"],
      mustTouch: [["Hinge", "Body"]],
      mustNotIntersect: [["Lid", "Body"]],
    },
    { triangles: 40, source: "model" },
  );
  assert.equal(checks.status, "pass");
  assert.deepEqual(checks.errors, []);
  assert.deepEqual(checks.notes, []);
  assert.deepEqual(checks.passed, [
    "floating parts",
    "z-fighting",
    "inside-out faces",
    "ground and origin",
    "triangles 36 ≤ 40 (model budget)",
    "materials 2 ≤ 2",
    "size",
    "required parts",
    "touching parts",
    "no intersections",
  ]);
});

test("measured defects are errors that name their parts; likely intended ones are notes", () => {
  const checks = evaluateChecks(
    chest({
      floating: [
        { parts: ["Lid"], partCount: 1, gap: 0.03, above: 0.53, size: 1.2 },
        { parts: ["Halo"], partCount: 1, gap: 0.2, above: 1.2, size: 0.3 },
      ],
      overlaps: [
        { parts: ["Body", "Label"], samples: 40 },
        { parts: ["Body", "Trim"], samples: 1 },
      ],
      inverted: [
        { name: "Crate", faces: 6, inverted: 6, doubleSided: false },
        { name: "Leaf", faces: 4, inverted: 2, doubleSided: true },
      ],
      gaps: [{ parts: ["Roof", "Wall"], width: 0.021 }],
      bounds: { min: [0.4, -0.3, 0.05], max: [1.4, 0.32, 0.6] },
    }),
    {
      status: "issues",
      errors: 1,
      warnings: 0,
      infos: 0,
      hints: 0,
      truncated: false,
      issues: [{ code: "ACCESSOR_INDEX_OOB", message: "Index out of bounds.", severity: 0 }],
      guidance: "",
    },
    {
      separateParts: ["halo"],
      size: { height: 1 },
      requiredParts: ["Handle"],
      mustTouch: [["Lid", "Hinge*"]],
      mustNotIntersect: [["Hinge", "Body"]],
    },
    { triangles: 30, source: "pack" },
  );
  assert.equal(checks.status, "fail");
  const text = checks.errors.join("\n");
  assert.match(
    text,
    /glTF validation: 1 error\(s\), e\.g\. ACCESSOR_INDEX_OOB: Index out of bounds\. Engines/,
  );
  assert.match(text, /Floating: "Lid" is 3\.0 cm from the nearest part and 53\.0 cm above/);
  assert.doesNotMatch(text, /Halo/, "declared separate parts may float");
  assert.match(text, /Coincident faces: "Body", "Label"/);
  assert.match(text, /Inside out: 6 of 6 faces of "Crate"/);
  assert.match(
    text,
    /Triangles: 36, over the 30 \(pack budget\)\. Heaviest parts: ("[^"]+" 12(, )?)+\./,
  );
  assert.match(text, /Size: height 0\.550 m, declared 1 m \(±10%\)/);
  assert.match(text, /Missing parts: "Handle"\. Parts: "Body", "Lid", "Hinge\.001"/);
  assert.match(text, /Must not intersect: "Hinge\.001" passes through "Body"/);
  assert.doesNotMatch(text, /Must touch/, "the lid is 1 mm from the hinge, within touch");
  const notes = checks.notes.join("\n");
  assert.match(notes, /A sliver of "Body", "Trim"/);
  assert.match(notes, /2 of 4 faces of "Leaf" point inward; its double-sided material/);
  assert.match(notes, /Gap: "Roof", "Wall" leave a 2\.1 cm slit/);
  assert.match(notes, /Base at Z=0\.050 m/);
  assert.match(notes, /Footprint centred at X=0\.900/);
  assert.equal(evaluateChecks({ ...chest(), error: "ValueError: boom" }).status, "unavailable");
});

test("an inward shell can be intentional without accepting a patch of flipped faces", () => {
  const shell = { name: "Lining.001", faces: 6, inverted: 6, doubleSided: false };
  const acceptance = { inwardParts: ["Lining"] };
  const whole = chest({ inverted: [shell] });
  assert.match(evaluateChecks(whole).errors.join(), /inwardParts/);
  assert.equal(evaluateChecks(whole, undefined, acceptance).status, "pass");
  const patch = { ...shell, inverted: 1 };
  assert.equal(evaluateChecks(chest({ inverted: [patch] }), undefined, acceptance).status, "fail");
  const sheet = evaluateChecks(chest({ inverted: [{ ...patch, open: true }] }));
  assert.equal(sheet.status, "pass");
  assert.match(sheet.notes.join(), /inconsistent winding/);
});

test("matching paint over the same patch is a render note, even with many samples", () => {
  const checks = evaluateChecks(
    chest({ overlaps: [{ parts: ["Disk", "Tab"], samples: 300, sameColor: true }] }),
  );
  assert.equal(checks.status, "pass");
  assert.match(checks.notes.join(), /"Disk", "Tab".*matching colours/);
});

test("an allowed gap excuses only that pair and neither part may float", () => {
  const checks = evaluateChecks(
    chest({
      gaps: [
        { parts: ["Body", "Hinge.001"], width: 0.02 },
        { parts: ["Lid", "Hinge.001"], width: 0.02 },
      ],
      floating: [{ parts: ["Hinge.001"], partCount: 1, gap: 0.02, above: 0.5, size: 0.1 }],
    }),
    undefined,
    { allowedGaps: [["Hinge*", "body"]] },
  );
  assert.match(checks.errors.join(), /Floating: "Hinge.001"/);
  assert.doesNotMatch(checks.notes.join(), /Body/);
  assert.match(checks.notes.join(), /\["Lid","Hinge.001"\] to acceptance.allowedGaps/);
});

test("a finding says where it is, and its place goes to the close-ups, errors first", () => {
  const places: Finding[] = [];
  const spot = (x: number, samples: number) => ({
    samples,
    at: [x, -0.25, 0.9] as [number, number, number],
    size: 0.02,
  });
  const checks = evaluateChecks(
    chest({
      floating: [
        {
          parts: ["Key"],
          partCount: 1,
          gap: 0.029,
          above: 0.89,
          size: 0.05,
          at: [1.2, 0.3, 0.89],
          nearest: "Shelf",
        },
      ],
      overlaps: [
        {
          parts: ["Room", "Room"],
          samples: 60,
          places: [
            {
              ...spot(0.312, 40),
              faces: [
                ["Room", 4],
                ["Room", 31],
              ],
              angle: 0.301,
              distance: 0.00012,
            },
            spot(0.5, 12),
            spot(0.7, 8),
          ],
          placeCount: 4,
        },
      ],
      gaps: [{ parts: ["Roof", "Wall"], width: 0.021, at: [0, 0, 2] }],
    }),
    undefined,
    { mustNotIntersect: [["Hinge", "Body"]] },
    undefined,
    undefined,
    undefined,
    places,
  );
  assert.match(
    checks.errors[0]!,
    /^Floating: "Key" is 2\.9 cm from "Shelf" at X=1\.200, Y=0\.300, Z=0\.890 m \(Blender, Z up\) and 89\.0 cm above/,
  );
  // A loose piece of a part that is otherwise held is told apart from the part itself.
  const arm = evaluateChecks(
    chest({
      floating: [
        {
          parts: ["Arm"],
          partCount: 1,
          gap: 0.0025,
          above: 0.12,
          size: 0.011,
          at: [0, 0, 0.13],
          nearest: "Mast",
          loose: { pieces: 1, centre: [-0.013, 0, 0.13], material: "Green glass" },
        },
      ],
    }),
  );
  assert.match(
    arm.errors[0]!,
    /^Floating: a loose piece of "Arm", "Green glass", 1\.1 cm across and centred at X=-0\.013, Y=0\.000, Z=0\.130 m, is 2\.5 mm from "Mast"/,
  );
  assert.match(
    checks.errors[1]!,
    /two pieces of "Room" share a plane with different colours at X=0\.312, Y=-0\.250, Z=0\.900 m \(Blender, Z up\), where triangles 4 of "Room" and 31 of "Room" in the exported GLB are 0\.3° and 0\.12 mm apart and 3 more places, such as X=0\.500.*; X=0\.700.* m, which flickers/,
  );
  assert.match(
    checks.notes.join(),
    /slit between panels at X=0\.000, Y=0\.000, Z=2\.000 m \(Blender, Z up\); close/,
  );
  assert.deepEqual(
    places.map(({ kind }) => kind),
    ["floating", "overlap", "overlap", "overlap", "gap"],
  );
  assert.ok(places.every(({ at, finding }) => at.length === 3 && finding));
  assert.match(checksNext(checks, places)!, /view: "contacts" \} shows the places up close/);
  assert.equal(checksNext(evaluateChecks(chest()), []), undefined);
});

test("cutout cards must export as double-sided MASK with a texture that both shows and hides", () => {
  const leaves = [0, 0, 255, 255];
  const cutouts = glbCutouts(
    texturedGlb([
      { name: "CatKit cards: Leaves", alphaMode: "MASK", doubleSided: true, alphas: leaves },
      { name: "CatKit cards: One side", alphaMode: "MASK", alphas: leaves },
      { name: "Blended", alphaMode: "BLEND", doubleSided: true, alphas: leaves },
      { name: "Glass", alphaMode: "BLEND", doubleSided: true, alphas: [120, 120, 130, 140] },
      {
        name: "CatKit cards: Solid",
        alphaMode: "MASK",
        doubleSided: true,
        alphas: [255, 255, 255, 250],
      },
      {
        name: "CatKit cards: Gone",
        alphaMode: "MASK",
        doubleSided: true,
        alphas: [0, 10, 100, 120],
      },
      { name: "CatKit cards: Plain", alphaMode: "MASK", doubleSided: true },
      // What CatKit already made before cards: face patches are single-sided on purpose,
      // and a PS1 atlas is MASK when any block has a hole, even if this one shows none.
      { name: "Face states", alphaMode: "MASK", alphas: leaves },
      { name: "PSX atlas", alphaMode: "MASK", doubleSided: true, alphas: [255, 255, 255, 250] },
      { name: "Wood" },
    ]),
  );
  assert.deepEqual(
    cutouts.map(({ name, hidden }) => [name, hidden]),
    [
      ["CatKit cards: Leaves", 0.5],
      ["CatKit cards: One side", 0.5],
      ["Blended", 0.5],
      ["Glass", 0.5],
      ["CatKit cards: Solid", 0],
      ["CatKit cards: Gone", 1],
      ["CatKit cards: Plain", 0],
      ["Face states", 0.5],
      ["PSX atlas", 0],
    ],
  );
  const checks = evaluateChecks(chest({ cutouts }));
  assert.equal(checks.status, "fail");
  const errors = checks.errors.join("\n");
  assert.match(errors, /"CatKit cards: One side" is single-sided/);
  assert.match(errors, /"Blended" cuts its texture out but exports as alpha BLEND/);
  assert.match(errors, /"CatKit cards: Solid" is alpha MASK but its texture is opaque everywhere/);
  assert.match(errors, /"CatKit cards: Gone" cuts away every texel/);
  assert.match(errors, /"CatKit cards: Plain" is alpha MASK but has no texture/);
  // Soft alpha is glass or a glow, not a cutout; and a good card material passes.
  assert.doesNotMatch(errors, /"Glass"|"CatKit cards: Leaves"/);
  // Face patches and PS1 atlases aren't cards, and pass as they did before cards existed.
  assert.doesNotMatch(errors, /"Face states"|"PSX atlas"/);
  const before = evaluateChecks(chest({ cutouts: cutouts.slice(-2) }));
  assert.equal(before.status, "pass");
  assert.ok(!before.passed.includes("cutouts"));
  const good = evaluateChecks(chest({ cutouts: cutouts.slice(0, 1) }));
  assert.equal(good.status, "pass");
  assert.ok(good.passed.includes("cutouts"));
});

test("a glTF validator that could not run leaves the checks unavailable, not passed", () => {
  const facts = {
    objects: [
      { name: "Body", triangles: 12, degenerate: 0, min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] },
    ],
    materials: ["Wood"],
    parts: 1,
    bounds: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] },
    touch: 0.01,
    pairs: [],
    floating: [],
    overlaps: [],
    gaps: [],
    inverted: [],
  } as Parameters<typeof evaluateChecks>[0];
  assert.equal(evaluateChecks(facts).status, "pass");
  const checks = evaluateChecks(facts, { status: "failed", error: "out of memory", guidance: "" });
  assert.equal(checks.status, "unavailable");
  assert.match(checks.reason ?? "", /did not run: out of memory/);
});

test("a declared pivot is an error when off the origin and replaces the ground notes", () => {
  // 5 cm up and 90 cm off to one side: notes, until a pivot is declared.
  const adrift = chest({ bounds: { min: [0.4, -0.3, 0.05], max: [1.4, 0.32, 0.6] } });
  const hinge = { x: "any", y: "any", z: "min", reason: "Hinge." } as const;
  const off = evaluateChecks(adrift, undefined, { pivot: hinge });
  assert.match(off.errors.join("\n"), /Declared pivot: the Z min is 5\.0 cm from the origin/);
  assert.doesNotMatch(off.notes.join("\n"), /Base at Z=|Footprint centred/);
  const any = { x: "any", y: "any", z: "any", reason: "Free." } as const;
  const free = evaluateChecks(adrift, undefined, { pivot: any });
  assert.doesNotMatch(free.errors.join("\n"), /Declared pivot/);
  assert.doesNotMatch(free.notes.join("\n"), /Base at Z=|Footprint centred/);
  assert.ok(free.passed.includes("declared pivot with no axis held"));
});

test("a kit piece off its grid is an error, and on it passes", () => {
  const wall = chest({ bounds: { min: [0, -0.2, 0], max: [1.96, 0, 3] } });
  const off = evaluateChecks(wall, undefined, { grid: { x: 2, z: 3 } });
  assert.match(off.errors.join("\n"), /Kit grid: X is 1\.960 m, 4\.0 cm off 1 of its 2 m cell/);
  const on = chest({ bounds: { min: [0, -0.2, 0], max: [2, 0, 3] } });
  const fits = evaluateChecks(on, undefined, { grid: { x: 2, z: 3 } });
  assert.doesNotMatch(fits.errors.join("\n"), /Kit grid/);
  assert.ok(fits.passed.includes("kit grid"));
  assert.deepEqual(cleanAcceptance({ grid: { x: 2, y: null, z: null } }), { grid: { x: 2 } });
  assert.deepEqual(cleanAcceptance({ grid: { x: null, y: null, z: null } }), {});
});

test("the checks say what the pack check and releases will fail", () => {
  // Inside a tenth of the footprint, but past the pack check's 1 cm.
  const near = chest({ bounds: { min: [-0.47, -0.3, 0], max: [0.53, 0.3, 0.6] } });
  assert.match(
    evaluateChecks(near).notes.join("\n"),
    /Footprint centred.*declare acceptance\.pivot/,
  );
  const centred = chest({ bounds: { min: [-0.5, -0.3, 0], max: [0.5, 0.3, 0.6] } });
  assert.doesNotMatch(evaluateChecks(centred).notes.join("\n"), /Footprint centred/);

  const named = (name: string) =>
    evaluateChecks(centred, undefined, {}, undefined, name).notes.join("\n");
  assert.match(named("Clover – village girl"), /File name: .*rename the model with edit_model/);
  assert.doesNotMatch(named("Clover village girl"), /File name/);
});

test("dense small parts share one note; joined shapes' inner faces are named", () => {
  const part = (name: string, triangles: number, area: number) => ({
    ...box(name, [0, 0, 0], [1, 1, 1], triangles),
    area,
  });
  const notes = evaluateChecks(
    chest({
      objects: [
        part("Body", 1200, 9.4),
        part("Eye L", 150, 0.05),
        part("Eye R", 150, 0.05),
        part("Crown", 100, 0.5),
      ],
      nonManifold: [{ name: "Body", edges: 8 }],
    }),
  ).notes.join("\n");
  assert.match(
    notes,
    /Dense parts \(share of the triangles on share of the surface\): "Eye L" 9% on 0\.5%, "Eye R" 9% on 0\.5%\. Together 19% on 1\.0%\./,
  );
  assert.doesNotMatch(
    notes,
    /"Crown"/,
    "6% of the triangles on 5% of the surface is in proportion",
  );
  assert.match(notes, /Non-manifold: 8 edges in "Body" join three or more faces/);
  assert.doesNotMatch(
    evaluateChecks(chest({ objects: [part("Body", 300, 9), part("Eye", 100, 0.1)] })).notes.join(),
    /Dense/,
    "models under 500 triangles have little to save",
  );
});

test("voxel models keep faces on the axes and vertices on the declared grid", () => {
  const size = 1 / 16;
  const lattice = (n: number, step = size) => Array.from({ length: n + 1 }, (_, i) => i * step);
  const voxels = (grid: NonNullable<CheckFacts["grid"]>, extra: Partial<CheckFacts> = {}) =>
    evaluateChecks(chest({ grid, ...extra }), undefined, { voxelSize: size });

  const sound = voxels({
    faces: 400,
    aligned: 400,
    offsets: [lattice(16), lattice(9), lattice(10)],
  });
  assert.deepEqual(sound.errors, []);
  assert.ok(sound.passed.includes("axis-aligned faces"));
  assert.ok(sound.passed.includes("voxel size 0.0625 m"));
  assert.doesNotMatch(sound.notes.join(), /Voxel grid/);

  // Built at 1/8 in a 1/16 pack: every vertex fits the declared grid, but only on even steps.
  const coarse = voxels({
    faces: 400,
    aligned: 400,
    offsets: [lattice(8, 2 * size), lattice(5, 2 * size), lattice(6, 2 * size)],
  });
  assert.deepEqual(coarse.errors, []);
  assert.match(
    coarse.notes.join(),
    /every vertex sits on a 0\.125 m grid, 2 times the declared 0\.0625 m/,
  );

  const sloped = voxels({ faces: 400, aligned: 360 });
  assert.match(
    sloped.errors[0]!,
    /^Voxel grid: 40 of 400 triangles \(10%\) do not face along an axis, but a voxel model is cubes on one grid\. Rebuild the sloped or round parts with catkit_voxels at 0\.0625 m/,
  );

  // A part built at 1/32 in a 1/16 pack puts vertices between the pack's voxels.
  const mixed = voxels({
    faces: 400,
    aligned: 400,
    offsets: [lattice(16), [...lattice(4), 0.28125, 0.3125], lattice(10)],
  });
  assert.match(
    mixed.errors[0]!,
    /^Voxel grid: a vertex at Y=-0\.0187 m sits 28\.1 cm along Y from the model's minimum, 4\.50 voxels, off the declared 0\.0625 m grid\. The offsets fit 0\.03125 m voxels \(1\/2 of it\)/,
  );
  assert.match(
    voxels({ faces: 400, aligned: 400, offsets: [lattice(16), null, lattice(10)] }).errors[0]!,
    /over 600 positions along Y/,
  );

  // Diagonal voxel contacts and whole-voxel gaps are voxel art; other inner faces still are not.
  const notes = voxels(
    { faces: 400, aligned: 400, offsets: [lattice(16), lattice(9), lattice(10)] },
    {
      nonManifold: [
        { name: "Body", edges: 6, diagonal: 6 },
        { name: "Lid", edges: 5, diagonal: 1 },
      ],
      gaps: [
        { parts: ["Body", "Lid"], width: 0.0625 },
        { parts: ["Body", "Hinge.001"], width: 0.02 },
      ],
    },
  ).notes.join("\n");
  assert.doesNotMatch(notes, /"Body" join/);
  assert.match(notes, /Non-manifold: 4 edges in "Lid"/);
  assert.doesNotMatch(notes, /"Body", "Lid" leave/);
  assert.match(notes, /"Body", "Hinge\.001" leave a 2\.0 cm slit/);

  // A gap beside a part meant to stand apart is intended.
  const steam = evaluateChecks(
    chest({ gaps: [{ parts: ["Steam.001", "Body"], width: 0.02 }] }),
    undefined,
    { separateParts: ["Steam*"] },
  ).notes.join("\n");
  assert.doesNotMatch(steam, /slit/);

  // Without a declared voxel size, a lattice model is judged like any other.
  const plain = evaluateChecks(
    chest({
      grid: { faces: 400, aligned: 380 },
      nonManifold: [{ name: "Body", edges: 6, diagonal: 6 }],
    }),
  );
  assert.deepEqual(plain.errors, []);
  assert.ok(!plain.passed.some((name) => /voxel|axis/.test(name)));
  assert.match(plain.notes.join(), /Non-manifold: 6 edges in "Body"/);
});

test("ready runs the checks first, and the reviewer follows up on its previous findings", (t) =>
  contextStorage.run(new ContextContainer(), () => checkGateAndMemory(t)));

async function checkGateAndMemory(t: TestContext) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-review-checks-"));
  process.env.CATKIT_DATA_DIR = directory;
  const saved = { ...readyReviewer };
  t.after(() => {
    Object.assign(readyReviewer, saved);
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  let facts = chest({
    floating: [{ parts: ["Lid"], partCount: 1, gap: 0.03, above: 0.53, size: 1 }],
  });
  const calls: string[] = [];
  readyReviewer.measure = async () => {
    calls.push("measure");
    return facts;
  };
  readyReviewer.render = async ({ view }) => {
    calls.push(view ?? "perspective");
    return {
      report: {
        coordinateSystem: "Z-up",
        meshCount: 3,
        vertices: 24,
        triangles: 36,
        bounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] },
        objects: [],
        materials: [],
        warnings: [],
      },
      previewBase64: "AAAA",
    };
  };
  const prompts: string[] = [];
  const systems: string[] = [];
  let reply = '{"verdict":"revise","defects":["The lid hinge is hidden behind the strap."]}';
  const usage = {
    modelId: "gpt-6.1-sol",
    inputTokens: 5770,
    outputTokens: 300,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 120,
  };
  readyReviewer.judge = async ({ system, prompt }) => {
    calls.push("judge");
    prompts.push(prompt);
    systems.push(system);
    return { text: reply, usage };
  };

  const pack = createPack("Chests");
  const planned = (await planModel.execute!(
    {
      packId: pack.id,
      name: "Chest – Oak",
      brief: "An oak chest.",
      triangleBudget: 40,
      acceptance: {
        maxMaterials: null,
        size: null,
        requiredParts: ["Hinge"],
        mustTouch: null,
        mustNotIntersect: null,
        separateParts: [],
      },
    },
    {} as never,
  )) as {
    id: string;
    acceptance?: unknown;
    triangleBudget?: number;
    effectiveTriangleBudget: unknown;
  };
  assert.deepEqual(planned.acceptance, { requiredParts: ["Hinge"] });
  assert.equal(planned.triangleBudget, 40);
  assert.deepEqual(planned.effectiveTriangleBudget, { triangles: 40, source: "model" });
  const sibling = (await planModel.execute!(
    { packId: pack.id, name: "Chest – Pine", brief: "A pine chest." },
    {} as never,
  )) as { id: string };
  updateModel(pack.id, sibling.id, { status: "ready" });
  const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  addRevision(pack.id, planned.id, glb, "blender", "Create");
  type Result = {
    status: string;
    reviews?: unknown;
    acceptance?: unknown;
    readyReview: {
      verdict: string;
      defects: string[];
      reviewer: string;
      images: unknown[];
      checks?: { status: string; errors: string[] };
      previous?: Array<{ defect: string; status: string }>;
      usage?: typeof usage;
      judgeMs?: number;
      next?: string;
      carriedOver?: boolean;
      moved?: number[];
    };
  };
  const ready = (extra = {}) =>
    editModel.execute!(
      { packId: pack.id, modelId: planned.id, status: "ready", ...extra },
      {} as never,
    ) as Promise<Result>;

  // A pack-wide request names several models; the reviewer is told to take only this one's part.
  const message = eveMessageBody("gpt-6-luna", "Make oak and pine chests with brass hinges.", [], {
    catkitPackId: pack.id,
    threadScope: { kind: "pack" },
  }).message[0]!;
  if (message.type === "text") rememberReviewRequest(message.text);

  // A measured failure returns at once: no renders, no reviewer, no tokens.
  const gated = await ready();
  assert.deepEqual(calls, ["measure"]);
  assert.equal(gated.status, "in-progress");
  assert.equal(gated.readyReview.verdict, "revise");
  assert.equal(gated.readyReview.reviewer, checksReviewer);
  assert.deepEqual(gated.readyReview.images, []);
  assert.equal(gated.readyReview.usage, undefined);
  assert.match(gated.readyReview.defects[0]!, /^Floating: "Lid"/);
  assert.match(gated.readyReview.next!, /no renders were reviewed/);

  // Once the checks pass, the reviewer is told so and judges the renders.
  facts = chest();
  calls.length = 0;
  const first = await ready();
  assert.deepEqual(calls, ["measure", "review", "contacts", "judge"]);
  assert.equal(first.readyReview.verdict, "revise");
  assert.deepEqual(first.readyReview.usage, usage);
  assert.equal(typeof first.readyReview.judgeMs, "number");
  assert.equal(first.readyReview.checks?.status, "pass");
  assert.match(prompts[0]!, /automatic checks passed: glTF validation, floating parts, z-fighting/);
  assert.match(prompts[0]!, /triangles 36 ≤ 40 \(model budget\)/);
  assert.match(prompts[0]!, /apply only what concerns "Chest – Oak"/);
  // The pack index names the sibling, its approval and its family; the reviewer opens it if needed.
  assert.match(prompts[0]!, /The pack index lists the other models\./);
  assert.match(
    prompts[0]!,
    /\n- "Chest – Pine" \([0-9a-f-]{36}\): ready \(approved\); nothing built yet; family "chest"/,
  );
  assert.doesNotMatch(prompts[0]!, /previous review/);
  // The history is the reviewer's memory, not the builder's output.
  assert.equal(first.reviews, undefined);
  assert.equal(getPack(pack.id).models[0]!.reviews?.length, 1);

  // Nothing changed since that verdict: it is carried over without renders or a judge call.
  calls.length = 0;
  const unchanged = await ready();
  assert.deepEqual(calls, []);
  assert.equal(unchanged.status, "in-progress");
  assert.equal(unchanged.readyReview.carriedOver, true);
  assert.deepEqual(unchanged.readyReview.defects, ["The lid hinge is hidden behind the strap."]);
  assert.match(unchanged.readyReview.next!, /Carried over/);

  // A new brief is reviewed again; the previous findings are a checklist, not a verdict.
  reply = '{"previous":[{"finding":1,"status":"fixed"}],"verdict":"ready","defects":[]}';
  const second = await ready({ brief: "An oak chest with a brass hinge on the back." });
  assert.match(
    prompts[1]!,
    /Findings of the previous review, of this same revision, to check:\n1\. The lid hinge is hidden behind the strap\./,
  );
  assert.doesNotMatch(prompts[1]!, /asked for revision|approved it/);
  for (const anchor of [/bar does not rise/, /keep its verdict/, /unchanged revision/])
    assert.doesNotMatch(systems[1]!, anchor);
  assert.match(systems[1]!, /judge the images against the brief from scratch/);
  assert.equal(second.status, "ready");
  assert.deepEqual(second.readyReview.previous, [
    { defect: "The lid hinge is hidden behind the strap.", status: "fixed" },
  ]);

  // A current approval makes ready instant; a changed request is reviewed again.
  updateModel(pack.id, planned.id, { status: "in-progress" });
  const instant = await ready();
  assert.equal(instant.status, "ready");
  assert.equal(instant.readyReview.carriedOver, true);
  assert.equal(prompts.length, 2);
  rememberReviewRequest("Give the oak chest iron hinges instead.");
  // A finding called present stays a defect even if the reply forgets to repeat it.
  reply = '{"previous":[],"verdict":"revise","defects":[]}';
  updateModel(pack.id, planned.id, { status: "in-progress" });
  const third = await ready();
  assert.equal(prompts.length, 3);
  assert.match(prompts[2]!, /Give the oak chest iron hinges instead/);
  // An approval with no findings leaves nothing to check and no verdict to lean on.
  assert.doesNotMatch(prompts[2]!, /previous review/);
  assert.equal(third.readyReview.verdict, "ready", "nothing was pending after an approval");
  assert.equal(getPack(pack.id).models[0]!.reviews?.length, 3);

  // A pivot fix moves the approved revision as a whole: the checks run, the approval stands.
  // glTF's +Y is Blender's +Z.
  addRevision(pack.id, planned.id, moveGlb(glb, [0, 0.01, 0]), "blender", "Lower the pivot");
  rememberReviewRequest("The pivot is 1 cm too low.");
  updateModel(pack.id, planned.id, { status: "in-progress" });
  calls.length = 0;
  const pivot = await ready();
  assert.deepEqual(calls, ["measure"]);
  assert.equal(pivot.status, "ready");
  assert.equal(pivot.readyReview.carriedOver, true);
  assert.deepEqual(
    pivot.readyReview.moved?.map((value) => Math.round(value * 1000) + 0),
    [0, 0, 10],
  );
  assert.equal(prompts.length, 3);
  // Recorded, so asking again is instant; a new brief is judged again.
  updateModel(pack.id, planned.id, { status: "in-progress" });
  assert.equal((await ready()).readyReview.carriedOver, true);
  assert.equal(getPack(pack.id).models[0]!.reviews?.length, 4);
  addRevision(pack.id, planned.id, moveGlb(glb, [0, 0.02, 0]), "blender", "Lower it more");
  await ready({ brief: "An oak chest, pivot at its base." });
  assert.equal(prompts.length, 4);

  // Acceptance edits apply before the review: {} clears the criteria, null keeps them.
  facts = chest({ objects: chest().objects.slice(0, 2) });
  calls.length = 0;
  const missing = await ready({ acceptance: null, brief: "An oak chest with hinges." });
  assert.match(missing.readyReview.defects[0]!, /Missing parts: "Hinge"/);
  assert.deepEqual(calls, ["measure"]);
  const cleared = await editModel.execute!(
    { packId: pack.id, modelId: planned.id, acceptance: {} },
    {} as never,
  );
  assert.equal((cleared as { acceptance?: unknown }).acceptance, undefined);

  // A reply that cannot be read leaves the review unavailable but still reports its tokens.
  reply = "I think it looks fine.";
  const unreadable = await ready();
  assert.equal(unreadable.readyReview.verdict, "unavailable");
  assert.deepEqual(unreadable.readyReview.usage, usage);
}

test(
  "Blender measures floating, coincident and inside-out parts, and keeps palette colours saturated",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
    timeout: 120_000,
  },
  () => {
    const result = spawnSync(
      blender,
      [
        "--background",
        "--factory-startup",
        "--python-exit-code",
        "1",
        "--python",
        fileURLToPath(new URL("./blender_checks_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 110_000, maxBuffer: 4 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);

test(
  "the checks view measures an exported GLB without rendering",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
    timeout: 120_000,
  },
  () => {
    const measure = (fixture: string) => {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-checks-test-"));
      try {
        const render = fs.readFileSync(
          new URL("../scripts/blender_inspect.py", import.meta.url),
          "utf8",
        );
        const script = buildBlenderJobScript({
          work,
          input: fileURLToPath(new URL(`../fixtures/${fixture}`, import.meta.url)),
          report: path.join(work, "report.json"),
          code: `catkit_view = "checks"\n${render}`,
        });
        fs.writeFileSync(path.join(work, "job.py"), script);
        const result = spawnSync(
          blender,
          [
            "--background",
            "--factory-startup",
            "--python-exit-code",
            "1",
            "--python",
            path.join(work, "job.py"),
          ],
          { encoding: "utf8", timeout: 100_000, maxBuffer: 4 * 1024 * 1024 },
        );
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.equal(fs.existsSync(path.join(work, "preview.png")), false);
        return JSON.parse(fs.readFileSync(path.join(work, "checks.json"), "utf8")) as CheckFacts;
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
    };
    const lantern = evaluateChecks(measure("lantern.glb"));
    assert.equal(lantern.status, "pass", lantern.errors.join("\n"));
    // The test critter's head hovers 2.5 cm above its body.
    const critter = evaluateChecks(measure("jointed-critter.glb"));
    assert.equal(critter.status, "fail");
    assert.match(critter.errors[0]!, /^Floating: "head" is 2\.5 cm from "body" at X=/);
  },
);
