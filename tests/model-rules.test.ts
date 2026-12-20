import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { inspectGlbComplexity, type GlbComplexity } from "../src/shared/glb-complexity.ts";
import {
  checkModelRules,
  materialRule,
  gridRule,
  nameRule,
  pivotRule,
  scaleRule,
  triangleRule,
} from "../src/shared/model-rules.ts";
import { DEFAULT_TRIANGLE_BUDGET, type TriangleBudget } from "../src/shared/triangle-budget.ts";

const budget: TriangleBudget = { triangles: 3_500, source: "pack" };

type Bounds = NonNullable<GlbComplexity["bounds"]>;
const box = (min: Bounds["min"], max: Bounds["max"]): Bounds => ({ min, max });
const barrel = box([-0.4, 0, -0.4], [0.4, 1.3, 0.4]);

test("triangles must not exceed the effective budget, and the detail names whose it is", () => {
  const pack = { triangles: 16_000, source: "pack" } as const;
  assert.equal(triangleRule(196, pack).status, "pass");
  assert.equal(triangleRule(16_000, pack).status, "pass");
  const over = triangleRule(17_179, pack);
  assert.equal(over.status, "fail");
  assert.equal(over.detail, "17,179 of 16,000 (pack budget).");
  assert.equal(triangleRule(12_400, pack).detail, "12,400 of 16,000 (pack budget).");
  assert.equal(
    triangleRule(2_700, { triangles: 2_600, source: "model" }).detail,
    "2,700 of 2,600 (model budget).",
  );
  assert.equal(
    triangleRule(30_000, { triangles: DEFAULT_TRIANGLE_BUDGET, source: "default" }).detail,
    "30,000 of 25,000 (default budget).",
  );
});

test("scale fails when the largest dimension is outside the plausible range", () => {
  assert.deepEqual(scaleRule(barrel), {
    rule: "scale",
    label: "Scale in metres",
    status: "pass",
    detail: "0.80 × 1.30 × 0.80 m.",
  });
  // Exported in centimetres: a 1.3 m barrel becomes 130 m.
  assert.equal(scaleRule(box([-40, 0, -40], [40, 130, 40])).status, "fail");
  assert.equal(scaleRule(box([-0.004, 0, -0.004], [0.004, 0.013, 0.004])).status, "fail");
  // Unless the plan gives the size: a coin is that small.
  assert.equal(scaleRule(box([-0.004, 0, -0.004], [0.004, 0.013, 0.004]), true).status, "pass");
  assert.equal(scaleRule(undefined).status, "fail");
});

test("the pivot rule uses the Godot check's base and footprint limits", () => {
  assert.equal(pivotRule(undefined, barrel).status, "pass");
  // Briar and Daisy Verge: the lowest point is 8.7 cm below the origin.
  const sunk = pivotRule(undefined, box([-1.5, -0.087, -1], [1.2, 0.75, 1.05]));
  assert.equal(sunk.status, "fail");
  assert.match(sunk.detail, /^Base is 8\.7 cm below the origin \(limit 1\.0 cm\)\./);
  // The inn's porch pulls its footprint centre 35 cm forward.
  const inn = pivotRule(undefined, box([-2.56, 0, -2.2], [2.56, 5.18, 2.9]));
  assert.equal(inn.status, "fail");
  assert.equal(
    inn.detail,
    "Footprint centre is 35.0 cm from the origin (limit 1.0 cm). It declares no pivot, so it is held to its bottom centre, as a piece that stands on the ground.",
  );
});

test("a declared pivot replaces the bottom centre, and is still held", () => {
  // A door hinged on its left edge: X min on the origin, base on the ground.
  const hinge = { x: "min", y: "center", z: "min", reason: "Door hinge." } as const;
  const door = pivotRule(hinge, box([0, 0, -0.03], [0.9, 2, 0.03]));
  assert.equal(door.status, "pass");
  assert.equal(door.label, "Pivot as declared");
  assert.equal(door.detail, "X min, Y center, Z min: Door hinge.");
  // The same door centred, as it would be without the hinge at its edge.
  const centred = pivotRule(hinge, box([-0.45, 0, -0.03], [0.45, 2, 0.03]));
  assert.equal(centred.status, "fail");
  assert.match(centred.detail, /^Declared pivot: the X min is 45\.0 cm from the origin/);

  // The signpost's post stands on the origin: only its base can be measured.
  const post = { x: "any", y: "any", z: "min", reason: "Post on the origin." } as const;
  assert.equal(pivotRule(post, box([-0.9, 0, -0.5], [1.24, 3.16, 0.45])).status, "pass");
  assert.equal(pivotRule(post, box([-0.9, -0.05, -0.5], [1.24, 3.1, 0.45])).status, "fail");
});

test("the grid rule appears only on kit pieces", () => {
  const wall = box([0, 0, -0.2], [2, 3, 0]);
  assert.equal(gridRule({ x: 2, z: 3 }, wall).detail, "Whole cells of X 2 m, Z 3 m.");
  assert.equal(gridRule({ x: 2 }, box([0, 0, -0.2], [1.9, 3, 0])).status, "fail");
  const complexity = {
    triangles: 100,
    bounds: wall,
    uniqueMaterials: 1,
    untexturedMaterials: 0,
  };
  const rules = (acceptance?: { grid: { x: number } }) =>
    checkModelRules(
      { name: "Wall straight", ...(acceptance ? { acceptance } : {}) },
      complexity,
      budget,
    ).rules.map((rule) => rule.rule);
  assert.ok(rules({ grid: { x: 2 } }).includes("grid"));
  assert.ok(!rules().includes("grid"));
});

test("names must export as clean kebab-case file names", () => {
  assert.deepEqual(nameRule("Crooked Fox Inn"), {
    rule: "name",
    label: "File name",
    status: "pass",
    detail: "Exports as crooked-fox-inn.glb.",
  });
  assert.equal(nameRule("Market barrel").status, "pass");
  assert.equal(nameRule("Post-and-rail Fence 2").status, "pass");
  const apostrophe = nameRule("Cooper's Barrel and Sack");
  assert.equal(apostrophe.status, "fail");
  assert.match(
    apostrophe.detail,
    /^Exports as cooper-s-barrel-and-sack\.glb\. Use only Latin letters/,
  );
  assert.equal(nameRule("Cube.017").status, "fail");
  assert.match(nameRule("Cube 017").detail, /descriptive name/);
  assert.match(nameRule("Barrel final").detail, /Drop “final”/);
  assert.match(nameRule("Barrel v2").detail, /Drop “v2”/);
  assert.equal(nameRule("Café sign").status, "fail");
  assert.equal(nameRule("Two  spaces").status, "fail");
  assert.equal(nameRule("Ox").status, "fail");
  assert.equal(
    nameRule("A very long name for a market barrel with hoops and a lid").status,
    "fail",
  );
});

test("one atlas or a few flat colours pass; mixed or many materials only warn", () => {
  assert.equal(materialRule(1, 0).status, "pass");
  assert.deepEqual(materialRule(14, 3), {
    rule: "material",
    label: "Palette materials",
    status: "warn",
    detail: "14 materials (3 flat colours); past 8, use one palette-atlas material.",
    shared: "Over 8 materials; use one palette-atlas material.",
  });
  // Flat plastic colours, one material each, tint per colour like an atlas.
  assert.deepEqual(materialRule(3, 3), {
    rule: "material",
    label: "Palette materials",
    status: "pass",
    detail: "3 flat colours, each its own colour slot.",
  });
  assert.equal(materialRule(1, 1).status, "pass");
  assert.equal(materialRule(12, 12).status, "warn");
  // Printed eyes on a textured material beside flat colours pass; two textures warn.
  assert.match(materialRule(3, 2).detail, /2 flat colours.*one textured material for the rest/);
  assert.equal(materialRule(3, 2).status, "pass");
  assert.equal(materialRule(3, 1).status, "warn");
  assert.match(materialRule(3, 1).detail, /at most one more texture/);
  assert.equal(materialRule(0, 0).status, "warn");
  // A painted model passes, and says it gave up per-colour tints for one painted texture.
  assert.equal(materialRule(1, 0, 1).status, "pass");
  assert.match(
    materialRule(1, 0, 1).detail,
    /painted texture, not the palette atlas.*only as a whole/,
  );
  // Cards need a cutout material of their own beside the one main material: a tree passes,
  // an all-card tuft passes, and a third material still warns.
  assert.equal(materialRule(2, 0, 0, 1).status, "pass");
  assert.match(materialRule(2, 0, 0, 1).detail, /cutout material of their own/);
  assert.equal(materialRule(1, 0, 0, 1).detail, "One cutout material for its cards.");
  assert.equal(materialRule(3, 0, 0, 1).status, "warn");
  // Materials that differ only in their finish can share the atlas; two atlases can't.
  assert.equal(materialRule(3, 0, 0, 0, 1).detail, "3 materials share one texture.");
  assert.equal(materialRule(4, 1, 0, 0, 1).status, "pass");
  assert.equal(materialRule(3, 0, 0, 1, 2).detail, "2 materials share one texture.");
  assert.equal(materialRule(3, 0, 0, 0, 2).status, "warn");
  assert.equal(materialRule(9, 0, 0, 0, 1).status, "warn");
  // A tiling surface such as wood grain is a slot of its own, beside the atlas or not.
  assert.equal(
    materialRule(2, 0, 0, 0, 1, 1).detail,
    "1 tiling surface, each its own colour slot, and one textured material for the rest.",
  );
  assert.equal(materialRule(4, 1, 0, 0, 0, 3).status, "pass");
  assert.equal(materialRule(3, 0, 0, 0, 2, 1).status, "warn", "two atlases");
  assert.equal(materialRule(9, 0, 0, 0, 1, 8).status, "warn", "too many");
  // A flat colour beside its card material is flat colours with one texture.
  assert.equal(materialRule(2, 1, 0, 1).status, "pass");
});

test("a model fails when any rule fails, and warns only when nothing fails", () => {
  const complexity = (patch: Partial<GlbComplexity>) =>
    ({
      ...inspectGlbComplexity(fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url))),
      ...patch,
    }) as GlbComplexity;
  const lantern = checkModelRules({ name: "Street lantern" }, complexity({}), budget);
  assert.equal(lantern.status, "pass");
  assert.deepEqual(
    lantern.rules.map((rule) => rule.rule),
    ["triangles", "scale", "pivot", "name", "material"],
  );
  const flat = complexity({ uniqueMaterials: 3, untexturedMaterials: 1, colorTextures: 2 });
  assert.equal(checkModelRules({ name: "Street lantern" }, flat, budget).status, "warn");
  assert.equal(checkModelRules({ name: "Lantern v2" }, flat, budget).status, "fail");
});

test("the Kenney cart fixture fails only its footprint", () => {
  const cart = inspectGlbComplexity(
    fs.readFileSync(new URL("../fixtures/cart.glb", import.meta.url)),
  );
  const check = checkModelRules({ name: "Market cart" }, cart, budget);
  assert.equal(check.status, "fail");
  assert.deepEqual(
    check.rules.filter((rule) => rule.status !== "pass").map((rule) => rule.detail),
    [
      "Footprint centre is 2.5 cm from the origin (limit 1.0 cm). It declares no pivot, so it is held to its bottom centre, as a piece that stands on the ground.",
    ],
  );
});

test("rules whose detail counts something share one text, so Releases shows them once", () => {
  // Different counts, same advice: Releases folds these into one warning.
  const mixed = [materialRule(3, 1), materialRule(4, 2), materialRule(4, 1)];
  assert.notEqual(mixed[0]!.detail, mixed[1]!.detail);
  assert.equal(new Set(mixed.map((rule) => rule.shared)).size, 1);
  assert.equal(materialRule(10, 2).shared, materialRule(12, 0).shared);
  const over = (triangles: number) => triangleRule(triangles, budget);
  assert.notEqual(over(4_000).detail, over(5_000).detail);
  assert.equal(over(4_000).shared, over(5_000).shared);
  assert.equal(over(10).shared, undefined);
  const flat = (y: number) => ({
    min: [-0.5, y, -0.5] as [number, number, number],
    max: [0.5, y + 1, 0.5] as [number, number, number],
  });
  assert.equal(pivotRule(undefined, flat(0.1)).shared, pivotRule(undefined, flat(0.3)).shared);
  assert.equal(pivotRule(undefined, flat(0)).shared, undefined);
});

test("a pack that rules out textures can use more than eight flat colours", () => {
  const check = (untexturedMaterials: number, noTextures?: boolean) =>
    checkModelRules(
      { name: "Colour wheel" },
      { triangles: 100, bounds: barrel, uniqueMaterials: 12, untexturedMaterials },
      budget,
      noTextures,
    ).rules.find((r) => r.rule === "material")!;
  assert.equal(check(12).status, "warn");
  assert.equal(check(12, false).status, "warn");
  assert.equal(check(12, true).status, "pass");
  assert.equal(check(10, true).status, "warn");
  assert.equal(materialRule(0, 0, 0, 0, 0, 0, true).status, "warn");
});
