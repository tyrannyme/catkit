import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  createTripoTask,
  downloadTripoFile,
  getTripoTask,
  parseTripoTask,
  redactKeys,
  sniffModelFormat,
  tripoBalance,
  tripoKey,
  TripoError,
  TripoTaskError,
  TripoWaitStopped,
  uploadTripoFile,
  waitForTripoTask,
} from "../agent/lib/tripo.ts";
import { fetchTripoModel } from "../agent/lib/tripo-model.ts";
import { fakeTripo, testKey, treeGlb } from "./fake-tripo.ts";

function withKey<T>(work: () => Promise<T>): Promise<T> {
  const previous = process.env.TRIPO_API_KEY;
  process.env.TRIPO_API_KEY = testKey;
  return work().finally(() => {
    if (previous === undefined) delete process.env.TRIPO_API_KEY;
    else process.env.TRIPO_API_KEY = previous;
  });
}

test("the key comes from the environment or CatKit's saved settings, and must look like a Tripo key", () => {
  const previous = { key: process.env.TRIPO_API_KEY, data: process.env.CATKIT_DATA_DIR };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-tripo-key-"));
  try {
    delete process.env.TRIPO_API_KEY;
    process.env.CATKIT_DATA_DIR = path.join(directory, "packs-data");
    assert.throws(() => tripoKey(), /Settings under Connections|settings under Connections/);
    fs.writeFileSync(
      path.join(directory, "providers.json"),
      JSON.stringify({ tripoKey: "encrypted(value)" }),
    );
    assert.throws(() => tripoKey(), /Connections/);
    fs.writeFileSync(path.join(directory, "providers.json"), JSON.stringify({ tripoKey: testKey }));
    assert.equal(tripoKey(), testKey);
    process.env.TRIPO_API_KEY = "tsk_from_the_environment_0000";
    assert.equal(tripoKey(), "tsk_from_the_environment_0000");
  } finally {
    if (previous.key === undefined) delete process.env.TRIPO_API_KEY;
    else process.env.TRIPO_API_KEY = previous.key;
    if (previous.data === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous.data;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("keys never appear in errors, even when Tripo echoes one back", async (t) => {
  await withKey(async () => {
    t.mock.method(globalThis, "fetch", async () =>
      Response.json(
        { code: 1004, message: `bad parameter, token ${testKey} was sent` },
        { status: 400 },
      ),
    );
    const logs: unknown[] = [];
    for (const method of ["log", "info", "warn", "error"] as const)
      t.mock.method(console, method, (...args: unknown[]) => void logs.push(args));
    await assert.rejects(
      createTripoTask("/generation/text-to-model", { prompt: "x" }),
      (error: Error) => {
        assert.ok(error instanceof TripoError);
        assert.ok(!error.message.includes(testKey), error.message);
        assert.ok(!error.message.includes("tsk_test"), error.message);
        return true;
      },
    );
    assert.equal(JSON.stringify(logs).includes("tsk_"), false);
  });
  assert.equal(redactKeys("a tsk_abcdefghijkl b"), "a tsk_… b");
});

test("a task runs queued, running, success, and reports the credits it was charged", async (t) => {
  const fake = fakeTripo(t);
  await withKey(async () => {
    const taskId = await createTripoTask("/generation/text-to-model", {
      prompt: "a lantern",
      model: "v3.1-20260211",
    });
    assert.equal(fake.calls.at(-1)!.method, "POST");
    assert.deepEqual(fake.calls.at(-1)!.body, { prompt: "a lantern", model: "v3.1-20260211" });
    const seen: string[] = [];
    const task = await waitForTripoTask(taskId, {
      intervalMs: 1,
      maxIntervalMs: 2,
      onProgress: (item) => seen.push(`${item.status}:${item.progress}`),
    });
    assert.deepEqual(seen, ["queued:0", "running:50", "success:100"]);
    assert.equal(task.status, "success");
    assert.equal(task.credits, 20);
    assert.equal(task.modelUrl, "https://cdn.tripo3d.ai/out/model.glb");
    assert.equal(task.renderedImageUrl, "https://cdn.tripo3d.ai/out/preview.png");
    assert.deepEqual(await tripoBalance(), { balance: 1000, frozen: 0 });
  });
});

test("a failed, banned or cancelled task stops the wait with its reason, and says nothing was charged", async (t) => {
  const fake = fakeTripo(t);
  await withKey(async () => {
    fake.state.next = {
      polls: [
        { status: "running", progress: 10 },
        { status: "failed", error_code: 2018, error_message: "The model is too complex" },
      ],
    };
    const failed = await createTripoTask("/generation/text-to-model", {
      prompt: "x",
      model: "v3.1-20260211",
    });
    await assert.rejects(waitForTripoTask(failed, { intervalMs: 1 }), (error: Error) => {
      assert.ok(error instanceof TripoTaskError);
      assert.match(error.message, /failed: The model is too complex/);
      assert.match(error.message, /does not charge failed tasks/);
      return true;
    });
    // Legacy internal states count as failures too.
    fake.state.next = { polls: [{ status: "banned" }] };
    const banned = await createTripoTask("/generation/text-to-model", {
      prompt: "x",
      model: "v3.1-20260211",
    });
    await assert.rejects(waitForTripoTask(banned, { intervalMs: 1 }), TripoTaskError);
    fake.state.next = { polls: [{ status: "cancelled" }] };
    const cancelled = await createTripoTask("/generation/text-to-model", {
      prompt: "x",
      model: "v3.1-20260211",
    });
    await assert.rejects(
      waitForTripoTask(cancelled, { intervalMs: 1 }),
      /was cancelled\. No credits were charged/,
    );
  });
  assert.equal(parseTripoTask({ status: "weird" }).status, "unknown");
});

test("waiting times out without hiding the task ID, which can still be collected", async (t) => {
  const fake = fakeTripo(t);
  await withKey(async () => {
    fake.state.next = { polls: [{ status: "running", progress: 20 }] };
    const taskId = await createTripoTask("/generation/text-to-model", {
      prompt: "x",
      model: "v3.1-20260211",
    });
    await assert.rejects(
      waitForTripoTask(taskId, { intervalMs: 5, maxIntervalMs: 5, timeoutMs: 30 }),
      (error: Error) => {
        assert.ok(error instanceof TripoWaitStopped);
        assert.equal(error.reason, "timeout");
        assert.ok(error.message.includes(taskId));
        assert.match(error.message, /may still finish and be charged/);
        assert.match(error.message, /collectTaskId/);
        return true;
      },
    );
  });
});

test("cancelling stops the wait, never replays a charge, and keeps the task ID", async (t) => {
  const fake = fakeTripo(t);
  await withKey(async () => {
    fake.state.next = { polls: [{ status: "running", progress: 20 }] };
    const taskId = await createTripoTask("/generation/text-to-model", {
      prompt: "x",
      model: "v3.1-20260211",
    });
    const controller = new AbortController();
    const waiting = waitForTripoTask(taskId, {
      signal: controller.signal,
      intervalMs: 20,
      timeoutMs: 5000,
    });
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(waiting, (error: Error) => {
      assert.ok(error instanceof TripoWaitStopped);
      assert.equal(error.reason, "cancelled");
      assert.ok(error.message.includes(taskId));
      return true;
    });
    const posts = fake.calls.filter((call) => call.method === "POST");
    assert.equal(posts.length, 1, "no cancel call or second charge");
    // Already aborted before the first poll.
    await assert.rejects(waitForTripoTask(taskId, { signal: controller.signal }), TripoWaitStopped);
  });
});

test("reads are retried on rate limits; a task creation never is", async (t) => {
  const fake = fakeTripo(t);
  await withKey(async () => {
    const taskId = await createTripoTask("/generation/text-to-model", {
      prompt: "x",
      model: "v3.1-20260211",
    });
    fake.state.rateLimitPolls = 2;
    assert.equal((await getTripoTask(taskId)).status, "queued");
    fake.state.rateLimitPolls = 5;
    await assert.rejects(getTripoTask(taskId), /rate limit/i);
    fake.state.createError = Response.json({ code: 2000, message: "limit" }, { status: 429 });
    const before = fake.calls.filter((call) => call.method === "POST").length;
    await assert.rejects(
      createTripoTask("/generation/text-to-model", { prompt: "x" }),
      /concurrency limit/,
    );
    assert.equal(
      fake.calls.filter((call) => call.method === "POST").length,
      before + 1,
      "tried once",
    );
  });
});

test("errors tell the agent what to do: bad key, no credits, content policy", async (t) => {
  await withKey(async () => {
    const answer = (status: number, code: number) =>
      t.mock.method(globalThis, "fetch", async () =>
        Response.json({ code, message: "m" }, { status }),
      );
    answer(401, 1002);
    await assert.rejects(
      getTripoTask("00000000-0000-4000-8000-000000000001"),
      /rejected the configured API key/,
    );
    answer(403, 2010);
    await assert.rejects(createTripoTask("/generation/text-to-model", {}), /enough credits/);
    answer(400, 2008);
    await assert.rejects(createTripoTask("/generation/text-to-model", {}), /content policy/);
    t.mock.method(
      globalThis,
      "fetch",
      async () => new Response("<html>bad gateway</html>", { status: 502 }),
    );
    await assert.rejects(createTripoTask("/generation/text-to-model", {}), /HTTP 502/);
    t.mock.method(globalThis, "fetch", async () => {
      throw new TypeError("fetch failed");
    });
    await assert.rejects(createTripoTask("/generation/text-to-model", {}), /Could not reach Tripo/);
  });
});

test("downloads are capped, https only, and carry no key", async (t) => {
  const fake = fakeTripo(t);
  fake.files.set("https://cdn.tripo3d.ai/big.glb", () => new Response(Buffer.alloc(2048, 1)));
  fake.files.set(
    "https://cdn.tripo3d.ai/declared.glb",
    () => new Response(Buffer.alloc(16), { headers: { "content-length": "999999999" } }),
  );
  fake.files.set("https://cdn.tripo3d.ai/empty.glb", () => new Response(new Uint8Array()));
  await withKey(async () => {
    assert.equal(
      (await downloadTripoFile("https://cdn.tripo3d.ai/out/model.glb", { maxBytes: 10_000_000 }))
        .length,
      treeGlb().length,
    );
    await assert.rejects(
      downloadTripoFile("https://cdn.tripo3d.ai/big.glb", { maxBytes: 1024 }),
      /larger than/,
    );
    await assert.rejects(
      downloadTripoFile("https://cdn.tripo3d.ai/declared.glb", { maxBytes: 1024 * 1024 }),
      /larger than/,
    );
    await assert.rejects(
      downloadTripoFile("https://cdn.tripo3d.ai/empty.glb", { maxBytes: 1024 }),
      /empty/,
    );
    await assert.rejects(
      downloadTripoFile("https://cdn.tripo3d.ai/gone.glb", { maxBytes: 1024 }),
      /HTTP 403/,
    );
    await assert.rejects(
      downloadTripoFile("http://cdn.tripo3d.ai/out/model.glb", { maxBytes: 1024 }),
      /not https/,
    );
    await assert.rejects(downloadTripoFile("not a url", { maxBytes: 1024 }), /could not read/);
  });
});

test("a malformed model download is refused before it is saved", async (t) => {
  const fake = fakeTripo(t);
  const task = {
    taskId: "00000000-0000-4000-8000-000000000009",
    type: "text_to_model",
    status: "success" as const,
    progress: 100,
    modelUrl: "https://cdn.tripo3d.ai/bad.glb",
  };
  await withKey(async () => {
    fake.files.set(
      "https://cdn.tripo3d.ai/bad.glb",
      () => new Response("<html>an error page</html>"),
    );
    await assert.rejects(fetchTripoModel(task), /can't read/);
    fake.files.set(
      "https://cdn.tripo3d.ai/bad.glb",
      () => new Response(JSON.stringify({ asset: { version: "2.0" } })),
    );
    await assert.rejects(fetchTripoModel(task), /separate files/);
    await assert.rejects(
      fetchTripoModel({ ...task, modelUrl: undefined! }),
      /without a model file/,
    );
    fake.files.set("https://cdn.tripo3d.ai/bad.glb", () => new Response(treeGlb()));
    assert.ok((await fetchTripoModel(task)).bytes.length > 100);
  });
  assert.equal(sniffModelFormat(Buffer.from("Kaydara FBX Binary  \0")), "fbx");
});

test("uploads use the plain endpoint for PNG and a presigned PUT for WebP, and refuse oversize files", async (t) => {
  const fake = fakeTripo(t);
  await withKey(async () => {
    const png = Buffer.from("89504e470d0a1a0a0000", "hex");
    assert.match(await uploadTripoFile(png, "png"), /^file_/);
    assert.ok(fake.calls.some((call) => call.path === "/files" && call.method === "POST"));
    assert.match(await uploadTripoFile(Buffer.from("RIFF0000WEBP"), "webp"), /^file_/);
    assert.ok(fake.calls.some((call) => call.path === "/files/presign"));
    const put = fake.calls.find((call) => call.path === "https://storage.example.com/put");
    assert.equal(put?.method, "PUT");
    assert.equal(put?.headers.get("authorization"), null);
    await assert.rejects(uploadTripoFile(Buffer.alloc(21 * 1024 * 1024), "png"), /up to 20 MB/);
  });
});
