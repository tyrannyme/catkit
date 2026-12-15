import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { tripoPolling } from "../../agent/lib/tripo.ts";
import { chat, studioUses } from "../../tests/chat-engine.ts";
import { fakeTripo, pngBase64, testKey } from "../../tests/fake-tripo.ts";
import { testEngine } from "../../tests/fake-worker.ts";
import { defaultImageModel } from "../shared/image-models.ts";
import { createPack } from "../main/store.ts";

// What runs without asking, and what the ledger says afterwards. Both providers are fakes.

/** Both providers, with what they were asked to make; `image` is OpenRouter's answer to a request. */
function providers(t: TestContext) {
  const keys = {
    OPENROUTER_API_KEY: "sk-or-v1-test-not-a-real-key",
    TRIPO_API_KEY: testKey,
  };
  for (const [name, value] of Object.entries(keys)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const polling = { ...tripoPolling };
  Object.assign(tripoPolling, { intervalMs: 1, maxIntervalMs: 2 });
  t.after(() => Object.assign(tripoPolling, polling));
  const tripo = fakeTripo(t);
  tripo.state.balance = 100_000;
  const toTripo = globalThis.fetch;
  const made = {
    images: 0,
    get models() {
      return tripo.calls.filter(({ path: route }) => route.startsWith("/generation/")).length;
    },
    image: async (): Promise<Response> => drawn(0.07),
    tripo,
  };
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).startsWith("https://openrouter.ai/")) return toTripo(url as never, init);
    if (String(url).endsWith("/models"))
      return Response.json({ data: [{ id: defaultImageModel, name: "Images" }] });
    made.images += 1;
    return made.image();
  });
  return made;
}

const drawn = (cost?: number) =>
  Response.json({
    data: [{ b64_json: pngBase64(10, 20, 30), media_type: "image/png" }],
    ...(cost !== undefined && { usage: { cost } }),
  });

function studio(t: TestContext) {
  const made = providers(t);
  const engine = testEngine(t);
  studioUses(({ name }, request) => engine.engine.call(name, request));
  const { ok, userData } = engine;
  const packId = createPack("Market").id;
  return {
    ...engine,
    made,
    packId,
    image: { packId, modelId: null, name: "Lantern", prompt: "A brass lantern" },
    fox: {
      packId,
      name: "Fox",
      source: "text",
      prompt: "A fox",
      userPrompt: "A fox",
      preview: false,
    },
    async allow(limit: number) {
      await ok("change_setting", { name: "paid.dailyLimitUsd", value: limit });
      await ok("change_setting", { name: "paid.mode", value: "allow" });
    },
    ledger: path.join(userData, "paid.json"),
  };
}

/** Fails every write of this file from now on, as a full disk does; returns what ends it. */
function fullDisk(t: TestContext, file: string) {
  const write = fs.writeFileSync;
  const mock = t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof write>) => {
    if (String(args[0]).startsWith(file) && !String(args[0]).includes(".lock"))
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    return write(...args);
  });
  return () => mock.mock.restore();
}

/** What a Fox costs by Tripo's price list. */
const foxUsd = 1.1;

test("under a limit of 0 nothing paid runs by itself, in a chat or a shell, but one yes still buys one", async (t) => {
  const { allow, fails, image, fox, made, ok, packId } = studio(t);
  await allow(0);
  const { use } = chat({ packId });
  for (const [tool, input] of [
    ["generate_reference_image", image],
    ["generate_3d_model", fox],
  ] as const) {
    await assert.rejects(use(tool, input), /day's limit of \$0\.00/);
    const asked = await fails(tool, input);
    assert.equal(asked.code, "needs_approval");
    assert.match(asked.message, /day's limit of \$0\.00/);
  }
  assert.deepEqual([made.images, made.models], [0, 0]);
  await use("generate_reference_image", image, { approved: true });
  const { approvalId } = (await fails("generate_reference_image", image)).details!;
  await ok("approve", { id: approvalId });
  await ok("generate_reference_image", image);
  assert.equal(made.images, 2);
  assert.equal((await ok("settings")).spentTodayUsd, 0.14);
});

test("with a limit, what has no price beforehand asks each time, however much is left", async (t) => {
  const { allow, fails, image, made, packId } = studio(t);
  await allow(50);
  const { use } = chat({ packId });
  await assert.rejects(use("generate_reference_image", image), /price isn't known/);
  assert.match((await fails("generate_reference_image", image)).message, /price isn't known/);
  assert.equal(made.images, 0);
});

test("a chat whose person set no limit draws what they allowed ahead of time", async (t) => {
  const { image, made, packId } = studio(t);
  const { use } = chat({ packId });
  await Promise.all([
    use("generate_reference_image", image),
    use("generate_reference_image", image),
  ]);
  assert.equal(made.images, 2);
});

test("work that runs counts towards the limit, so conversations can't all pass at once", async (t) => {
  const { allow, call, fails, fox, made, ok, packId } = studio(t);
  await allow(2 * foxUsd);
  const tries = await Promise.allSettled([
    ...[1, 2, 3].map((n) =>
      chat({ packId }).use("generate_3d_model", { ...fox, name: `Fox ${n}` }),
    ),
    call("generate_3d_model", { ...fox, name: "Fox 4" }, "codex").then((reply) => {
      if (!reply.ok) throw new Error(reply.error.message);
    }),
  ]);
  assert.equal(tries.filter(({ status }) => status === "fulfilled").length, 2);
  assert.equal(made.models, 2);
  // The fake charges 20 credits for each, less than the price list says.
  assert.equal((await ok("settings")).spentTodayUsd, 0.4);
  // At exactly the limit nothing more runs.
  await ok("change_setting", { name: "paid.dailyLimitUsd", value: 0.4 });
  assert.match((await fails("generate_3d_model", fox)).message, /\$0\.40 is spent/);
});

test("a running image of unknown price holds back what would run by itself", async (t) => {
  const { allow, call, fox, image, made, packId, ok } = studio(t);
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const asked = Promise.withResolvers<void>();
  made.image = async () => {
    asked.resolve();
    await held.promise;
    return drawn(0.07);
  };
  await allow(50);
  const drawing = chat({ packId }).use("generate_reference_image", image, { approved: true });
  await asked.promise;
  const reply = await call("generate_3d_model", fox);
  assert.ok(!reply.ok);
  assert.match(reply.error.message, /still runs/);
  held.resolve();
  await drawing;
  await ok("generate_3d_model", fox);
});

test("a cost that can't be saved keeps the picture, stays visible and stops what runs by itself", async (t) => {
  const { allow, fails, fox, image, made, ok, ledger, packId } = studio(t);
  let restore = () => {};
  made.image = async () => {
    restore = fullDisk(t, ledger);
    return drawn(1);
  };
  t.mock.method(console, "error", () => undefined);
  await allow(50);
  const { use } = chat({ packId });
  const picture = await use("generate_reference_image", image, { approved: true });
  assert.ok(picture.referenceId);
  restore();
  const { unsettled } = await ok("approvals");
  assert.equal(unsettled.length, 1);
  const [{ id, operation }] = unsettled;
  assert.equal(operation, "generate_reference_image");
  for (const why of [
    (await fails("generate_3d_model", fox)).message,
    await use("generate_3d_model", fox).catch(String),
  ]) {
    assert.match(why, /never recorded/);
    assert.match(why, new RegExp(`catkit approvals settle ${id} USD`));
  }
  assert.equal(made.models, 0);
  await ok("settle_payment", { id, usd: 1 });
  assert.equal((await ok("settings")).spentTodayUsd, 1);
  assert.deepEqual((await ok("approvals")).unsettled, []);
  // Once only.
  assert.equal((await fails("settle_payment", { id, usd: 1 })).code, "not_found");
  await ok("generate_3d_model", fox);
});

test("a picture without a reported cost, or cut off on its way, stays unsettled", async (t) => {
  const { image, made, ok, packId } = studio(t);
  const { use } = chat({ packId });
  made.image = async () => drawn();
  await use("generate_reference_image", image, { approved: true });
  made.image = async () => {
    throw new TypeError("terminated");
  };
  await assert.rejects(use("generate_reference_image", image, { approved: true }), /terminated/);
  assert.equal((await ok("approvals")).unsettled.length, 2);
  assert.equal((await ok("settings")).unsettledPayments, 2);
});

test("what never reached a provider, or was refused there, costs nothing", async (t) => {
  const { fox, image, made, ok, packId } = studio(t);
  const { use } = chat({ packId });
  const buys = (tool: string, input: object) => use(tool, input, { approved: true });
  made.image = async () =>
    Response.json({ error: { message: "That prompt is not allowed." } }, { status: 400 });
  await assert.rejects(buys("generate_reference_image", image), /not allowed/);
  made.tripo.state.next = { polls: [{ status: "failed", error_message: "Bad shape" }] };
  await assert.rejects(buys("generate_3d_model", fox), /does not charge failed tasks/);
  made.tripo.state.balance = 0;
  await assert.rejects(buys("generate_3d_model", fox), /0 credits/);
  delete process.env.OPENROUTER_API_KEY;
  await assert.rejects(buys("generate_reference_image", image), /Configure OpenRouter/);
  assert.equal((await ok("settings")).spentTodayUsd, 0);
  assert.deepEqual((await ok("approvals")).unsettled, []);
});

test("a picture the person draws by hand is counted once, also when it fails to say its cost", async (t) => {
  const { made, ok, packId, image } = studio(t);
  const draw = async () => {
    const request = { ...image, imageModel: defaultImageModel };
    const { id } = await ok("start_generation", { kind: "image", request });
    for (let tries = 0; tries < 500; tries += 1) {
      const jobs = (await ok("list_generations", { packId })) as { id: string; state: string }[];
      if (jobs.find((job) => job.id === id)?.state !== "running") return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("It never ended.");
  };
  await draw();
  assert.equal((await ok("settings")).spentTodayUsd, 0.07);
  made.image = async () => drawn();
  await draw();
  assert.equal((await ok("approvals")).unsettled.length, 1);
});

/** Another CatKit's engine that starts paid work and says so; it ends when it is told to. */
async function otherEngine(t: TestContext, userData: string) {
  const script = `
    import { createPaidGate } from ${JSON.stringify(new URL("./paid.ts", import.meta.url).href)};
    const gate = createPaidGate(process.argv[1]);
    gate.begin("generate_3d_model", { source: "text", prompt: "A fox" }, {
      owner: "bob", paid: { mode: "ask", dailyLimitUsd: null }, conversation: { approved: true },
    });
    console.log("started");
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, userData], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill("SIGKILL"));
  await new Promise((resolve, reject) => {
    child.stdout.once("data", resolve);
    child.once("exit", () => reject(new Error("It ended before it started anything.")));
  });
  return async () => {
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await ended;
  };
}

test("work another engine was killed over counts, and asks until the person settles it", async (t) => {
  const { allow, fails, fox, made, ok, userData } = studio(t);
  await allow(3 * foxUsd);
  const kill = await otherEngine(t, userData);
  // While it runs it only counts.
  await ok("generate_3d_model", fox);
  assert.equal(made.models, 1);
  const [spent] = [(await ok("settings")).spentTodayUsd];
  assert.equal(spent, 0.2 + foxUsd);
  await kill();
  assert.match((await fails("generate_3d_model", fox)).message, /never recorded/);
  const [{ id, usd }] = (await ok("approvals")).unsettled;
  assert.equal(usd, foxUsd);
  await ok("settle_payment", { id, usd: 0 });
  await ok("generate_3d_model", fox);
  assert.equal((await ok("settings")).spentTodayUsd, 0.4);
});
