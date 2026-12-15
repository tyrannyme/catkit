import assert from "node:assert/strict";
import { test } from "node:test";
import { blendersFor } from "./blender-room.ts";
import { createScheduler } from "./scheduler.ts";

test("turns go round the owners, so many jobs of one don't hold up another's single one", async () => {
  const scheduler = createScheduler({ blender: 1 });
  const order: string[] = [];
  const gate = Promise.withResolvers<void>();
  const job = (owner: string, name: string) =>
    scheduler.use("blender", { owner, jobId: name }, async () => {
      order.push(name);
      await gate.promise;
    });
  const all = [job("ada", "a1"), job("ada", "a2"), job("ada", "a3"), job("bo", "b1")];
  await Promise.resolve();
  assert.equal(scheduler.ahead("a2"), 1);
  assert.equal(scheduler.ahead("b1"), 2);
  assert.equal(scheduler.ahead("a3"), 3);
  assert.equal(scheduler.ahead("a1"), null);
  // A second turn of the job that runs waits for its own first, not for another job.
  all.push(job("ada", "a1"));
  assert.equal(scheduler.ahead("a1"), null);
  gate.resolve();
  await Promise.all(all);
  assert.deepEqual(order, ["a1", "a2", "b1", "a3", "a1"]);
});

test("a job that gives up leaves the line, and one that fails frees its turn", async () => {
  const scheduler = createScheduler({ blender: 1 });
  const gate = Promise.withResolvers<void>();
  const first = scheduler.use("blender", { owner: "ada" }, async () => {
    await gate.promise;
    throw new Error("broken");
  });
  const controller = new AbortController();
  const second = scheduler.use(
    "blender",
    { owner: "ada", signal: controller.signal },
    async () => 2,
  );
  const third = scheduler.use("blender", { owner: "ada", jobId: "third" }, async () => 3);
  controller.abort(new Error("cancelled"));
  await assert.rejects(second, /cancelled/);
  assert.equal(scheduler.ahead("third"), 1);
  gate.resolve();
  await assert.rejects(first, /broken/);
  assert.equal(await third, 3);
});

test("two jobs that need the same things never wait for each other", async () => {
  const scheduler = createScheduler({ blender: 2 });
  let writing = 0;
  const write = (resources: string[]) =>
    scheduler.useAll(resources, { owner: "ada" }, async () => {
      writing += 1;
      assert.equal(writing, 1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      writing -= 1;
    });
  await Promise.all([write(["model:a", "model:b"]), write(["model:b", "model:a"])]);
});

test("an owner's place says how many are ahead, and whose turn it is", async () => {
  const scheduler = createScheduler({ blender: 1 });
  const gate = Promise.withResolvers<void>();
  const job = (owner: string, label: string, signal?: AbortSignal) =>
    scheduler.use("blender", { owner, label, signal }, () => gate.promise);
  assert.equal(scheduler.place("blender", "ada"), null);
  const leaving = new AbortController();
  const all = [job("ada", "Golem build"), job("cy", "Barrel")];
  const gone = job("bo", "Crate", leaving.signal);
  const last = job("di", "Lamp");
  await Promise.resolve();
  const label = "Golem build";
  assert.deepEqual(scheduler.place("blender", "ada"), { ahead: 0, running: true, label });
  assert.deepEqual(scheduler.place("blender", "cy"), { ahead: 1, running: false, label });
  assert.deepEqual(scheduler.place("blender", "di"), { ahead: 3, running: false, label });
  assert.equal(scheduler.place("blender", "nobody"), null);
  leaving.abort();
  await assert.rejects(gone);
  assert.equal(scheduler.place("blender", "bo"), null);
  assert.equal(scheduler.place("blender", "di")!.ahead, 2);
  gate.resolve();
  await Promise.all([...all, last]);
  assert.equal(scheduler.place("blender", "ada"), null);
});

test("a second Blender takes those already waiting, and only where there is room", async () => {
  const scheduler = createScheduler({ blender: 1 });
  const gate = Promise.withResolvers<void>();
  const started: number[] = [];
  const all = [1, 2, 3].map((job) =>
    scheduler.use("blender", { owner: "ada" }, async () => {
      started.push(job);
      await gate.promise;
    }),
  );
  await Promise.resolve();
  assert.deepEqual(started, [1]);
  scheduler.widen("blender", 2);
  await Promise.resolve();
  assert.deepEqual([started, scheduler.capacity("blender")], [[1, 2], 2]);
  gate.resolve();
  await Promise.all(all);

  const gib = 1024 ** 3;
  const desktop = { platform: "linux", memory: 15.5 * gib, threads: 8 } as const;
  assert.equal(blendersFor(desktop), 2);
  assert.equal(blendersFor({ ...desktop, graphicsMemory: 8_188 }), 2);
  assert.equal(blendersFor({ ...desktop, graphicsMemory: 6_144 }), 1);
  assert.equal(blendersFor({ ...desktop, memory: 8 * gib }), 1);
  assert.equal(blendersFor({ ...desktop, threads: 4 }), 1);
  assert.equal(blendersFor({ ...desktop, platform: "darwin", memory: 16 * gib }), 1);
});
