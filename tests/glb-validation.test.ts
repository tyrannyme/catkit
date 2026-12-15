import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { previewSavedBlenderRevision } from "../agent/lib/blender-preview.ts";
import { inspectGlbComplexity } from "../src/shared/glb-complexity.ts";
import { inspectGlbValidation } from "../agent/lib/glb-validation.ts";

const fixture = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));

test("validates a real Blender-exported GLB", async () => {
  const result = await inspectGlbValidation(fixture);
  assert.notEqual(result.status, "failed");
  if (result.status === "failed") return;
  assert.equal(result.errors, 0);
  assert.equal(result.truncated, false);
});

test("finds an out-of-bounds index in an otherwise parseable GLB", async () => {
  const bytes = Buffer.from(fixture);
  const jsonLength = bytes.readUInt32LE(12);
  const document = JSON.parse(bytes.toString("utf8", 20, 20 + jsonLength));
  const primitive = document.meshes[0].primitives[0];
  const accessor = document.accessors[primitive.indices];
  const view = document.bufferViews[accessor.bufferView];
  assert.equal(accessor.componentType, 5123); // Fixture uses unsigned 16-bit indices.
  const binStart = 20 + jsonLength + 8;
  bytes.writeUInt16LE(
    document.accessors[primitive.attributes.POSITION].count,
    binStart + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
  );

  const result = await inspectGlbValidation(bytes);
  assert.equal(result.status, "issues");
  assert.ok(result.errors > 0);
  assert.ok(result.issues.some((issue) => issue.code === "ACCESSOR_INDEX_OOB"));
  assert.match(result.guidance, /repair errors before marking ready/);
});

test("a fault on every mesh is one issue that names them, and missing tangents are none", async () => {
  const result = await inspectGlbValidation(fixture, async (_bytes, options) => {
    assert.deepEqual(options?.ignoredIssues, ["MESH_PRIMITIVE_GENERATED_TANGENT_SPACE"]);
    const messages = [0, 0, 99].map((mesh) => ({
      code: "ACCESSOR_INVALID_FLOAT",
      severity: 1 as const,
      message: "Not a number.",
      pointer: `/meshes/${mesh}/primitives/0/attributes/POSITION`,
    }));
    return {
      issues: {
        numErrors: 0,
        numWarnings: 3,
        numInfos: 0,
        numHints: 0,
        truncated: false,
        messages,
      },
    };
  });
  assert.ok(result.status === "issues" && result.issues.length === 1);
  assert.equal(result.issues[0]!.count, 3);
  assert.match(result.issues[0]!.in![0]!, /^mesh "/);
  assert.equal(result.issues[0]!.in![1], "/meshes/99/primitives/0/attributes/POSITION");
});

test("does not describe truncated or rejected validation as clean", async () => {
  const incomplete = await inspectGlbValidation(fixture, async () => ({
    issues: {
      numErrors: 0,
      numWarnings: 0,
      numInfos: 100,
      numHints: 0,
      truncated: true,
      messages: [],
    },
  }));
  assert.equal(incomplete.status, "incomplete");
  assert.match(incomplete.guidance, /rerun validation/);

  const failed = await inspectGlbValidation(fixture, async () => {
    throw new Error("Validator crashed");
  });
  assert.equal(failed.status, "failed");
  if (failed.status !== "failed") return;
  assert.match(failed.error, /Validator crashed/);
  assert.match(failed.guidance, /did not complete/);
});

test("saved revision returns actual export counts and validation even with preview disabled", async () => {
  const result = await previewSavedBlenderRevision({
    model: fixture,
    enabled: false,
    userPrompt: "Inspect saved fixture",
    report: {
      coordinateSystem: "Blender Z-up",
      meshCount: 0,
      vertices: 0,
      triangles: 0,
      bounds: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] },
      objects: [],
      materials: [],
      warnings: [],
    },
  });
  assert.equal(result.previewBase64, undefined);
  assert.notEqual(result.validation.status, "failed");
  assert.ok("triangles" in result.exported);
  assert.equal(result.exported.triangles, inspectGlbComplexity(fixture).triangles);
  assert.equal(result.exported.uniqueMaterials, inspectGlbComplexity(fixture).uniqueMaterials);
  assert.match(result.verification, /not visually verified/);
});
