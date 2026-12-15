import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { encodePng } from "../agent/lib/image-limits.ts";
import type { Worker } from "../src/engine/blender-pool.ts";
import { createBlenderPool } from "../src/engine/blender-pool.ts";
import { createEngine, type EngineOptions } from "../src/engine/engine.ts";
import type { Reply } from "../src/engine/protocol.ts";

/** What CatKit asks of one Blender job, as far as the stand-in plays along. */
export interface PlannedJob {
  work: string;
  code: string;
  report: string;
  output?: string;
  source?: string;
  modules?: Record<string, string>;
}

const lantern = new URL("../fixtures/lantern.glb", import.meta.url);

/** The configuration a Blender job's script ends with. */
export function jobConfig(code: string): PlannedJob {
  const call = /run_catkit_job\(json\.loads\((.*)\)\)\s*$/s.exec(code)![1]!;
  return JSON.parse(JSON.parse(call) as string) as PlannedJob;
}

const picture = encodePng(new Uint8Array(64 * 64 * 4).fill(200), { width: 64, height: 64 });

const inspects = ({ code }: PlannedJob) => code.startsWith("catkit_view");

/** Writes the files a real job leaves: a model and its report, or a render and its checks. */
function perform(job: PlannedJob): void {
  fs.writeFileSync(
    job.report,
    JSON.stringify({
      coordinateSystem: "Blender",
      meshCount: 1,
      vertices: 8,
      triangles: 12,
      bounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] },
      objects: [],
      materials: [],
      warnings: [],
      modules: Object.keys(job.modules ?? {}),
    }),
  );
  if (job.output) fs.copyFileSync(lantern, job.output);
  if (job.source) fs.writeFileSync(job.source, "BLENDER fake source");
  fs.writeFileSync(path.join(job.work, "preview.png"), picture);
  if (!inspects(job)) return;
  const contacts = {
    coordinateOrigin: "top-left",
    imageSize: { width: 64, height: 64 },
    panels: [],
  };
  fs.writeFileSync(path.join(job.work, "contacts.json"), JSON.stringify(contacts));
  fs.writeFileSync(
    path.join(job.work, "checks.json"),
    JSON.stringify({
      objects: [{ name: "Body", triangles: 12, degenerate: 0, min: [0, 0, 0], max: [1, 1, 1] }],
      materials: ["Wood"],
      parts: 1,
      bounds: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] },
    }),
  );
}

export interface FakeBlenders {
  start(signal?: AbortSignal): Promise<Worker>;
  /** How many were ever started, and the jobs each ran, in order. */
  started: number;
  jobs: PlannedJob[];
  /** Runs before each job; a promise holds it up. */
  before?: ((job: PlannedJob) => void | Promise<void>) | undefined;
}

/**
 * Stand-ins for headless Blenders, over the same socket protocol. A job's code says how
 * it goes: `raise` fails it, `hang` never ends it, `crash` takes its Blender down.
 */
export function fakeBlenders(): FakeBlenders {
  const fake: FakeBlenders = {
    started: 0,
    jobs: [],
    async start() {
      fake.started += 1;
      const ended = Promise.withResolvers<string>();
      const sockets = new Set<net.Socket>();
      const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => undefined);
        let text = "";
        socket.on("data", (chunk) => {
          text += chunk.toString();
          let command: { type: string; params: { code?: string }; token?: string };
          try {
            command = JSON.parse(text);
          } catch {
            return;
          }
          void (async () => {
            const job = jobConfig(command.params.code!);
            fake.jobs.push(job);
            await fake.before?.(job);
            const reply = (value: object) => socket.end(JSON.stringify(value));
            // Renders and checks run CatKit's own long scripts, which hold any word.
            const says = (word: string) => !inspects(job) && job.code.includes(word);
            if (says("crash")) return stop("Segmentation fault");
            if (says("hang")) return;
            if (says("raise"))
              return reply({ status: "error", message: "NameError: name 'wood' is not defined" });
            perform(job);
            reply({ status: "success", result: { executed: true, result: "" } });
          })();
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const stop = (reason: string) => {
        if (!worker.alive) return;
        worker.alive = false;
        for (const socket of sockets) socket.destroy();
        server.close();
        ended.resolve(reason);
      };
      const worker: Worker = {
        connection: {
          host: "127.0.0.1",
          port: (server.address() as net.AddressInfo).port,
          token: "secret",
        },
        alive: true,
        ended: ended.promise,
        stop: () => stop("stopped"),
      };
      return worker;
    },
  };
  return fake;
}

/** An engine on an empty library with fake Blenders, closed when the test ends. */
export function testEngine(t: TestContext, options: Partial<EngineOptions> = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "catkit engine "));
  const library = path.join(userData, "packs-data");
  const blenders = fakeBlenders();
  const open = (more: Partial<EngineOptions> = {}) =>
    createEngine({
      library,
      userData,
      blender: (scheduler) => createBlenderPool({ scheduler, start: blenders.start }),
      ...options,
      ...more,
    });
  const engine = open();
  t.after(async () => {
    await engine.close();
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 10 });
  });
  return { engine, blenders, userData, library, open, ...callers(engine) };
}

export function callers(engine: { call: ReturnType<typeof createEngine>["call"] }) {
  const call = (name: string, input: object = {}, owner = "ada") =>
    engine.call(name, { input: { ...input }, owner, cwd: os.tmpdir() });
  return {
    call,
    /** The result's data; a failure fails the test with its message. */
    async ok(name: string, input: object = {}, owner?: string) {
      const reply = await call(name, input, owner);
      if (!reply.ok) throw new Error(`${name}: ${reply.error.code}: ${reply.error.message}`);
      if ("running" in reply) throw new Error(`${name} still runs as ${reply.running.jobId}`);
      return reply.result.data as Record<string, any>;
    },
    async fails(name: string, input: object = {}, owner?: string) {
      const reply = await call(name, input, owner);
      if (reply.ok) throw new Error(`${name} worked: ${JSON.stringify(reply)}`);
      return reply.error;
    },
    running(reply: Reply) {
      if (!reply.ok || !("running" in reply)) throw new Error(JSON.stringify(reply));
      return reply.running;
    },
  };
}
