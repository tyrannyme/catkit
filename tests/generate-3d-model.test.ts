import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { tripoPolling } from "../agent/lib/tripo.ts";
import generate from "../agent/tools/generate_3d_model.ts";
import process3d from "../agent/tools/process_3d_model.ts";
import { paidGenerationApproval } from "../agent/lib/paid-generations.ts";
import {
  addModel,
  addReference,
  addRevision,
  createPack,
  getPack,
  readModelBytes,
  recordThreadImageCost,
  updateModel,
  updatePack,
} from "../src/main/store.ts";
import { selectedRevision } from "../src/shared/pack.ts";
import { fakeTripo, pngBase64, testKey, treeGlb } from "./fake-tripo.ts";

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

/** Runs a tool's execute, which Eve types as possibly streaming, as the promise it is here. */
const run = (tool: { execute?: (...args: never[]) => unknown }, input: unknown, ctx: unknown) =>
  Promise.resolve(tool.execute!(input as never, ctx as never)) as Promise<Record<string, any>>;

function fixture(t: TestContext) {
  const previous = { data: process.env.CATKIT_DATA_DIR, key: process.env.TRIPO_API_KEY };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-tripo-tool-"));
  process.env.CATKIT_DATA_DIR = directory;
  process.env.TRIPO_API_KEY = testKey;
  t.after(() => {
    for (const [name, value] of [
      ["CATKIT_DATA_DIR", previous.data],
      ["TRIPO_API_KEY", previous.key],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const fake = fakeTripo(t);
  const polling = { ...tripoPolling };
  Object.assign(tripoPolling, { intervalMs: 1, maxIntervalMs: 2 });
  t.after(() => Object.assign(tripoPolling, polling));
  const pack = createPack("Tripo pack");
  const reference = addReference(pack.id, "Concept front", pixel, "image/png").references[0]!;
  const side = addReference(pack.id, "Concept side", pngBase64(200, 10, 10), "image/png")
    .references[1]!;
  const ctx = { abortSignal: new AbortController().signal } as never;
  // These tests cover behaviour shared by every model version, priced at v3.1.
  const base = {
    packId: pack.id,
    userPrompt: "Make a fox",
    preview: false,
    model: "v3.1-20260211",
  };
  const posts = () =>
    fake.calls.filter(
      (call) => call.method === "POST" && /^\/(generation|models|mesh|animations)/.test(call.path),
    );
  return { fake, pack, reference, side, ctx, base, posts };
}

test("text to 3D saves a Tripo revision with provenance and cost, in a new model", async (t) => {
  const { fake, pack, ctx, base, posts } = fixture(t);
  const result = (await run(
    generate,
    {
      ...base,
      modelId: null,
      name: "Fox",
      source: "text",
      prompt: "A low-slung red fox, painterly",
      texture: true,
      textureQuality: "detailed",
      faceLimit: 30000,
    },
    ctx,
  )) as Record<string, any>;
  const model = getPack(pack.id).models.find((item) => item.name === "Fox")!;
  const revision = selectedRevision(model)!;
  assert.equal(revision.source, "tripo");
  assert.equal(result.modelId, model.id);
  assert.equal(result.revisionId, revision.id);
  assert.equal(revision.tripo!.type, "text_to_model");
  assert.equal(revision.tripo!.taskId, result.taskId);
  assert.equal(revision.tripo!.modelVersion, "v3.1-20260211");
  assert.equal(revision.tripo!.inputs.prompt, "A low-slung red fox, painterly");
  assert.deepEqual(revision.tripo!.options, { textureQuality: "detailed", faceLimit: 30000 });
  assert.equal(revision.tripo!.credits, 20);
  assert.equal(revision.tripo!.usd, 0.2);
  assert.match(revision.note, /Tripo Text to 3D · v3.1-20260211 · 20 credits/);
  assert.equal(result.credits, 20);
  assert.equal(result.costUsd, 0.2);
  assert.equal(result.creditsEstimated, false);
  assert.equal(result.exported.triangles > 0, true);
  assert.equal(
    result.previewSource,
    "tripo",
    "Tripo's own render stands in when Blender isn't asked",
  );
  assert.match(result.checks.reason ?? result.checks.errors.join(), /skipped|Not run/);
  assert.match(result.next, /starting point/);
  assert.deepEqual(
    posts().map((call) => [call.path, call.body]),
    [
      [
        "/generation/text-to-model",
        {
          prompt: "A low-slung red fox, painterly",
          model: "v3.1-20260211",
          texture_quality: "detailed",
          face_limit: 30000,
        },
      ],
    ],
  );
  // The saved GLB is the downloaded one.
  assert.equal(readModelBytes(pack.id, model.id).length, treeGlb().length);
  const output = generate.toModelOutput!(result as never) as {
    type: string;
    value: Array<{ type: string }>;
  };
  assert.deepEqual(
    output.value.map((part) => part.type),
    ["text", "file"],
  );
  void fake;
});

test("image and multiview send the pack's references as uploaded files, in Tripo's view-key form", async (t) => {
  const { reference, side, pack, ctx, base, posts, fake } = fixture(t);
  const model = addModel(pack.id, "Fox");
  const image = (await run(
    generate,
    {
      ...base,
      modelId: model.id,
      source: "image",
      referenceId: reference.id,
      model: "P2-20260801",
      alignToImage: true,
    },
    ctx,
  )) as Record<string, any>;
  assert.equal(image.credits, 30, "the fake charges 30; the estimate for P2 would be 110");
  const [imagePost] = posts();
  assert.equal(imagePost!.path, "/generation/image-to-model");
  assert.deepEqual(
    { ...(imagePost!.body as object), input: undefined },
    { input: undefined, orientation: "align_image", model: "P2-20260801", face_limit: 25_000 },
  );
  assert.match(String((imagePost!.body as { input: string }).input), /^file_/);
  assert.deepEqual(fake.calls.find((call) => call.path === "/files")!.body, { form: ["file"] });
  const mv = (await run(
    generate,
    {
      ...base,
      modelId: model.id,
      source: "multiview",
      views: [
        { view: "front", referenceId: reference.id },
        { view: "left", referenceId: side.id },
      ],
    },
    ctx,
  )) as Record<string, any>;
  const body = posts().at(-1)!.body as { inputs: Array<Record<string, string>>; model: string };
  assert.equal(body.model, "v3.1-20260211");
  assert.deepEqual(
    body.inputs.map((item) => Object.keys(item)),
    [["front"], ["left"]],
  );
  assert.ok(body.inputs.every((item) => Object.values(item)[0]!.startsWith("file_")));
  const saved = getPack(pack.id).models[0]!;
  assert.equal(saved.revisions.length, 2);
  const revision = selectedRevision(saved)!;
  assert.equal(revision.id, mv.revisionId);
  assert.deepEqual(revision.tripo!.inputs.views, { front: reference.id, left: side.id });
  assert.deepEqual(revision.referenceIds, [reference.id, side.id]);
  assert.equal(revision.parentRevisionId, undefined, "a fresh generation is not a refinement");
});

test("faceLimit defaults to the model's effective budget, within the Tripo model's range", async (t) => {
  const { pack, ctx, base, posts } = fixture(t);
  const faceLimit = async (input: Record<string, unknown>) => {
    const before = posts().length;
    const result = await run(
      generate,
      { ...base, source: "text", prompt: "A barrel", ...input },
      ctx,
    );
    return { limit: (posts()[before]!.body as { face_limit: number }).face_limit, result };
  };
  // Neither the model nor the pack sets one: the default budget, 25,000.
  const fresh = addModel(pack.id, "Barrel");
  assert.equal((await faceLimit({ modelId: fresh.id, model: "v3.1-20260211" })).limit, 25_000);
  // The pack's budget; a new model (modelId null) has none of its own yet.
  updatePack(pack.id, { triangleBudget: 16_000 });
  assert.equal(
    (await faceLimit({ modelId: null, name: "Golem", model: "v3.1-20260211" })).limit,
    16_000,
  );
  // The model's own budget beats the pack's.
  updateModel(pack.id, fresh.id, { triangleBudget: 2_600 });
  const own = await faceLimit({ modelId: fresh.id, model: "v3.1-20260211" });
  assert.equal(own.limit, 2_600);
  assert.equal(own.result.faceLimitNote, undefined);
  assert.deepEqual(
    getPack(pack.id)
      .models.find((item) => item.id === fresh.id)!
      .revisions.at(-1)!.tripo!.options,
    {
      faceLimit: 2_600,
    },
  );
  // An explicit faceLimit still wins.
  assert.equal(
    (await faceLimit({ modelId: fresh.id, model: "v3.1-20260211", faceLimit: 9_000 })).limit,
    9_000,
  );
  // Clamped to the Tripo model's range, and the result says so.
  updateModel(pack.id, fresh.id, { triangleBudget: 30_000 });
  const high = await faceLimit({ modelId: fresh.id, model: "P1-20260311" });
  assert.equal(high.limit, 20_000);
  assert.match(String(high.result.faceLimitNote), /30,000 triangles, outside P1-20260311's range/);
  updateModel(pack.id, fresh.id, { triangleBudget: 20 });
  assert.equal((await faceLimit({ modelId: fresh.id, model: "P1-20260311" })).limit, 50);
  assert.equal(
    (await faceLimit({ modelId: fresh.id, smartLowPoly: true, model: "v3.1-20260211" })).limit,
    500,
  );
});

test("bad input is refused before any paid request or upload", async (t) => {
  const { reference, pack, ctx, base, posts, fake } = fixture(t);
  const model = addModel(pack.id, "Fox");
  const bad = async (input: Record<string, unknown>, message: RegExp) => {
    await assert.rejects(
      run(generate, { ...base, modelId: model.id, ...input } as never, ctx),
      message,
    );
    assert.equal(posts().length, 0);
    assert.equal(fake.calls.filter((call) => call.path.startsWith("/files")).length, 0);
  };
  await bad({}, /Choose a source/);
  await bad({ source: "text" }, /needs a prompt/);
  await bad({ source: "image" }, /needs a referenceId/);
  await bad(
    {
      source: "multiview",
      views: [
        { view: "left", referenceId: reference.id },
        { view: "back", referenceId: reference.id },
      ],
    },
    /front view/,
  );
  await bad(
    {
      source: "multiview",
      views: [
        { view: "front", referenceId: reference.id },
        { view: "front", referenceId: reference.id },
      ],
    },
    /listed twice/,
  );
  await bad({ source: "text", prompt: "x", model: "P1-20260311", faceLimit: 60000 }, /faceLimit/);
  await bad(
    { source: "text", prompt: "x", model: "P1-20260311", detailedGeometry: true },
    /H series/,
  );
  await bad(
    { source: "text", prompt: "x", model: "v2.5-20250123", textureQuality: "extreme" },
    /v3\.0 or later/,
  );
  await bad({ source: "image", referenceId: crypto.randomUUID() }, /Reference not found/);
  await assert.rejects(
    run(
      generate,
      { ...base, modelId: crypto.randomUUID(), source: "text", prompt: "x" } as never,
      ctx,
    ),
    /Model not found/,
  );
  await assert.rejects(
    run(generate, { ...base, modelId: null, source: "text", prompt: "x" } as never, ctx),
    /Name the new model/,
  );
  assert.equal(getPack(pack.id).models.length, 1, "no model was created");
});

test("too few credits stops before the task is created", async (t) => {
  const { pack, ctx, base, posts, fake } = fixture(t);
  fake.state.balance = 10;
  await assert.rejects(
    run(
      generate,
      { ...base, modelId: null, name: "Fox", source: "text", prompt: "x" } as never,
      ctx,
    ),
    /has 10 credits but this needs about 20/,
  );
  assert.equal(posts().length, 0);
  assert.equal(getPack(pack.id).models.length, 0);
});

test("a failed task saves nothing and reports no charge", async (t) => {
  const { pack, ctx, base, fake } = fixture(t);
  fake.state.next = {
    polls: [
      { status: "running", progress: 5 },
      { status: "failed", error_message: "Model too complex" },
    ],
  };
  await assert.rejects(
    run(
      generate,
      { ...base, modelId: null, name: "Fox", source: "text", prompt: "x" } as never,
      ctx,
    ),
    /failed: Model too complex.*does not charge failed tasks/,
  );
  assert.equal(getPack(pack.id).models.length, 0);
});

test("a timeout names the task, and collecting it later saves it once without a second charge", async (t) => {
  const { pack, ctx, base, fake, posts } = fixture(t);
  const model = addModel(pack.id, "Fox");
  fake.state.next = { polls: [{ status: "running", progress: 40 }] };
  let taskId = "";
  try {
    await run(
      generate,
      { ...base, modelId: model.id, source: "text", prompt: "x", timeoutSeconds: 30 } as never,
      { abortSignal: AbortSignal.timeout(60) } as never,
    );
    assert.fail("should not finish");
  } catch (error) {
    taskId = String((error as Error).message.match(/task ([\w-]{36})/)?.[1]);
    assert.match((error as Error).message, /collectTaskId/);
  }
  assert.ok(taskId);
  assert.equal(getPack(pack.id).models[0]!.revisions.length, 0);
  // It finished while nobody was waiting.
  fake.tasks.get(taskId)!.polls = [fake.success("text_to_model", 20)];
  fake.tasks.get(taskId)!.index = 0;
  const collected = (await run(
    generate,
    { ...base, modelId: model.id, collectTaskId: taskId } as never,
    ctx,
  )) as Record<string, any>;
  assert.equal(collected.taskId, taskId);
  assert.equal(collected.credits, 20);
  assert.equal(getPack(pack.id).models[0]!.revisions.length, 1);
  const again = (await run(
    generate,
    { ...base, modelId: model.id, collectTaskId: taskId } as never,
    ctx,
  )) as Record<string, any>;
  assert.equal(again.alreadySaved, true);
  assert.equal(getPack(pack.id).models[0]!.revisions.length, 1);
  assert.equal(posts().length, 1, "only the original creation was ever posted");
});

test("a result that can't be saved is reported with its task ID and can be collected after", async (t) => {
  const { pack, ctx, base, fake } = fixture(t);
  fake.files.set("https://cdn.tripo3d.ai/out/model.glb", () => new Response("<html>oops</html>"));
  let taskId = "";
  await assert.rejects(
    run(
      generate,
      { ...base, modelId: null, name: "Fox", source: "text", prompt: "x" } as never,
      ctx,
    ),
    (error: Error) => {
      taskId = error.message.match(/task ([\w-]{36})/)![1]!;
      assert.match(error.message, /20 credits/);
      assert.match(error.message, /could not be saved/);
      assert.match(error.message, /Nothing was saved; retry with collectTaskId/);
      return true;
    },
  );
  assert.equal(getPack(pack.id).models.length, 0, "no empty model is left behind");
  // An oversized GLB from Tripo is stopped the same way.
  fake.files.set("https://cdn.tripo3d.ai/out/model.glb", () => new Response(treeGlb()));
  await run(generate, { ...base, modelId: null, name: "Fox", collectTaskId: taskId } as never, ctx);
  assert.equal(getPack(pack.id).models[0]!.revisions.length, 1);
});

test("a missing key fails with the settings hint before anything is sent", async (t) => {
  const { ctx, base, fake } = fixture(t);
  delete process.env.TRIPO_API_KEY;
  await assert.rejects(
    run(
      generate,
      { ...base, modelId: null, name: "Fox", source: "text", prompt: "x" } as never,
      ctx,
    ),
    /Settings under Connections|settings under Connections/,
  );
  assert.equal(fake.calls.length, 0);
});

test("both tools ask for paid approval and honour the pre-approval mode", () => {
  assert.equal(generate.approval, paidGenerationApproval);
  assert.equal(process3d.approval, paidGenerationApproval);
});

test("spend is recorded once per call, in credits and dollars, apart from concept images", (t) => {
  const { pack } = fixture(t);
  const thread = getPack(pack.id).threads![0]!;
  recordThreadImageCost(pack.id, thread.id, "call-1", 0.2, "model3d", 20);
  recordThreadImageCost(pack.id, thread.id, "call-1", 0.2, "model3d", 20);
  recordThreadImageCost(pack.id, thread.id, "call-2", 0.35, "model3d", 35);
  recordThreadImageCost(pack.id, thread.id, "call-3", 0.0055);
  const spend = getPack(pack.id).threads![0]!.spend!;
  assert.deepEqual(
    {
      count: spend.models3d!.count,
      usd: Math.round(spend.models3d!.usd * 100) / 100,
      credits: spend.models3d!.credits,
    },
    { count: 2, usd: 0.55, credits: 55 },
  );
  assert.equal(spend.images.count, 1);
  assert.throws(
    () => recordThreadImageCost(pack.id, thread.id, "call-4", 0.2, "model3d", -1),
    /Invalid generation cost/,
  );
  assert.throws(
    () => recordThreadImageCost(pack.id, thread.id, "call-5", Number.NaN, "model3d"),
    /Invalid generation cost/,
  );
});

test("cancelling after Tripo finished keeps the paid revision and reports its cost", async (t) => {
  const { pack, ctx, base, fake, reference } = fixture(t);
  const first = await run(
    generate,
    { ...base, modelId: null, name: "Fox", source: "image", referenceId: reference.id },
    ctx,
  );
  const cancel = new AbortController();
  fake.files.set("https://cdn.tripo3d.ai/out/model.glb", () => {
    cancel.abort();
    return new Response(treeGlb());
  });
  const result = await run(
    process3d,
    { ...base, preview: true, modelId: first.modelId, operation: "texture" } as never,
    { abortSignal: cancel.signal } as never,
  );
  assert.equal(cancel.signal.aborted, true);
  assert.equal(getPack(pack.id).models[0]!.revisions.length, 2);
  assert.equal(result.costUsd > 0, true);
  assert.equal(result.checks.status, "unavailable");
});

test("processing chains revisions: a Tripo revision reuses its task, others upload their GLB", async (t) => {
  const { pack, ctx, base, fake, reference, posts } = fixture(t);
  const first = (await run(
    generate,
    { ...base, modelId: null, name: "Fox", source: "image", referenceId: reference.id },
    ctx,
  )) as Record<string, any>;
  const textured = (await run(
    process3d,
    {
      ...base,
      modelId: first.modelId,
      operation: "texture",
      texturePrompt: "worn leather",
      textureQuality: "detailed",
    } as never,
    ctx,
  )) as Record<string, any>;
  const textureCall = posts().at(-1)!;
  assert.equal(textureCall.path, "/models/texture");
  assert.deepEqual(textureCall.body, {
    input: first.taskId,
    model: "v3.0-20250812",
    texture_quality: "detailed",
    texture_prompt: { text: "worn leather" },
  });
  const model = getPack(pack.id).models[0]!;
  assert.equal(model.revisions.length, 2);
  const revision = selectedRevision(model)!;
  assert.equal(revision.id, textured.revisionId);
  assert.equal(revision.parentRevisionId, first.revisionId);
  assert.equal(revision.tripo!.type, "texture_model");
  assert.equal(revision.tripo!.inputs.sourceTaskId, first.taskId);
  assert.equal(revision.tripo!.inputs.sourceRevisionId, first.revisionId);
  assert.equal(textured.credits, 10);

  // Re-texturing from the original image re-supplies it, as Tripo recommends.
  await run(process3d, { ...base, modelId: first.modelId, operation: "texture" } as never, ctx);
  const reuse = posts().at(-1)!.body as Record<string, any>;
  assert.equal(reuse.input, textured.taskId);
  assert.ok(typeof reuse.texture_prompt.image === "string");

  // A Blender revision has no Tripo task, so its GLB is uploaded.
  const blender = addRevision(pack.id, first.modelId, treeGlb(), "blender", "Fixed in Blender")
    .models[0]!;
  const posted = posts().length;
  await run(
    process3d,
    {
      ...base,
      modelId: first.modelId,
      operation: "convert",
      pivotToCenterBottom: true,
      faceLimit: 8000,
    } as never,
    ctx,
  );
  const convertCall = posts().at(-1)!;
  assert.equal(posts().length, posted + 1);
  assert.equal(convertCall.path, "/models/convert");
  assert.match(String((convertCall.body as any).input), /^file_/);
  assert.deepEqual(
    { ...(convertCall.body as object), input: undefined },
    { input: undefined, format: "GLTF", face_limit: 8000, pivot_to_center_bottom: true },
  );
  const uploaded = fake.calls.filter((call) => call.path === "/files").at(-1)!;
  assert.deepEqual(uploaded.body, { form: ["file"] });
  const converted = selectedRevision(getPack(pack.id).models[0]!)!;
  assert.equal(converted.parentRevisionId, blender.revisions.at(-1)!.id);
  assert.equal(converted.tripo!.credits, 5);
});

test("retopology validates its limits, and processing needs a revision", async (t) => {
  const { pack, ctx, base, posts } = fixture(t);
  const model = addModel(pack.id, "Fox");
  await assert.rejects(
    run(
      process3d,
      { ...base, modelId: model.id, operation: "retopology", faceLimit: 5000 } as never,
      ctx,
    ),
    /no revision to process/,
  );
  addRevision(pack.id, model.id, treeGlb(), "import", "Imported");
  await assert.rejects(
    run(
      process3d,
      { ...base, modelId: model.id, operation: "retopology", faceLimit: 100 } as never,
      ctx,
    ),
    /500–20,000/,
  );
  await assert.rejects(
    run(
      process3d,
      {
        ...base,
        modelId: model.id,
        operation: "retopology",
        topology: "quad",
        faceLimit: 15000,
      } as never,
      ctx,
    ),
    /500–10,000/,
  );
  assert.equal(posts().length, 0);
  const result = (await run(
    process3d,
    {
      ...base,
      modelId: model.id,
      operation: "retopology",
      faceLimit: 6000,
      smartUv: true,
    } as never,
    ctx,
  )) as Record<string, any>;
  assert.deepEqual(
    { ...(posts().at(-1)!.body as object), input: undefined },
    { input: undefined, model: "v3.0", face_limit: 6000, smart_uv: true },
  );
  assert.equal(result.credits, 35);
  assert.match(
    getPack(pack.id).models[0]!.revisions.at(-1)!.note,
    /Retopology · v3\.0 · 35 credits · retopology to 6,000/,
  );
});

test("rigging checks first, then rigs, then saves the animated clips as a second revision", async (t) => {
  const { pack, ctx, base, posts, fake } = fixture(t);
  const model = addModel(pack.id, "Knight");
  addRevision(pack.id, model.id, treeGlb(), "import", "Imported");
  const result = (await run(
    process3d,
    {
      ...base,
      modelId: model.id,
      operation: "rig",
      animations: ["preset:idle", "preset:walk"],
    } as never,
    ctx,
  )) as Record<string, any>;
  assert.deepEqual(
    posts().map((call) => call.path),
    ["/animations/rig-check", "/animations/rig", "/animations/retarget"],
  );
  const [, rig, retarget] = posts();
  assert.deepEqual(
    { ...(rig!.body as object), input: undefined },
    { input: undefined, model: "v3.0-20260909", rig_type: "biped", out_format: "glb" },
  );
  assert.deepEqual((retarget!.body as any).animations, ["preset:idle", "preset:walk"]);
  assert.equal((retarget!.body as any).out_format, "glb");
  assert.equal(
    result.credits,
    25 + 10,
    "the free check isn't counted; the fake charges 10 for the retarget",
  );
  const saved = getPack(pack.id).models[0]!;
  assert.equal(saved.revisions.length, 3);
  assert.deepEqual(
    result.revisions.map((item: any) => item.label),
    ["rigged (biped)", "idle, walk"],
  );
  assert.equal(saved.revisions[2]!.parentRevisionId, saved.revisions[1]!.id);
  assert.equal(saved.revisions[2]!.tripo!.inputs.sourceTaskId, saved.revisions[1]!.tripo!.taskId);

  // A model Tripo says can't be rigged costs nothing.
  const before = getPack(pack.id).models[0]!.revisions.length;
  fake.state.next = { polls: [fake.success("animate_prerigcheck", 0, { riggable: false })] };
  await assert.rejects(
    run(process3d, { ...base, modelId: model.id, operation: "rig" } as never, ctx),
    /can't be rigged.*No credits/,
  );
  assert.equal(getPack(pack.id).models[0]!.revisions.length, before);
});

test("if only the animations fail, the paid rig is still saved and the failure is reported", async (t) => {
  const { pack, ctx, base, fake } = fixture(t);
  const model = addModel(pack.id, "Knight");
  addRevision(pack.id, model.id, treeGlb(), "import", "Imported");
  const original = globalThis.fetch;
  let retargets = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/animations/retarget")) {
      retargets++;
      return Response.json(
        { code: 2002, message: "This task type is not supported" },
        { status: 400 },
      );
    }
    return original(input, init);
  });
  const result = (await run(
    process3d,
    { ...base, modelId: model.id, operation: "rig", animations: ["preset:walk"] } as never,
    ctx,
  )) as Record<string, any>;
  assert.equal(retargets, 1);
  assert.match(result.animationError, /rig was saved, but applying the animations failed/);
  assert.equal(getPack(pack.id).models[0]!.revisions.length, 2);
  assert.equal(result.credits, 25);
  void fake;
});
