import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { evaluateChecks, type CheckFacts } from "../agent/lib/model-checks.ts";
import { describeClip, glbClips } from "../src/shared/glb-clips.ts";
import type { GlbDocument } from "../src/shared/glb-complexity.ts";
import { parseGlb, writeGlb } from "../src/shared/glb.ts";
import { HUMANOID_BONES, hasHumanoidSkeleton, humanoidIssues } from "../src/shared/humanoid.ts";

const fixture = (name: string) => fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
const adult = fixture("humanoid-adult.glb");
const chibi = fixture("humanoid-chibi.glb");
const documentOf = (bytes: Uint8Array) =>
  structuredClone(parseGlb(bytes).document) as GlbDocument & {
    nodes: Array<{
      name: string;
      rotation?: number[];
      translation?: number[];
      children?: number[];
    }>;
  };
const node = (document: ReturnType<typeof documentOf>, name: string) =>
  document.nodes.find((item) => item.name === name)!;

test("both characters are on the standard humanoid, whatever their proportions", () => {
  assert.equal(Object.keys(HUMANOID_BONES).length, 22);
  for (const glb of [adult, chibi]) {
    assert.deepEqual(humanoidIssues(documentOf(glb)), []);
    assert.ok(hasHumanoidSkeleton(documentOf(glb)));
  }
  const worm = documentOf(fixture("skinned-worm.glb"));
  assert.match(humanoidIssues(worm)[0]!, /missing 22 of its 22 bones.*catkit_add_humanoid/);
  assert.match(humanoidIssues(documentOf(fixture("cart.glb")))[0]!, /has no skeleton/);
});

test("a misnamed bone, a wrong parent, a turned bone or an A-pose is off the standard", () => {
  const misnamed = documentOf(adult);
  node(misnamed, "LeftHand").name = "lefthand";
  assert.match(
    humanoidIssues(misnamed)[0]!,
    /missing 1 .*\(LeftHand\); lefthand should be LeftHand/,
  );

  const reparented = documentOf(adult);
  const neck = reparented.nodes.indexOf(node(reparented, "Neck"));
  for (const item of reparented.nodes)
    if (item.children) item.children = item.children.filter((child) => child !== neck);
  node(reparented, "Spine").children!.push(neck);
  assert.match(humanoidIssues(reparented).join(" "), /Neck is under Spine, not Chest/);

  // Hips turned a quarter about its length: its axes are off, though its joints aren't.
  const turned = documentOf(adult);
  const hips = node(turned, "Hips");
  const [x, y, z, w] = hips.rotation ?? [0, 0, 0, 1];
  // hips.rotation × (0, sin 45°, 0, cos 45°): a further 90° about its own Y.
  const s = Math.SQRT1_2;
  hips.rotation = [s * (x! - z!), s * (y! + w!), s * (z! + x!), s * (w! - y!)];
  assert.match(humanoidIssues(turned).join(" "), /bones rest turned off the standard \(Hips 90°/);

  // Arms hanging 45° down: the elbows sit below the shoulders' line.
  const aPose = documentOf(adult);
  const lowerArm = node(aPose, "LeftLowerArm");
  const [, length] = lowerArm.translation!;
  lowerArm.translation = [length! * Math.SQRT1_2, length! * Math.SQRT1_2, 0];
  assert.match(
    humanoidIssues(aPose).join(" "),
    /off the T-pose: LeftLowerArm is 45° off LeftUpperArm's direction/,
  );
});

test("root motion: a walk's travel is read from the Root bone; in-place clips have none", () => {
  const clips = glbClips(adult);
  const walk = clips.find((clip) => clip.name === "walk")!;
  assert.deepEqual(walk.rootMotion, { distance: 0.756, travel: [0, 0, 0.756] });
  assert.equal(clips.find((clip) => clip.name === "idle")!.rootMotion, undefined);
  assert.equal(describeClip(walk), "walk (loops, 1.00 s, root motion 0.76 m forward)");
  assert.equal(glbClips(chibi).find((clip) => clip.name === "walk")!.rootMotion?.distance, 0.261);
  assert.ok(glbClips(fixture("jointed-critter.glb")).every((clip) => !clip.rootMotion));
  // A rig that only names its top bone Root, as imported ones do, has no root motion.
  const { document, binary } = parseGlb(adult);
  node(document as ReturnType<typeof documentOf>, "Head").name = "Skull";
  assert.ok(glbClips(writeGlb(document, binary)).every((clip) => !clip.rootMotion));
});

test("a model that declares the standard skeleton is held to it by the automatic checks", () => {
  const facts: CheckFacts = {
    objects: [
      { name: "Body", triangles: 400, degenerate: 0, min: [-0.88, -0.2, 0], max: [0.88, 0.2, 1.8] },
    ],
    materials: ["Skin"],
    parts: 1,
    bounds: { min: [-0.88, -0.2, 0], max: [0.88, 0.2, 1.8] },
  };
  const passed = evaluateChecks(
    facts,
    undefined,
    { skeleton: "humanoid" },
    undefined,
    undefined,
    adult,
  );
  assert.ok(passed.passed.includes("standard humanoid skeleton"));
  const worm = evaluateChecks(
    facts,
    undefined,
    { skeleton: "humanoid" },
    undefined,
    undefined,
    fixture("skinned-worm.glb"),
  );
  assert.equal(worm.status, "fail");
  assert.match(worm.errors.join(" "), /Standard humanoid skeleton: missing 22/);
  // Undeclared, a worm is just a worm.
  assert.equal(
    evaluateChecks(facts, undefined, {}, undefined, undefined, fixture("skinned-worm.glb")).errors
      .length,
    0,
  );
});
