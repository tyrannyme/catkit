import assert from "node:assert/strict";
import { test } from "node:test";
import type { GenerationJob } from "../src/shared/generation-jobs.ts";
import { clock, jobSeconds } from "../src/shared/generation-jobs.ts";
import { createGenerations } from "../src/renderer/generation-store.ts";

const running = (id: string, patch: Partial<GenerationJob> = {}): GenerationJob => ({
  id,
  kind: "model",
  packId: "pack",
  label: "Fox",
  state: "running",
  stage: "Tripo is working",
  progress: 10,
  startedAt: 1000,
  endedAt: null,
  taskId: null,
  result: null,
  error: null,
  target: { modelId: null, name: "Fox", threadId: null, estimateCredits: 20 },
  collectable: false,
  collected: false,
  spendError: null,
  ...patch,
});

/** A client whose timers run when the test says so, against a scripted agent. */
function harness(
  answer: (method: string, path: string) => GenerationJob | Error,
  listed: GenerationJob[] = [],
) {
  const timers: Array<() => void> = [];
  const calls: string[] = [];
  const generations = createGenerations({
    request: async (method, path) => {
      calls.push(`${method} ${path}`);
      const reply = answer(method, path);
      if (reply instanceof Error) throw reply;
      return { job: reply };
    },
    list: async () => ({ jobs: listed }),
    later: (run) => {
      timers.push(run);
      return () => undefined;
    },
  });
  const tick = async () => {
    timers.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { generations, calls, tick, pending: () => timers.length };
}

test("a started job is polled until it ends, and listeners hear about the end once", async () => {
  let polls = 0;
  const { generations, calls, tick } = harness((method) => {
    if (method === "POST") return running("a");
    polls++;
    return polls < 3
      ? running("a", { progress: polls * 30 })
      : running("a", { state: "done", endedAt: 5000, progress: 100 });
  });
  const ended: string[] = [];
  generations.onFinished((job) => ended.push(`${job.id}:${job.state}`));
  await generations.startModel({ packId: "pack", modelId: null, name: "Fox", source: "text" });
  assert.equal(generations.jobs()[0]!.state, "running");
  await tick();
  assert.equal(generations.jobs()[0]!.progress, 30);
  await tick();
  await tick();
  assert.equal(generations.jobs()[0]!.state, "done");
  assert.deepEqual(ended, ["a:done"]);
  assert.deepEqual(calls, ["POST /model", "GET /a", "GET /a", "GET /a"]);
});

test("cancelling asks the agent, and the job ends cancelled with its task kept", async () => {
  const { generations, tick } = harness((method, path) =>
    method === "POST" && path === "/model"
      ? running("b")
      : running("b", { state: "cancelled", endedAt: 4000, taskId: "task-1", error: "Cancelled." }),
  );
  await generations.startModel({ packId: "pack", modelId: null, name: "Fox", source: "text" });
  await generations.cancel("b");
  await tick();
  const job = generations.jobs()[0]!;
  assert.equal(job.state, "cancelled");
  assert.equal(job.taskId, "task-1");
});

test("an agent that stops answering ends the job with a plain message", async () => {
  const { generations, tick } = harness((method) =>
    method === "POST" ? running("c", { taskId: "task-9" }) : new Error("fetch failed"),
  );
  const ended: string[] = [];
  generations.onFinished((job) => ended.push(job.state));
  await generations.startModel({ packId: "pack", modelId: null, name: "Fox", source: "text" });
  for (let i = 0; i < 4; i++) await tick();
  const job = generations.jobs()[0]!;
  assert.equal(job.state, "failed");
  assert.equal(job.lost, true);
  assert.match(
    job.error ?? "",
    /lost contact with the agent.*task-9 may still finish.*Save finished task/,
  );
  assert.equal(job.collectable, true);
  assert.deepEqual(ended, ["failed"]);
});

test("a rejected request starts nothing", async () => {
  const { generations } = harness(() => new Error("Name the new model."));
  await assert.rejects(
    generations.startImage({
      packId: "pack",
      modelId: null,
      name: "x",
      prompt: "x",
      imageModel: "a/b",
      referenceIds: [],
    }),
    /Name the new model/,
  );
  assert.equal(generations.jobs().length, 0);
});

test("elapsed time reads as a clock", () => {
  assert.equal(jobSeconds({ startedAt: 1000, endedAt: 8400 }), 7);
  assert.equal(jobSeconds({ startedAt: 1000, endedAt: null }, 4000), 3);
  assert.equal(clock(7), "0:07");
  assert.equal(clock(161), "2:41");
});

test("after a reload, running jobs are followed and stopped tasks stay collectable", async () => {
  const listed = [
    running("r1"),
    running("c1", { state: "cancelled", endedAt: 3000, taskId: "task-1", collectable: true }),
    running("f1", { state: "failed", endedAt: 3000, taskId: "task-2", collectable: false }),
    running("s1", {
      state: "cancelled",
      endedAt: 3000,
      taskId: "task-3",
      collectable: true,
      collected: true,
    }),
    running("d1", { state: "done", endedAt: 3000 }),
  ];
  const { generations, tick } = harness(
    () => running("r1", { state: "done", endedAt: 9000, progress: 100 }),
    listed,
  );
  const ended: string[] = [];
  generations.onFinished((job) => ended.push(`${job.id}:${job.state}`));
  await generations.restore("pack");
  assert.deepEqual(
    generations.jobs().map((job) => job.id),
    ["r1", "c1"],
  );
  assert.deepEqual(ended, [], "restoring a stopped job is not news");
  await tick();
  assert.deepEqual(ended, ["r1:done"], "a running one is followed to its end");
  await generations.restore("pack");
  assert.equal(generations.jobs().length, 2, "a job already shown isn't added twice");
});
