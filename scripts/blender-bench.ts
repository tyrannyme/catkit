/**
 * Times CatKit's Blender calls against the Blender on CATKIT_BLENDER_PORT, the way the
 * agent's tools make them: a no-op job, create and refine scripts with export,
 * the create/refine preview (perspective with checks), an inspect view, a ready
 * review's sheet and close-ups, and the automatic checks.
 *
 *   CATKIT_BLENDER_PORT=9891 node scripts/blender-bench.ts [rounds] [--json]
 *
 * Start your own Blender first (node bin/catkit.mjs blender serve --port <port>); never
 * point this at a Blender someone else is using.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { callBlender } from "../agent/lib/blender.ts";
import { runBlenderJob } from "../agent/lib/blender-job.ts";
import { measureBlenderChecks, renderBlenderPreview } from "../agent/lib/blender-preview.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
process.env.CATKIT_APP_ROOT ??= root;
if (!process.env.CATKIT_BLENDER_PORT) {
  console.error("Set CATKIT_BLENDER_PORT to your own Blender's port.");
  process.exit(1);
}
const args = process.argv.slice(2);
const rounds = Number(args.find((arg) => /^\d+$/.test(arg)) ?? 5);
const model = fs.readFileSync(path.join(root, "fixtures/cart.glb"));

// A small built model: a few primitives with modifiers, like a typical create call.
const createCode = `
import bpy
for index in range(6):
    bpy.ops.mesh.primitive_cube_add(size=0.4, location=(index * 0.5, 0, 0.2))
    bpy.context.active_object.modifiers.new("Bevel", "BEVEL").segments = 2
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.3, location=(0, 0, 0.8), segments=16, ring_count=8)
`;

// A refine call: the saved GLB comes back in and gets a small change.
const refineCode = `
for obj in catkit_scene.objects:
    if obj.type == "MESH":
        obj.scale.z *= 1.05
`;

const calls: Record<string, () => Promise<unknown>> = {
  noop: () => callBlender("pass"),
  create: () => runBlenderJob({ code: createCode, userPrompt: "bench create" }),
  refine: () => runBlenderJob({ input: model, code: refineCode, userPrompt: "bench refine" }),
  // What blender_create_model and blender_refine_model render after their script.
  preview: () => renderBlenderPreview({ model, userPrompt: "bench preview", checks: true }),
  inspect: () => renderBlenderPreview({ model, userPrompt: "bench inspect", view: "side" }),
  // A ready review renders both for each model.
  review: () => renderBlenderPreview({ model, userPrompt: "bench review", view: "review" }),
  contacts: () => renderBlenderPreview({ model, userPrompt: "bench contacts", view: "contacts" }),
  checks: () => measureBlenderChecks(model),
};

const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
};

// One warm-up round loads the job scripts and compiles Cycles kernels.
for (const call of Object.values(calls)) await call();
const times: Record<string, number[]> = Object.fromEntries(
  Object.keys(calls).map((name) => [name, []]),
);
for (let round = 0; round < rounds; round += 1) {
  for (const [name, call] of Object.entries(calls)) {
    const started = performance.now();
    await call();
    times[name]!.push(performance.now() - started);
  }
}
const summary = Object.fromEntries(
  Object.entries(times).map(([name, values]) => [
    name,
    {
      median: quantile(values, 0.5) / 1000,
      p90: quantile(values, 0.9) / 1000,
      runs: values.map((value) => Math.round(value) / 1000),
    },
  ]),
);
if (args.includes("--json")) console.log(JSON.stringify(summary));
else
  for (const [name, { median, p90, runs }] of Object.entries(summary))
    console.log(
      `${name.padEnd(9)} median ${median.toFixed(2)} s  p90 ${p90.toFixed(2)} s  [${runs.join(", ")}]`,
    );
