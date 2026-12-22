import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { encodePng } from "../../agent/lib/image-limits.ts";
import { testEngine } from "../../tests/fake-worker.ts";
import { fbxRecord } from "../main/fbx-copies.ts";
import { addModel, addRevision, createPack, getPack, packFile, updatePack } from "../main/store.ts";
import { fbxCopyPath, fbxRecordPath } from "../shared/store-pack.ts";
import { createRenderer } from "./renderer.ts";

test("a failed or cancelled release names the preview and says why it stopped", async (t) => {
  const renderer = createRenderer();
  const { fails, ok, running, call, userData } = testEngine(t, { renderer });
  const { id: packId } = createPack("Night market");
  updatePack(packId, { license: "CC0" });
  const model = addModel(packId, "Lantern");
  const glb = fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));
  const pack = addRevision(packId, model.id, glb, "blender", "First");
  const file = packFile(packId, pack.models[0]!.revisions[0]!.path);
  const fbx = Buffer.from("FBX");
  fs.writeFileSync(fbxCopyPath(file), fbx);
  fs.writeFileSync(fbxRecordPath(file), fbxRecord(glb, fbx, "4.5.1"));
  const input = { packId, wip: true, models: [model.id], to: path.join(userData, "out.zip") };

  renderer.turnaround = async () => {
    throw new Error("The renderer didn't answer within two minutes, so it was stopped.");
  };
  const failed = await fails("build_release", input);
  assert.match(failed.message, /Preview for Lantern: .*two minutes/);

  const started = Promise.withResolvers<void>();
  renderer.turnaround = async (_pack, _model, _revision, signal) => {
    started.resolve();
    return new Promise((_, reject) =>
      signal!.addEventListener("abort", () => reject(signal!.reason)),
    );
  };
  const { jobId } = running(await call("build_release", { ...input, waitSeconds: 0 }));
  await started.promise;
  await ok("cancel_job", { jobId });
  const stopped = await fails("get_job", { jobId });
  assert.equal(stopped.code, "cancelled");
  assert.match(stopped.message, /Preview for Lantern: .*cancel_job/);
  assert.equal(fs.existsSync(input.to), false);
});

test("a release without FBX skips Blender and honours the pack setting and one-off overrides", async (t) => {
  const renderer = createRenderer();
  renderer.turnaround = async () => encodePng(new Uint8Array(16), { width: 2, height: 2 });
  const { ok, userData } = testEngine(t, { renderer });
  const { id: packId } = createPack("Market");
  const model = addModel(packId, "Critter");
  const glb = fs.readFileSync(new URL("../../fixtures/jointed-critter.glb", import.meta.url));
  const pack = addRevision(packId, model.id, glb, "blender", "First");
  const file = packFile(packId, pack.models[0]!.revisions[0]!.path);
  const input = {
    packId,
    wip: true,
    models: [model.id],
    to: path.join(userData, "out.zip"),
    overwrite: true,
  };
  await ok("update_pack", { packId, license: "CC0" });
  const omitted = await ok("build_release", { ...input, fbx: false, rebuild: true });
  assert.deepEqual(omitted.fbx, { made: 0, reused: 0, omitted: 1 });
  assert.equal(fs.existsSync(fbxCopyPath(file)), false);
  assert.equal(getPack(packId).releaseFbx, undefined);
  const zip = unzipSync(fs.readFileSync(input.to));
  assert.ok(zip["GLB/critter.glb"] && zip["Previews/critter.png"]);
  assert.ok(!Object.keys(zip).some((name) => name.startsWith("FBX/")));
  const manifest = JSON.parse(strFromU8(zip["manifest.json"]!));
  assert.equal(manifest.hasFbx, false);
  assert.doesNotMatch(JSON.stringify(manifest), /FBX\//);
  const readme = strFromU8(zip["README.txt"]!);
  assert.match(readme, /no FBX copies/);
  assert.doesNotMatch(readme.replace("no FBX copies", ""), /FBX/);

  await ok("update_pack", { packId, releaseFbx: false });
  const fbx = Buffer.from("FBX");
  fs.writeFileSync(fbxCopyPath(file), fbx);
  fs.writeFileSync(fbxRecordPath(file), fbxRecord(glb, fbx, "4.5.1"));
  assert.deepEqual((await ok("build_release", input)).fbx, omitted.fbx);
  assert.deepEqual((await ok("build_release", { ...input, fbx: true })).fbx, {
    made: 0,
    reused: 1,
  });
  assert.equal(getPack(packId).releaseFbx, false);
  assert.equal(strFromU8(unzipSync(fs.readFileSync(input.to))["FBX/critter.fbx"]!), "FBX");
});
