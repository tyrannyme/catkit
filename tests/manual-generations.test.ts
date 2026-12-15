import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import manualGeneration from "../agent/channels/manual-generation.ts";
import {
  cancelJob,
  clearJobs,
  getJob,
  startImageJob,
  startModelJob,
} from "../agent/lib/manual-generations.ts";
import type { GenerationJob } from "../src/shared/generation-jobs.ts";
import { tripoPolling } from "../agent/lib/tripo.ts";
import {
  addModel,
  addModelReference,
  addReference,
  createPack,
  getPack,
  readModelBytes,
} from "../src/main/store.ts";
import { selectedRevision } from "../src/shared/pack.ts";
import { generateTripoModel } from "../agent/lib/tripo-generation.ts";
import { createEngine } from "../src/engine/engine.ts";
import { studioUses } from "./chat-engine.ts";
import { fakeBlender } from "./fake-blender.ts";
import { fakeTripo, pngBase64, testKey, treeGlb } from "./fake-tripo.ts";

const openRouterKey = "sk-or-v1-test-not-a-real-key";
const imageModel = "black-forest-labs/flux-3-image";

/** A port nothing listens on, so a check that isn't given a fake Blender never reaches a real one. */
function closedPort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function fixture(t: TestContext) {
  const previous = {
    blender: process.env.CATKIT_BLENDER_PORT,
    data: process.env.CATKIT_DATA_DIR,
    tripo: process.env.TRIPO_API_KEY,
    openrouter: process.env.OPENROUTER_API_KEY,
    token: process.env.CATKIT_EVE_TOKEN,
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-manual-"));
  process.env.CATKIT_DATA_DIR = directory;
  process.env.TRIPO_API_KEY = testKey;
  process.env.OPENROUTER_API_KEY = openRouterKey;
  process.env.CATKIT_EVE_TOKEN = "channel-token";
  process.env.CATKIT_BLENDER_PORT = String(await closedPort());
  t.after(() => {
    clearJobs();
    for (const [name, value] of [
      ["CATKIT_DATA_DIR", previous.data],
      ["TRIPO_API_KEY", previous.tripo],
      ["OPENROUTER_API_KEY", previous.openrouter],
      ["CATKIT_EVE_TOKEN", previous.token],
      ["CATKIT_BLENDER_PORT", previous.blender],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const polling = { ...tripoPolling };
  Object.assign(tripoPolling, { intervalMs: 1, maxIntervalMs: 2 });
  t.after(() => Object.assign(tripoPolling, polling));
  const pack = createPack("Manual pack");
  return { pack, directory };
}

/** A fake OpenRouter on top of fake Tripo's fetch: models, then one image per request. */
function fakeOpenRouter(
  t: TestContext,
  options: { maxReferences?: number; cost?: number; delayMs?: number } = {},
) {
  const requests: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url instanceof Request ? url.url : url);
    if (!href.startsWith("https://openrouter.ai/")) return original(url as never, init);
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${openRouterKey}`);
    if (href.endsWith("images/models"))
      return Response.json({
        data: [
          {
            id: imageModel,
            name: "FLUX.3",
            architecture: { input_modalities: ["text", "image"] },
            supported_parameters: {
              input_references: { type: "range", min: 0, max: options.maxReferences ?? 4 },
              aspect_ratio: { type: "enum", values: ["1:1", "16:9"] },
            },
          },
        ],
      });
    requests.push(JSON.parse(String(init?.body)));
    if (options.delayMs) {
      const signal = init?.signal;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, options.delayMs);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(signal.reason);
        });
      });
    }
    return Response.json({
      data: [{ b64_json: pngBase64(10, 20, 30), media_type: "image/png" }],
      usage: { cost: options.cost ?? 0.04 },
    });
  });
  return { requests };
}

async function finished(id: string): Promise<GenerationJob> {
  for (let attempt = 0; attempt < 500; attempt++) {
    const job = getJob(id);
    if (job && job.state !== "running") return job;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The job did not finish.");
}

test("a manual image is saved as a pack reference with provenance, and its cost goes to the open conversation", async (t) => {
  const { pack } = await fixture(t);
  const source = addReference(pack.id, "Style", pngBase64(1, 2, 3), "image/png").references[0]!;
  const { requests } = fakeOpenRouter(t);
  const job = await finished(
    startImageJob({
      packId: pack.id,
      name: "Market stall",
      prompt: "A little market stall",
      imageModel,
      referenceIds: [source.id],
      aspectRatio: "16:9",
    }).id,
  );
  assert.equal(job.state, "done", job.error ?? "");
  assert.equal(job.result?.kind, "image");
  const saved = getPack(pack.id).references.find((item) => item.name === "Market stall")!;
  assert.match(
    saved.note ?? "",
    /^Generated by hand in CatKit with black-forest-labs\/flux-3-image for \$0\.04\. Prompt: A little market stall/,
  );
  assert.match(saved.note ?? "", /Reference inputs: .*Style/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.aspect_ratio, "16:9");
  assert.equal((requests[0]!.input_references as unknown[]).length, 1);
  const thread = getPack(pack.id).threads!.find((item) => item.id === pack.activeThreadId)!;
  assert.equal(thread.spend!.images.count, 1);
  assert.equal(thread.spend!.images.usd, 0.04);
  // No image bytes and no key in what the window reads.
  const text = JSON.stringify(getJob(job.id));
  assert.equal(text.includes("b64_json") || text.includes("iVBOR"), false);
  assert.equal(text.includes(openRouterKey), false);
});

test("a manual image can go to a model's references, and the model's limits apply", async (t) => {
  const { pack } = await fixture(t);
  const model = addModel(pack.id, "Stall");
  const reference = addModelReference(pack.id, model.id, "Side", pngBase64(5), "image/png")
    .models[0]!.references[0]!;
  fakeOpenRouter(t, { maxReferences: 0 });
  const done = await finished(
    startImageJob({
      packId: pack.id,
      modelId: model.id,
      name: "Front",
      prompt: "Front view",
      imageModel,
    }).id,
  );
  assert.equal(done.state, "done", done.error ?? "");
  assert.equal(getPack(pack.id).models[0]!.references.length, 2);
  const over = await finished(
    startImageJob({
      packId: pack.id,
      name: "Too many",
      prompt: "x",
      imageModel,
      referenceIds: [reference.id],
    }).id,
  );
  assert.equal(over.state, "failed");
  assert.match(over.error ?? "", /accepts at most 0 reference images/);
  assert.equal(getPack(pack.id).references.length, 0);
  assert.throws(
    () => startImageJob({ packId: pack.id, name: "x", prompt: "x", imageModel: "not a model" }),
    /Check|invalid|Invalid/i,
  );
  assert.throws(
    () =>
      startImageJob({
        packId: pack.id,
        modelId: crypto.randomUUID(),
        name: "x",
        prompt: "x",
        imageModel,
      }),
    /Model not found/,
  );
});

test("a manual Tripo model is saved as a revision, checked in Blender's queue, and its credits are recorded", async (t) => {
  const { pack } = await fixture(t);
  const fake = fakeTripo(t);
  const commands: string[] = [];
  const blender = await fakeBlender((command) => {
    commands.push(command.type);
    return { status: "error", message: "No render in this test" };
  });
  t.after(() => blender.close());
  const stages: string[] = [];
  const started = startModelJob({
    packId: pack.id,
    modelId: null,
    name: "Fox",
    source: "text",
    model: "v3.1-20260211",
    prompt: "A red fox",
    faceLimit: 12_000,
  });
  const watcher = setInterval(() => {
    const stage = getJob(started.id)?.stage;
    if (stage && stages.at(-1) !== stage) stages.push(stage);
  }, 1);
  const job = await finished(started.id);
  clearInterval(watcher);
  assert.equal(job.state, "done", job.error ?? "");
  const model = getPack(pack.id).models.find((item) => item.name === "Fox")!;
  const revision = selectedRevision(model)!;
  assert.equal(revision.source, "tripo");
  assert.equal(revision.tripo!.options!.manual, true);
  assert.equal(revision.tripo!.options!.faceLimit, 12_000);
  assert.match(revision.note, /Tripo Text to 3D · v3.1-20260211 · 20 credits · A red fox · manual/);
  assert.equal(readModelBytes(pack.id, model.id).length, treeGlb().length);
  assert.equal(job.result?.kind === "model" && job.result.credits, 20);
  assert.equal(job.result?.kind === "model" && job.result.checks, "unavailable");
  assert.equal(job.taskId, revision.tripo!.taskId);
  assert.ok(commands.length > 0, "the inspection reached Blender");
  const thread = getPack(pack.id).threads!.find((item) => item.id === pack.activeThreadId)!;
  assert.deepEqual(
    [thread.spend!.models3d!.count, thread.spend!.models3d!.credits, thread.spend!.models3d!.usd],
    [1, 20, 0.2],
  );
  assert.ok(
    stages.includes("Tripo is working") || stages.includes("Queued at Tripo"),
    stages.join(),
  );
  // The key stays out of everything the window can read.
  assert.equal(JSON.stringify(getJob(job.id)).includes(testKey), false);
  void fake;
});

test("a short balance fails the job before anything is paid", async (t) => {
  const { pack } = await fixture(t);
  const fake = fakeTripo(t);
  fake.state.balance = 5;
  const job = await finished(
    startModelJob({
      packId: pack.id,
      modelId: null,
      name: "Fox",
      source: "text",
      model: "v3.1-20260211",
      prompt: "Fox",
    }).id,
  );
  assert.equal(job.state, "failed");
  assert.match(job.error ?? "", /5 credits but this needs about 20/);
  assert.equal(
    fake.calls.some((call) => call.method === "POST" && call.path.startsWith("/generation")),
    false,
  );
  assert.equal(getPack(pack.id).models.length, 0);
});

test("cancelling stops the wait, keeps the task, and the task can be collected later without a second charge", async (t) => {
  const { pack } = await fixture(t);
  const fake = fakeTripo(t);
  fake.state.next = { polls: [{ status: "running", progress: 10 }] };
  const started = startModelJob({
    packId: pack.id,
    modelId: null,
    name: "Fox",
    source: "text",
    model: "v3.1-20260211",
    prompt: "A fox",
  });
  for (let i = 0; i < 400 && !getJob(started.id)?.taskId; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  const taskId = getJob(started.id)!.taskId!;
  assert.ok(taskId);
  cancelJob(started.id);
  const cancelled = await finished(started.id);
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cancelled.taskId, taskId);
  assert.match(cancelled.error ?? "", /may still finish and be charged/);
  assert.equal(getPack(pack.id).models.length, 0);
  assert.equal(
    getPack(pack.id).threads!.find((item) => item.id === pack.activeThreadId)!.spend?.models3d,
    undefined,
    "nothing is recorded for a task that was not collected",
  );
  // Tripo finished it meanwhile.
  fake.tasks.get(taskId)!.polls = [fake.success("text_to_model", 20) as never];
  fake.tasks.get(taskId)!.index = 0;
  const collected = await finished(
    startModelJob({
      packId: pack.id,
      modelId: null,
      name: "Fox",
      collectTaskId: taskId,
    }).id,
  );
  assert.equal(collected.state, "done", collected.error ?? "");
  assert.equal(
    fake.calls.filter((call) => call.method === "POST" && call.path.startsWith("/generation"))
      .length,
    1,
  );
  assert.equal(getPack(pack.id).models[0]!.revisions[0]!.tripo!.taskId, taskId);
  // Collecting again changes nothing.
  const again = await finished(
    startModelJob({ packId: pack.id, modelId: null, name: "Fox", collectTaskId: taskId }).id,
  );
  assert.equal(again.result?.kind === "model" && again.result.alreadySaved, true);
  assert.equal(getPack(pack.id).models[0]!.revisions.length, 1);
});

test("the channel needs the agent's token and serves the engine's jobs as JSON", async (t) => {
  const { pack, directory } = await fixture(t);
  fakeOpenRouter(t);
  const route = (method: string, pattern: string) =>
    manualGeneration.routes.find((item) => item.method === method && item.path === pattern)!;
  const call = (
    method: string,
    pattern: string,
    init: RequestInit & { params?: Record<string, string> } = {},
  ) => {
    const { params, ...rest } = init;
    return (
      route(method, pattern) as { handler: (r: Request, a: unknown) => Promise<Response> }
    ).handler(new Request("http://localhost/x", { method, ...rest }), { params: params ?? {} });
  };
  assert.equal((await call("POST", "/catkit/v1/generations/image", { body: "{}" })).status, 401);
  assert.equal(
    (await call("GET", "/catkit/v1/generations", { headers: { authorization: "Bearer wrong" } }))
      .status,
    401,
  );
  const headers = { authorization: "Bearer channel-token" };
  // A window that only opens a pack asks this, and no engine starts for it.
  const none = await call("GET", "/catkit/v1/generations", { headers });
  assert.deepEqual(await none.json(), { jobs: [] });
  assert.equal(fs.existsSync(path.join(directory, "engine.json")), false);

  const engine = createEngine({ library: directory, userData: directory });
  t.after(() => engine.close());
  studioUses(({ name }, request) => engine.call(name, request));
  const bad = await call("POST", "/catkit/v1/generations/image", {
    headers,
    body: JSON.stringify({ packId: pack.id, name: "x" }),
  });
  assert.equal(bad.status, 400);
  const created = await call("POST", "/catkit/v1/generations/image", {
    headers,
    body: JSON.stringify({ packId: pack.id, name: "Stall", prompt: "A stall", imageModel }),
  });
  assert.equal(created.status, 200);
  const { job } = (await created.json()) as { job: GenerationJob };
  await finished(job.id);
  const read = await call("GET", "/catkit/v1/generations/:jobId", {
    headers,
    params: { jobId: job.id },
  });
  assert.equal(((await read.json()) as { job: GenerationJob }).job.state, "done");
  const listed = await call("GET", "/catkit/v1/generations", { headers });
  assert.equal(((await listed.json()) as { jobs: GenerationJob[] }).jobs.length, 1);
  assert.equal(
    (await call("GET", "/catkit/v1/generations/:jobId", { headers, params: { jobId: "nope" } }))
      .status,
    404,
  );
});

async function until(check: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 600; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

const spentOn3d = (packId: string) => {
  const pack = getPack(packId);
  return pack.threads!.find((item) => item.id === pack.activeThreadId)!.spend?.models3d;
};

test("cancelling while the checks wait for Blender keeps the paid result, records its cost and shows it", async (t) => {
  const { pack } = await fixture(t);
  fakeTripo(t);
  // Blender is busy for a while, as when a conversation's job holds the queue.
  const blender = await fakeBlender(async () => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return { status: "error", message: "late" };
  });
  t.after(() => blender.close());
  const started = startModelJob({
    packId: pack.id,
    modelId: null,
    name: "Fox",
    source: "text",
    model: "v3.1-20260211",
    prompt: "A fox",
  });
  await until(() => getJob(started.id)?.stage === "Checking and rendering", "the check to start");
  cancelJob(started.id);
  const job = await finished(started.id);
  assert.equal(job.state, "done", job.error ?? "");
  assert.equal(job.result?.kind, "model");
  assert.equal(job.result?.kind === "model" && job.result.checks, "unavailable");
  assert.match(
    job.result?.kind === "model" ? (job.result.checkReason ?? "") : "",
    /Cancelled before the checks ran/,
  );
  const model = getPack(pack.id).models.find((item) => item.name === "Fox")!;
  assert.equal(model.revisions.length, 1);
  assert.deepEqual([spentOn3d(pack.id)?.count, spentOn3d(pack.id)?.credits], [1, 20]);
  // Saving it again finds it saved, and counts nothing more.
  const again = await finished(
    startModelJob({ packId: pack.id, modelId: null, name: "Fox", collectTaskId: job.taskId! }).id,
  );
  assert.equal(again.result?.kind === "model" && again.result.alreadySaved, true);
  assert.equal(spentOn3d(pack.id)?.count, 1);
});

test("spend is recorded when Tripo is paid, even if saving the result fails, and collecting counts it once", async (t) => {
  const { pack } = await fixture(t);
  const fake = fakeTripo(t);
  fake.files.set("https://cdn.tripo3d.ai/out/model.glb", () => new Response("not a model"));
  const failed = await finished(
    startModelJob({
      packId: pack.id,
      modelId: null,
      name: "Fox",
      source: "text",
      model: "v3.1-20260211",
      prompt: "Fox",
    }).id,
  );
  assert.equal(failed.state, "failed");
  assert.equal(failed.collectable, true, "a failed save is collectable");
  assert.match(failed.error ?? "", /Save finished task/);
  assert.doesNotMatch(failed.error ?? "", /collectTaskId/);
  assert.equal(spentOn3d(pack.id)?.count, 1);
  fake.files.set("https://cdn.tripo3d.ai/out/model.glb", () => new Response(treeGlb()));
  const collected = await finished(
    startModelJob({ packId: pack.id, modelId: null, name: "Fox", collectTaskId: failed.taskId! })
      .id,
  );
  assert.equal(collected.state, "done", collected.error ?? "");
  assert.equal(spentOn3d(pack.id)?.count, 1, "the same task is not counted twice");
  assert.equal(getJob(failed.id)?.collected, true);
  const revision = selectedRevision(getPack(pack.id).models[0]!)!;
  assert.equal(revision.tripo!.options!.manual, true);
  assert.equal(revision.tripo!.options!.collected, true);
});

test("a task that failed at Tripo is not collectable", async (t) => {
  const { pack } = await fixture(t);
  const fake = fakeTripo(t);
  fake.state.next = { polls: [{ status: "failed", error_message: "Model too complex" }] };
  const job = await finished(
    startModelJob({
      packId: pack.id,
      modelId: null,
      name: "Fox",
      source: "text",
      model: "v3.1-20260211",
      prompt: "Fox",
    }).id,
  );
  assert.equal(job.state, "failed");
  assert.equal(job.collectable, false);
});

test("cancelling before the create request leaves sends nothing, and after it names the task", async (t) => {
  const { pack } = await fixture(t);
  const fake = fakeTripo(t);
  const controller = new AbortController();
  await assert.rejects(
    generateTripoModel(
      {
        packId: pack.id,
        modelId: null,
        name: "Fox",
        source: "text",
        model: "v3.1-20260211",
        prompt: "Fox",
        userPrompt: "x",
        preview: false,
      },
      {
        signal: controller.signal,
        onStage: (stage) => stage.stage === "uploading" && controller.abort(),
      },
    ),
    /abort/i,
  );
  assert.equal(
    fake.calls.some((call) => call.method === "POST" && call.path.startsWith("/generation")),
    false,
    "an aborted run never sends the paid request",
  );
  // Aborting as the request goes out: the request is not cut off, so the wait reports its task.
  const late = new AbortController();
  fake.state.next = { polls: [{ status: "running", progress: 5 }] };
  const error = await generateTripoModel(
    {
      packId: pack.id,
      modelId: null,
      name: "Fox",
      source: "text",
      model: "v3.1-20260211",
      prompt: "Fox",
      userPrompt: "x",
      preview: false,
    },
    {
      signal: late.signal,
      onStage: (stage) => {
        if (stage.stage === "waiting") late.abort();
      },
    },
  ).catch((cause: unknown) => cause);
  assert.match((error as Error).message, /task 00000000-0000-4000-8000-\d+ may still finish/);
  assert.equal(
    fake.calls.filter((call) => call.method === "POST" && call.path.startsWith("/generation"))
      .length,
    1,
  );
});

test("cancelling an image that is being drawn says OpenRouter may still bill it", async (t) => {
  const { pack } = await fixture(t);
  fakeOpenRouter(t, { delayMs: 800 });
  const started = startImageJob({ packId: pack.id, name: "Stall", prompt: "A stall", imageModel });
  await until(() => getJob(started.id)?.stage === "Drawing", "the image request");
  cancelJob(started.id);
  const job = await finished(started.id);
  assert.equal(job.state, "cancelled");
  assert.match(job.error ?? "", /OpenRouter may still bill this image; it wasn’t saved/);
  assert.doesNotMatch(job.error ?? "", /Nothing was charged/);
  assert.equal(getPack(pack.id).references.length, 0);
});

test("a task still being waited on can't be collected by a second job, and its estimate stands in for a missing cost", async (t) => {
  const { pack } = await fixture(t);
  const fake = fakeTripo(t);
  fake.state.next = { polls: [{ status: "running", progress: 10 }] };
  const first = startModelJob({
    packId: pack.id,
    modelId: null,
    name: "Fox",
    source: "text",
    model: "v3.1-20260211",
    prompt: "A fox",
  });
  await until(() => Boolean(getJob(first.id)?.taskId), "the task");
  const taskId = getJob(first.id)!.taskId!;
  assert.throws(
    () => startModelJob({ packId: pack.id, modelId: null, name: "Fox", collectTaskId: taskId }),
    /still waiting for that Tripo task/,
  );
  assert.equal(getJob(first.id)!.target?.estimateCredits, 20);
  cancelJob(first.id);
  const stopped = await finished(first.id);
  assert.equal(stopped.collectable, true);
  // Tripo finishes the task without reporting what it charged.
  const done = fake.success("text_to_model", 0) as { credits_consumed?: number };
  delete done.credits_consumed;
  fake.tasks.get(taskId)!.polls = [done as never];
  fake.tasks.get(taskId)!.index = 0;
  const collected = await finished(
    startModelJob({
      packId: pack.id,
      modelId: null,
      name: "Fox",
      collectTaskId: taskId,
      estimateCredits: stopped.target!.estimateCredits,
    }).id,
  );
  assert.equal(collected.state, "done", collected.error ?? "");
  assert.deepEqual(
    [collected.result?.kind === "model" && collected.result.credits, spentOn3d(pack.id)?.credits],
    [20, 20],
  );
});

test("a manual run's errors are worded for the person, the agent's for the agent", async (t) => {
  const { pack } = await fixture(t);
  const fake = fakeTripo(t);
  fake.state.balance = 5;
  const job = await finished(
    startModelJob({
      packId: pack.id,
      modelId: null,
      name: "Fox",
      source: "text",
      model: "v3.1-20260211",
      prompt: "Fox",
    }).id,
  );
  assert.match(job.error ?? "", /Add credits at the Tripo console/);
  assert.doesNotMatch(job.error ?? "", /Ask the user/);
  fakeOpenRouter(t);
  const image = await finished(
    startImageJob({ packId: pack.id, name: "x", prompt: "x", imageModel: "a/missing" }).id,
  );
  assert.match(image.error ?? "", /Choose another image model/);
  assert.doesNotMatch(image.error ?? "", /agent setup/);
  assert.throws(
    () =>
      startModelJob({
        packId: pack.id,
        modelId: null,
        name: "x".repeat(121),
        source: "text",
        model: "v3.1-20260211",
        prompt: "x",
      }),
    /120/,
  );
});
