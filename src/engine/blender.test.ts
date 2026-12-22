import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { encodePng } from "../../agent/lib/image-limits.ts";
import { getPack, packFile, setScene } from "../main/store.ts";
import { parseGlb } from "../shared/glb.ts";
import { showcasePicture } from "../shared/store-pack.ts";
import { createEngine, type EngineOptions } from "./engine.ts";

const blender = process.env.CATKIT_BLENDER || "blender";
const skip = spawnSync(blender, ["--version"]).status === 0 ? false : "Blender is not installed";

/** An engine with its own headless Blender, in a folder with spaces in its name. */
function realEngine(t: TestContext, options: Partial<EngineOptions> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit real engine "));
  const engine = createEngine({
    library: path.join(folder, "library"),
    userData: folder,
    ...options,
  });
  t.after(async () => {
    await engine.close();
    // Windows holds a process's files for a moment after it ends.
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10 });
  });
  const use = async (name: string, input: object) => {
    const call = { owner: "tester", cwd: folder };
    let reply = await engine.call(name, { ...call, input: { ...input } });
    // Without a GPU a build can take longer than a call waits.
    while ("running" in reply)
      reply = await engine.call("get_job", { ...call, input: { jobId: reply.running.jobId } });
    assert.ok(reply.ok, JSON.stringify(reply));
    assert.ok("result" in reply, JSON.stringify(reply));
    return { images: reply.result.images, data: reply.result.data as Record<string, any> };
  };
  return { folder, engine, use };
}

const script = `
import bpy
bpy.ops.mesh.primitive_cube_add(size=0.5, location=(0, 0, 0.25))
bpy.context.object.name = "Body"
`;

test(
  "a build, a failed one, a refinement and the exports, in a real Blender",
  { skip },
  async (t) => {
    const { folder, engine, use } = realEngine(t);
    const { data: pack } = await use("create_pack", { name: "Real" });
    await use("plan_models", { packId: "Real", models: [{ name: "Box", brief: "A box" }] });
    const wrong = await engine.call("blender_create_model", {
      input: {
        packId: "Real",
        modelId: "Box",
        note: "First",
        code: `${script}\nprint("seen")\n[undefined_name for _ in range(2)]`,
      },
      owner: "tester",
      cwd: folder,
    });
    assert.ok(!wrong.ok);
    // What went wrong first, with its line once and what the script printed; then the advice.
    assert.match(wrong.error.message, /^NameError: .*undefined_name/);
    assert.equal(wrong.error.message.match(/code line \d+/g)?.length, 1, wrong.error.message);
    assert.match(wrong.error.message, /seen/);
    assert.match(wrong.error.next!, /no revision was saved/);
    assert.equal(getPack(pack.packId).models[0]!.revisions.length, 0);

    const built = await use("blender_create_model", {
      packId: "Real",
      modelId: "Box",
      note: "First",
      code: script,
    });
    assert.equal(built.images?.length, 1);
    assert.equal(fs.readFileSync(built.images![0]!.path).subarray(1, 4).toString(), "PNG");

    // A picture goes where it is asked for, by its own name or into a folder, and replaces nothing.
    const look = { packId: "Real", modelId: "Box", view: "front" };
    const named = await use("blender_inspect_model", { ...look, to: "picture.png" });
    assert.equal(named.data.file, path.join(folder, "picture.png"));
    const inside = await use("blender_inspect_model", { ...look, to: "pictures" });
    assert.equal(inside.data.file, path.join(folder, "pictures", "box-front.png"));
    for (const { data } of [named, inside])
      assert.equal(fs.readFileSync(data.file).subarray(1, 4).toString(), "PNG");
    const again = await engine.call("blender_inspect_model", {
      input: { ...look, to: "picture.png" },
      owner: "tester",
      cwd: folder,
    });
    assert.equal(!again.ok && again.error.code, "conflict");

    await use("blender_refine_model", {
      packId: "Real",
      modelId: "Box",
      note: "Taller",
      edits: [{ oldText: "size=0.5", newText: "size=0.6" }],
    });
    assert.equal(getPack(pack.packId).models[0]!.revisions.length, 2);

    const out = path.join(folder, "out");
    for (const format of ["glb", "blend", "fbx"])
      await use("export_models", { packId: "Real", models: ["Box"], to: "out", format });
    const exported = parseGlb(fs.readFileSync(path.join(out, "box.glb")));
    assert.equal((exported.document as { scenes: { name: string }[] }).scenes[0]!.name, "box");
    assert.deepEqual(fs.readdirSync(out).sort(), ["box.blend", "box.fbx", "box.glb"]);
  },
);

test("a .blend imports as an editable model, its textures inside", { skip }, async (t) => {
  const { folder, use } = realEngine(t);
  // Two scenes, a texture beside the file, and a script that must not run.
  const make = `
import bpy, os
folder = ${JSON.stringify(folder)}
bpy.ops.wm.read_factory_settings(use_empty=True)
image = bpy.data.images.new("Grain", 8, 8)
image.filepath_raw = os.path.join(folder, "grain.png")
image.file_format = "PNG"
image.save()
bpy.data.images.remove(image)
image = bpy.data.images.load(os.path.join(folder, "grain.png"))
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
crate = bpy.context.object
crate.name = "Crate"
material = bpy.data.materials.new("Wood")
material.use_nodes = True
texture = material.node_tree.nodes.new("ShaderNodeTexImage")
texture.image = image
material.node_tree.links.new(texture.outputs["Color"], material.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
crate.data.materials.append(material)
other = bpy.data.scenes.new("Other")
other.collection.objects.link(bpy.data.objects.new("Elsewhere", crate.data.copy()))
text = bpy.data.texts.new("run.py")
text.use_module = True
text.write("open(" + repr(os.path.join(folder, "ran")) + ", 'w').close()")
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(folder, "crate.blend"), relative_remap=True)
`;
  const maker = path.join(folder, "make.py");
  fs.writeFileSync(maker, make);
  execFileSync(blender, ["--background", "--factory-startup", "--python", maker], {
    stdio: "ignore",
  });
  const { data: pack } = await use("create_pack", { name: "Imports" });
  const { data } = await use("import_models", { packId: "Imports", files: ["crate.blend"] });
  assert.match(JSON.stringify(data), /crate/i);
  const [model] = getPack(pack.packId).models;
  const revision = model!.revisions[0]!;
  assert.ok(revision.blendPath && fs.existsSync(packFile(pack.packId, revision.blendPath)));
  const document = parseGlb(fs.readFileSync(packFile(pack.packId, revision.path))).document as {
    images?: unknown[];
    nodes: { name: string }[];
  };
  assert.equal(document.images?.length, 1);
  assert.deepEqual(
    document.nodes.map(({ name }) => name),
    ["Crate"],
  );
  assert.ok(!fs.existsSync(path.join(folder, "ran")));
  // Its textures can be looked at by themselves, and written where asked.
  const look = await use("read_textures", { packId: "Imports", modelId: model!.id, to: "maps" });
  const [grain, ...others] = look.data.textures;
  assert.deepEqual([grain.width, grain.height, grain.uses, others], [8, 8, ["Color"], []]);
  assert.equal(path.dirname(grain.file), path.join(folder, "maps"));
  assert.equal(fs.statSync(grain.file).size, grain.fileBytes);
  assert.equal(look.images?.length, 1);
  // Its own objects are there to edit.
  await use("blender_refine_model", {
    packId: "Imports",
    modelId: model!.id,
    note: "Lower",
    code: `catkit_scene.objects["Crate"].scale.z = 0.5`,
  });
});

test("from an empty library to a release and a backup", { skip }, async (t) => {
  const drawn: string[] = [];
  let closed = 0;
  let scenes = 0;
  const { folder, engine, use } = realEngine(t, {
    renderer: {
      plain: false,
      // A release's only capture is its showcase scene, at the size of the ZIP's picture.
      playground: async ({ packId, command, ...input }) => {
        assert.deepEqual(command, { type: "capture", ...showcasePicture });
        const scene = getPack(packId).scenes.find(
          ({ id }) => "sceneId" in input && id === input.sceneId,
        )!;
        return {
          packId,
          sceneId: scene.id,
          scene,
          models: [],
          captures: [],
          camera: { position: scene.camera, target: [0, 0, 0], projection: "perspective", fov: 36 },
          objects: [],
          bounds: null,
          ...showcasePicture,
          selectedObjectId: null,
          base64: Buffer.from(
            encodePng(new Uint8Array(1920 * 1080 * 4).fill(120), showcasePicture),
          ).toString("base64"),
        };
      },
      turnaround: async (_pack, modelId) => {
        drawn.push(modelId);
        return encodePng(new Uint8Array(64 * 64 * 4).fill(120), { width: 64, height: 64 });
      },
      close: async () => void (closed += 1),
      film: async () => assert.fail("A release takes no films"),
      showcase: async (id, sceneId) => {
        scenes += 1;
        // Someone moves a model while the scene is drawn the first time.
        const scene = getPack(id).scenes.find((item) => item.id === sceneId)!;
        const [first, ...others] = scene.objects;
        if (scenes === 1)
          setScene(id, { ...scene, objects: [{ ...first!, position: [0, 0, 7] }, ...others] });
        return fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));
      },
    },
  });
  const { data: pack } = await use("create_pack", { name: "Market props" });
  const packId = pack.packId as string;
  const names = ["Crate", "Barrel"];
  await use("plan_models", {
    packId,
    models: names.map((name) => ({ name, brief: `A wooden ${name} 0.5 m wide.` })),
  });
  await use("pack_module", {
    packId,
    name: "parts",
    code: `"""A plain body."""
import bpy

def body(height):
    bpy.ops.mesh.primitive_cube_add(size=0.5, location=(0, 0, height / 2))
    made = bpy.context.object
    made.name, made.scale.z = "Body", height / 0.5
`,
  });
  const { data: many } = await use("build_models", {
    packId,
    models: names.map((name, index) => ({
      model: name,
      note: "First",
      code: `from parts import body\nbody(${0.5 + index / 4})`,
    })),
  });
  assert.equal(many.failed ?? 0, 0, JSON.stringify(many));

  const before = await use("prepare_release", { packId });
  assert.equal(before.data.ready, false);
  const { data: opened, images } = await use("review", { packId, models: names });
  assert.equal(images?.length, 3);
  await use("submit_review", {
    reviewId: opened.reviewId,
    verdicts: names.map((model) => ({ model, verdict: "ready" })),
  });
  await use("update_pack", { packId, license: "CC0-1.0" });
  await use("arrange_playground", {
    packId,
    additions: names.map((name, index) => ({ modelId: name, position: [index * 2, 0, 0] })),
  });
  const after = await use("prepare_release", { packId });
  assert.equal(after.data.ready, true, JSON.stringify(after.data.blockers));

  const { data: release } = await use("build_release", { packId, to: "out" });
  assert.equal(drawn.length, 2);
  const zip = unzipSync(fs.readFileSync(release.file));
  const inside = Object.keys(zip);
  for (const file of ["crate.glb", "crate.fbx", "crate.blend", "barrel.glb"])
    assert.ok(
      inside.some((name) => name.toLowerCase().endsWith(file)),
      `${file} in ${inside.join(", ")}`,
    );
  assert.deepEqual(release.fbx, { made: 2, reused: 0 });
  assert.equal(scenes, 2, "a scene that changed while it was drawn is drawn again");
  const scene = JSON.parse(strFromU8(zip[inside.find((name) => /^Scenes.*json$/.test(name))!]!));
  assert.deepEqual(scene.objects[0].position, [0, 0, 7]);

  const same = { packId, version: release.version, to: "again.zip", overwrite: true };
  const { data: reused } = await use("build_release", same);
  assert.deepEqual(reused.fbx, { made: 0, reused: 2 });
  assert.equal(drawn.length, 2);
  assert.deepEqual(unzipSync(fs.readFileSync(reused.file)), zip);

  const { data: forced } = await use("build_release", { ...same, rebuild: true });
  assert.deepEqual(forced.fbx, { made: 2, reused: 0 });
  assert.equal(drawn.length, 4);
  const rebuilt = unzipSync(fs.readFileSync(forced.file));
  assert.deepEqual(Object.keys(rebuilt), inside);
  // Blender writes the export date and object IDs. The manifest hashes the resulting files.
  for (const file of inside)
    if (!file.endsWith(".fbx") && file !== "manifest.json")
      assert.deepEqual(rebuilt[file], zip[file], file);

  const again = await engine.call("build_release", {
    input: { packId, to: "out", version: release.version },
    owner: "tester",
    cwd: folder,
  });
  assert.ok(!again.ok && again.error.code === "conflict");

  await use("blender_refine_model", {
    packId,
    modelId: names[0],
    note: "Wider",
    code: 'catkit_scene.objects["Body"].scale.x = 1.5',
    userPrompt: "Make it wider",
    preview: false,
  });
  const drafts = { packId, to: "out", wip: true };
  const { data: draft } = await use("build_release", { ...drafts, models: [names[0]] });
  assert.match(draft.file, /-wip-partial\.zip$/);
  assert.deepEqual([draft.models, draft.leftOut, draft.fbx], [1, 1, { made: 1, reused: 0 }]);
  const { data: rest } = await use("build_release", drafts);
  assert.deepEqual([rest.models, rest.leftOut, rest.fbx], [2, undefined, { made: 0, reused: 2 }]);
  // Neither draft is a release, so the next one compares with the one before.
  assert.deepEqual(
    getPack(packId).releaseHistory?.map(({ version }) => version),
    [release.version],
  );
  const some = await engine.call("build_release", {
    input: { packId, to: "out", version: "2.0", models: [names[0]] },
    owner: "tester",
    cwd: folder,
  });
  assert.ok(!some.ok && some.error.code === "bad_input", JSON.stringify(some));

  const { data: backup } = await use("backup_pack", { packId, to: "backup" });
  const { data: restored } = await use("restore_pack", { file: backup.file });
  assert.notEqual(restored.packId, packId);
  assert.equal(getPack(restored.packId).models.length, 2);
  await engine.close();
  assert.equal(closed, 1);
});
