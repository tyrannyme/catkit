import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { testEngine } from "../../tests/fake-worker.ts";
import { fbxRecord } from "../main/fbx-copies.ts";
import { addModel, addRevision, createPack, packFile, updatePack } from "../main/store.ts";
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
