import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { inspectionGlb } from "../agent/lib/inspection-glb.ts";
import { buildBlenderJobScript } from "../agent/lib/blender-job.ts";

const blender = process.env.CATKIT_TEST_BLENDER ?? "blender";
const available = spawnSync(blender, ["--version"], { timeout: 10_000 }).status === 0;

test(
  "inspect frames one mesh at a fractional time in the requested clip",
  { skip: !available, timeout: 180_000 },
  (t) => {
    // The handle moves only through its parent. The first clip closes the door.
    const bytes = fs.readFileSync("fixtures/hinged-door.glb");
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-inspect-node-"));
    t.after(() => fs.rmSync(work, { recursive: true, force: true }));
    const input = path.join(work, "input.glb");
    const report = path.join(work, "report.json");
    const inspectAt = 0.78;
    fs.writeFileSync(input, inspectionGlb(bytes, "handle", "open", inspectAt));
    assert.throws(() => inspectionGlb(bytes, "Lost"), /No GLB node/);
    assert.throws(() => inspectionGlb(bytes, "handle", "Lost"), /No clip/);
    assert.throws(() => inspectionGlb(bytes, "handle", "open", 2), /ends at/);
    const script = path.join(work, "job.py");
    const code = "catkit_view = 'front'\n" + fs.readFileSync("scripts/blender_inspect.py", "utf8");
    fs.writeFileSync(script, buildBlenderJobScript({ work, input, report, code, inspectAt }));
    const result = spawnSync(
      blender,
      ["--background", "--factory-startup", "--python-exit-code", "1", "--python", script],
      { encoding: "utf8", timeout: 150_000 },
    );
    assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
    const geometry = JSON.parse(fs.readFileSync(report, "utf8"));
    assert.equal(geometry.meshCount, 1);
    assert.equal(geometry.objects[0].name, "handle");
    assert.ok(geometry.bounds.max[1] < -0.7, JSON.stringify(geometry.bounds));
    assert.equal(fs.readFileSync(path.join(work, "preview.png")).readUInt32BE(16), 768);
  },
);

test(
  "inspection renders an exported GLB and preserves the original scene",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
    timeout: 180_000,
  },
  (t) => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-inspection-test-"));
    try {
      const report = path.join(work, "report.json");
      const render = fs.readFileSync(
        new URL("../scripts/blender_inspect.py", import.meta.url),
        "utf8",
      );
      const script = [
        "import bpy",
        "original_scene = bpy.context.scene",
        "original_objects = set(bpy.data.objects)",
        "original_active = bpy.context.view_layer.objects.active",
        "cycles_preferences = bpy.context.preferences.addons['cycles'].preferences",
        "cycles_preferences.refresh_devices()",
        "original_backend = cycles_preferences.compute_device_type",
        "original_devices = {(device.id, device.type): device.use for device in cycles_preferences.devices}",
        buildBlenderJobScript({
          work,
          input: path.resolve("fixtures/lantern.glb"),
          report,
          code: `catkit_view = 'perspective'\n${render}`,
        }),
        "assert bpy.context.scene == original_scene",
        "assert set(bpy.data.objects) == original_objects",
        "assert bpy.context.view_layer.objects.active == original_active",
        "assert cycles_preferences.compute_device_type == original_backend",
        "assert all(device.use == original_devices[(device.id, device.type)] for device in cycles_preferences.devices)",
      ].join("\n");
      const scriptPath = path.join(work, "inspect.py");
      fs.writeFileSync(scriptPath, script);
      const result = spawnSync(
        blender,
        ["--background", "--factory-startup", "--python-exit-code", "1", "--python", scriptPath],
        {
          encoding: "utf8",
          timeout: 150_000,
          maxBuffer: 2 * 1024 * 1024,
        },
      );
      assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /\[CatKit preview\] renderer=(OPTIX|METAL|HIP|ONEAPI|CUDA|CPU)/);
      t.diagnostic(result.stdout.match(/\[CatKit preview\] renderer=\w+/)![0]);
      const image = fs.readFileSync(path.join(work, "preview.png"));
      assert.equal(image.toString("hex", 0, 8), "89504e470d0a1a0a");
      assert.equal(image.readUInt32BE(16), 768);
      assert.equal(image.readUInt32BE(20), 768);
      const geometry = JSON.parse(fs.readFileSync(report, "utf8"));
      assert.ok(geometry.triangles > 0);
      assert.ok(geometry.materials.length > 0);
      assert.equal(fs.existsSync(path.join(work, "output.glb")), false);
      if (process.env.CATKIT_TEST_PREVIEW) {
        fs.copyFileSync(path.join(work, "preview.png"), process.env.CATKIT_TEST_PREVIEW);
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  },
);

test(
  "review inspection produces five-view contact sheet and restores the original scene",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
    timeout: 180_000,
  },
  () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-review-test-"));
    try {
      const report = path.join(work, "report.json");
      const render = fs.readFileSync(
        new URL("../scripts/blender_inspect.py", import.meta.url),
        "utf8",
      );
      const script = [
        "import bpy",
        "original_scene = bpy.context.scene",
        "original_objects = set(bpy.data.objects)",
        // Every view renders with Cycles' session kept, and the job turns it off again.
        "catkit_persistent = []",
        "bpy.app.handlers.render_pre.append(lambda scene, *_: catkit_persistent.append(scene.render.use_persistent_data))",
        buildBlenderJobScript({
          work,
          input: path.resolve("fixtures/lantern.glb"),
          report,
          code: `catkit_view = 'review'
${render}
assert not catkit_scene.render.use_persistent_data, "persistent render data stayed on"
if catkit_scene.cycles.device == "CPU":
    assert catkit_scene.render.threads_mode == "AUTO"
    assert catkit_scene.world.cycles.sample_map_resolution == 64
    if catkit_scene.cycles.use_denoising:
        assert catkit_scene.cycles.samples == 8
        assert catkit_scene.cycles.denoising_prefilter == "FAST"
    else:
        assert catkit_scene.cycles.samples == 16
else:
    assert catkit_scene.cycles.samples == 16`,
        }),
        "assert catkit_persistent == [True] * 5, catkit_persistent",
        "assert bpy.context.scene == original_scene",
        "assert set(bpy.data.objects) == original_objects",
      ].join("\n");
      const scriptPath = path.join(work, "inspect.py");
      fs.writeFileSync(scriptPath, script);
      const result = spawnSync(
        blender,
        ["--background", "--factory-startup", "--python-exit-code", "1", "--python", scriptPath],
        {
          env: { ...process.env, CATKIT_CPU_PREVIEW: "fast" },
          encoding: "utf8",
          timeout: 150_000,
          maxBuffer: 2 * 1024 * 1024,
        },
      );
      assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
      assert.equal((result.stdout.match(/\[CatKit preview\] renderer=/g) ?? []).length, 5);
      const image = fs.readFileSync(path.join(work, "preview.png"));
      assert.equal(image.toString("hex", 0, 8), "89504e470d0a1a0a");
      assert.equal(image.readUInt32BE(16), 1536);
      assert.equal(image.readUInt32BE(20), 1024);
      for (const view of ["perspective", "front", "side", "back", "low"]) {
        assert.equal(fs.existsSync(path.join(work, `review-${view}.png`)), false);
      }
      const geometry = JSON.parse(fs.readFileSync(report, "utf8"));
      assert.ok(geometry.triangles > 0);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  },
);

test(
  "the preview fits a cube, a pole and a flat tile to the frame",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
    timeout: 180_000,
  },
  (t) => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-framing-test-"));
    t.after(() => fs.rmSync(work, { recursive: true, force: true }));
    const inspect = fs.readFileSync(
      new URL("../scripts/blender_inspect.py", import.meta.url),
      "utf8",
    );
    const scriptPath = path.join(work, "framing.py");
    fs.writeFileSync(
      scriptPath,
      buildBlenderJobScript({
        work,
        report: path.join(work, "report.json"),
        code: `from bpy_extras.object_utils import world_to_camera_view
catkit_view = "perspective"
for size in ((1, 1, 1), (.1, .1, 4), (3, 3, .05)):
    for obj in list(catkit_scene.objects):
        bpy.data.objects.remove(obj)
    bpy.ops.mesh.primitive_cube_add(size=1, location=(5, 2, 1))
    box = bpy.context.object
    box.scale = size
${inspect.replace(/^(?=.)/gm, "    ")}
    bpy.context.view_layer.update()
    seen = [world_to_camera_view(catkit_scene, catkit_scene.camera, box.matrix_world @ Vector(corner))
            for corner in box.bound_box]
    margins = [min(point.x for point in seen), 1 - max(point.x for point in seen),
               min(point.y for point in seen), 1 - max(point.y for point in seen)]
    assert .02 < min(margins) < .07, (size, margins)
    assert min(abs(margins[0] - margins[1]), abs(margins[2] - margins[3])) < .03, (size, margins)`,
      }),
    );
    const result = spawnSync(
      blender,
      ["--background", "--factory-startup", "--python-exit-code", "1", "--python", scriptPath],
      { encoding: "utf8", timeout: 150_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  },
);

test(
  "a portrait follows the rigged head and shows a crisp colour atlas beside the three views",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
    timeout: 180_000,
  },
  (t) => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-portrait-test-"));
    t.after(() => fs.rmSync(work, { recursive: true, force: true }));
    const inspect = fs.readFileSync(
      new URL("../scripts/blender_inspect.py", import.meta.url),
      "utf8",
    );
    const scriptPath = path.join(work, "portrait.py");
    fs.writeFileSync(
      scriptPath,
      buildBlenderJobScript({
        work,
        input: path.resolve("fixtures/humanoid-adult.glb"),
        report: path.join(work, "report.json"),
        code: `catkit_view = "portrait"
# A two-colour test page makes accidental filtering visible at the boundary.
page = bpy.data.images.new("Portrait test", 2, 2)
page.pixels[:] = [1,0,0,1, 0,1,0,1] * 2
mat = bpy.data.materials.new("Test page")
mat.use_nodes = True
nodes = mat.node_tree.nodes
tex = nodes.new("ShaderNodeTexImage")
tex.image = page
mat.node_tree.links.new(tex.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
for obj in catkit_scene.objects:
    if obj.type == "MESH":
        obj.data.materials.clear()
        obj.data.materials.append(mat)
${inspect}
assert catkit_scene.camera.data.ortho_scale < 1
sheet = bpy.data.images.load(os.path.join(catkit_output_dir, "preview.png"), check_existing=False)
try:
    boundary = (128 * 1024 + 768) * 4
    values = list(sheet.pixels[boundary-4:boundary+4])
    assert [round(x, 3) for x in values] == [1,0,0,1, 0,1,0,1], (list(sheet.size),values)
finally:
    bpy.data.images.remove(sheet)`,
      }),
    );
    const result = spawnSync(
      blender,
      ["--background", "--factory-startup", "--python-exit-code", "1", "--python", scriptPath],
      { encoding: "utf8", timeout: 150_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(
      result.status,
      0,
      result.error?.message ?? result.stdout.slice(-1200) + result.stderr.slice(-1200),
    );
    const { panels, imageSize } = JSON.parse(
      fs.readFileSync(path.join(work, "contacts.json"), "utf8"),
    );
    assert.deepEqual(imageSize, { width: 1024, height: 1024 });
    assert.deepEqual(
      panels.map((p: { kind: string }) => p.kind),
      ["portrait", "portrait", "portrait", "atlas"],
    );
    const [front, left, right] = panels;
    assert.ok(front.location[2] > 1.2);
    assert.ok(left.camera[0] < front.camera[0] && right.camera[0] > front.camera[0]);
  },
);
