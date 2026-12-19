import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { children, gone, noBlender as skip, shell, until } from "../../tests/shell.ts";
import type { JobRecord } from "../engine/jobs.ts";
import { connectEngine, engineByCommand } from "../engine/client.ts";
import { publishDiscovery, type Discovery } from "../engine/library.ts";
import { protocol } from "../engine/protocol.ts";
import { readDisposable } from "../main/json-file.ts";
import { rememberApp } from "../main/installed-app.ts";
import { startPlaygroundAgent } from "../main/playground-agent.ts";
import { savePort } from "../main/ports.ts";
import { CatkitError } from "../shared/errors.ts";

// Real processes: the command, the engine it starts and its Blender.
const box = "import bpy; bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))";
const slow = "import time; time.sleep(90)";

test("ten relays starting at once share one engine", async (t) => {
  const { library, run, relay, engine } = shell(t);
  const relays = await Promise.all(Array.from({ length: 10 }, () => relay()));
  assert.equal(engine(), undefined);
  await Promise.all(relays.map(({ use }, index) => use("create_pack", { name: `Pack ${index}` })));
  // Each engine that starts says so; one that found the library taken says nothing.
  const log = fs.readFileSync(path.join(library, "engine.log"), "utf8");
  assert.equal(log.match(/runs as process/g)?.length, 1, log);
  const status = (await run("status")).json();
  assert.equal(status.pid, engine().pid);
  assert.equal((await run("pack", "list")).json().packs.length, 10);
  if (process.platform !== "win32")
    assert.equal(fs.statSync(path.join(library, "engine.json")).mode & 0o777, 0o600);
  assert.equal((await run("stop")).code, 0);
  await gone(status.pid);
});

test("an engine killed in the middle of a build costs that build only", { skip }, async (t) => {
  const { folder, library, run, start, engine } = shell(t);
  await run("pack", "create", "Market");
  await run(
    "model",
    "plan",
    "--models",
    '[{"name":"Crate","brief":""},{"name":"Barrel","brief":""}]',
  );
  fs.writeFileSync(path.join(folder, "slow.py"), slow);
  fs.writeFileSync(path.join(folder, "good one.py"), box);
  const build = start(["model", "build", "Crate", "--code", "@slow.py", "--note", "First"]);
  const first = engine();
  const jobs = path.join(library, "jobs");
  await until(
    () =>
      children(first.pid).length &&
      fs
        .readdirSync(jobs)
        .filter((name) => name.endsWith(".json"))
        .some((name) => readDisposable<JobRecord>(path.join(jobs, name))?.state === "running"),
    "the build runs",
  );
  const [blender] = children(first.pid);
  process.kill(first.pid, "SIGKILL");
  // Blender ends with its engine, however that ended.
  await gone(blender!);
  // The waiting command finds the next engine, which knows what became of the job.
  const { code, json } = await build.ended;
  assert.equal(code, 1);
  assert.equal(json().error.code, "interrupted");
  assert.notEqual(engine().pid, first.pid);
  const again = await run("model", "build", "Barrel", "--code", "@good one.py", "--note", "First");
  assert.equal(again.code, 0, again.out);
  assert.ok(fs.existsSync(again.json().images[0]));
});

test("a newer CatKit replaces an idle engine and leaves a busy one alone", { skip }, async (t) => {
  const { run, start, engine } = shell(t);
  await run("pack", "create", "Market");
  await run("model", "plan", "--models", '[{"name":"Crate","brief":""}]');
  const old = engine();
  const build = start(["model", "build", "Crate", "--code", slow, "--note", "First"]);
  await until(() => children(old.pid).length, "Blender started");
  const newer = { CATKIT_VERSION: "99.0.0" };
  assert.equal((await start(["pack", "list"], newer).ended).code, 0);
  assert.equal(engine().pid, old.pid);
  const [job] = (await run("job", "list")).json().jobs;
  assert.equal((await run("job", "cancel", job.jobId)).code, 0);
  assert.equal((await build.ended).json().error.code, "cancelled");
  assert.equal((await start(["pack", "list"], newer).ended).code, 0);
  assert.equal(engine().version, "99.0.0");
  await gone(old.pid);
  // The older command uses the newer engine rather than fighting over it.
  assert.equal((await run("pack", "list")).code, 0);
  assert.equal(engine().version, "99.0.0");
});

/** Another version's engine, as far as callers see before they know its version. */
async function otherEngine(
  t: TestContext,
  library: string,
  { protocol, stopping }: { protocol: number; stopping: boolean },
) {
  const asked: string[] = [];
  const server = http.createServer((request, response) => {
    asked.push(request.url!);
    request.resume();
    response.setHeader("content-type", "application/json");
    const health = { protocol, version: "0.0.0", built: 0, pid: process.pid, library, jobs: 1 };
    response.end(
      JSON.stringify(
        request.url === "/health"
          ? { ...health, blender: { state: "idle", workers: 1 } }
          : { stopping },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  // Not this process's ID, which the test would end as if it were an engine's.
  publishDiscovery(library, {
    port,
    pid: 0,
    token: "other",
    protocol,
    version: "0.0.0",
    built: 0,
    startedAt: new Date().toISOString(),
  });
  return asked;
}

test("a command and an MCP client leave an engine alone that speaks another protocol", async (t) => {
  for (const { speaks, code, says } of [
    { speaks: protocol + 1, code: 5, says: /newer CatKit/ },
    { speaks: protocol - 1, code: 6, says: /older CatKit .* is busy/ },
  ]) {
    const { library, run, relay } = shell(t);
    fs.mkdirSync(library, { recursive: true });
    const asked = await otherEngine(t, library, { protocol: speaks, stopping: false });
    const refused = await run("pack", "create", "Market");
    assert.equal(refused.code, code, refused.out);
    assert.match(refused.json().error.message, says);
    const { client } = await relay();
    const result = await client.callTool({ name: "create_pack", arguments: { name: "Market" } });
    assert.ok(result.isError);
    assert.match(JSON.stringify(result.content), says);
    assert.deepEqual(
      asked.filter((url) => url.startsWith("/api/")),
      [],
    );
  }
});

test("a field that only another version has is refused, and the versions are named", async (t) => {
  const { run, start } = shell(t);
  const newer = (...args: string[]) => start(args, { CATKIT_VERSION: "99.0.0" }).ended;
  await newer("pack", "create", "Market");
  const edit = ["pack", "edit", "--input", '{"packId":"Market","mood":"Rainy"}'];
  const older = await run(...edit);
  assert.equal(older.code, 2);
  const { message, next } = older.json().error;
  assert.match(message, /has no mood/);
  assert.match(next, /This is CatKit 0\.0\.0 and the library's engine is 99\.0\.0/);
  // One version's own mistakes are about the command.
  assert.match((await newer(...edit)).json().error.next, /pack edit --help/);
});

test("help is only help, wherever it is asked for", async (t) => {
  const { run, engine, folder, library } = shell(t);
  for (const command of [
    ["start"],
    ["stop"],
    ["status"],
    ["daemon"],
    ["blender", "serve"],
    ["mcp"],
    ["setup", "claude", "--write"],
    ["tools"],
    ["tool"],
    ["doctor"],
    ["pack", "create", "Market"],
  ]) {
    const path = command.filter((word) => !/^([A-Z-]|claude)/.test(word)).join(" ");
    const asked = await Promise.all([run(...command, "--help"), run(...command, "-h")]);
    for (const { code, out, err } of asked) {
      assert.equal(code, 0, err);
      assert.ok(out.startsWith(`catkit ${path}`), out);
    }
  }
  assert.equal((await run("help", "pack", "create")).out, (await run("pack", "create", "-h")).out);
  assert.match((await run("help", "pack")).out, /^ *pack list/m);
  // Nothing started, and nothing was written.
  assert.equal(engine(), undefined);
  assert.equal(fs.existsSync(library), false);
  assert.deepEqual(fs.readdirSync(folder), []);
  // Not even where a value is missing before it.
  const missing = await run("pack", "create", "--name", "--help");
  assert.equal(missing.code, 2);
  assert.match(missing.json().error.message, /^--name needs a value, and --help is a flag/);
  assert.equal(engine(), undefined);
  // Attached to its flag, it is a value.
  const named = await run("pack", "create", "--name=--help");
  assert.equal(named.json().name, "--help", named.out);
});

test("a noun alone or with --help lists its commands, and with anything else is an error", async (t) => {
  const { run } = shell(t);
  for (const command of [["pack"], ["pack", "--help"], ["pack", "-h"], ["blender"]]) {
    const { code, out } = await run(...command);
    assert.equal(code, 0, out);
    assert.match(out, /^ *(pack list|blender serve) /);
  }
  for (const command of [
    ["pack", "--bad"],
    ["pack", "--pack", "Market"],
    ["blender", "--port", "9877"],
  ]) {
    const { code, json } = await run(...command);
    assert.equal(code, 2);
    assert.match(json().error.message, /needs a command before its flags/);
  }
});

test("an explicit --pack says which pack a saved input changes", async (t) => {
  const { run, folder } = shell(t);
  await run("pack", "create", "Market");
  await run("pack", "create", "Harbour");
  const models = [{ name: "Crate", brief: "" }];
  fs.writeFileSync(path.join(folder, "plan.json"), JSON.stringify({ pack: "Market", models }));
  const planned = await run("model", "plan", "--input", "plan.json", "--pack", "Harbour");
  assert.equal(planned.code, 0, planned.out);
  const { packs } = (await run("pack", "list")).json() as {
    packs: { name: string; models: number }[];
  };
  assert.deepEqual(Object.fromEntries(packs.map((pack) => [pack.name, pack.models])), {
    Market: 0,
    Harbour: 1,
  });
});

test("what can't be run is an error, not the general help or a lost answer", async (t) => {
  const { run, folder } = shell(t);
  const early = await run("--json", "status");
  assert.equal(early.code, 2);
  assert.match(early.json().error.message, /^Flags go after the command/);
  for (const port of ["abc", "0", "70000", "80.5"]) {
    const refused = await run("blender", "serve", "--port", port);
    assert.equal(refused.code, 2);
    assert.match(refused.json().error.message, /^--port takes a/);
  }
  const { version, root } = (await run("version", "--json")).json();
  assert.equal((await run("-v")).out, `${version}\n`);
  assert.ok(fs.existsSync(path.join(root, "bin", "catkit.mjs")));
  if (process.platform !== "linux") return;
  const program = path.join(import.meta.dirname, "main.ts");
  const full = spawnSync("sh", ["-c", `"$0" "$1" tools > /dev/full`, process.execPath, program], {
    cwd: folder,
    encoding: "utf8",
  });
  assert.equal(full.status, 1);
  assert.match(full.stderr, /couldn't be written: .*ENOSPC/);
  // A reader that has enough is no failure.
  const cut = `set -o pipefail; "$0" "$1" tools | head -c 1`;
  assert.equal(spawnSync("bash", ["-c", cut, process.execPath, program]).status, 0);
});

const request = ({ port }: Discovery, headers: http.OutgoingHttpHeaders) =>
  new Promise<number>((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path: "/health", headers }, (response) => {
        response.resume();
        resolve(response.statusCode!);
      })
      .once("error", reject);
  });

test("only someone who can read the library reaches its engine", async (t) => {
  const { run, engine } = shell(t);
  await run("pack", "list");
  const found = engine();
  const authorization = `Bearer ${found.token}`;
  assert.equal(await request(found, { authorization }), 200);
  assert.equal(await request(found, {}), 403);
  assert.equal(await request(found, { authorization: "Bearer guess" }), 403);
  // A web page that learned the token, or one whose domain points here.
  assert.equal(await request(found, { authorization, origin: "http://localhost:5173" }), 403);
  assert.equal(await request(found, { authorization, host: `evil.example:${found.port}` }), 403);
});

test("model refine names the required note in help and when it is missing", async (t) => {
  const { run } = shell(t);
  const help = await run("model", "refine", "--help");
  assert.match(help.out, /--note STRING.*\(required\)/);
  const missing = await run("model", "refine", "Crate", "--code", box);
  assert.equal(missing.code, 2);
  assert.match(missing.json().error.message, /catkit model refine needs --note/);
});

test("unknown commands suggest the tool's command or the nearest spelling", async (t) => {
  const { run } = shell(t);
  const claim = await run("model", "claim", "Crate");
  assert.equal(claim.code, 2);
  assert.match(claim.json().error.message, /catkit claim take/);
  assert.match(claim.json().error.next, /catkit claim take --help/);
  const typo = await run("doctro", "--text");
  assert.equal(typo.code, 2);
  assert.match(typo.err, /Nearest: doctor/);
});

test("a command's answer, errors and exit codes are for programs", { skip }, async (t) => {
  const { run } = shell(t);
  await run("pack", "create", "Market");
  const missing = await run("model", "build", "Crat", "--code", box, "--note", "x");
  assert.equal(missing.code, 3);
  assert.equal(missing.json().error.code, "not_found");
  const typo = await run("pack", "creat", "x");
  assert.equal(typo.code, 2);
  assert.match(typo.json().error.message, /creat/);
  await run("model", "plan", "--models", '[{"name":"Crate","brief":""}]');
  const started = await run("model", "build", "Crate", "--code", box, "--note", "x", "--no-wait");
  assert.equal(started.code, 0);
  const done = await run("job", "show", started.json().jobId, "--wait", "20");
  assert.equal(done.code, 0, done.out);
  assert.equal((await run("job", "wait", started.json().jobId)).code, 0);
  assert.equal((await run("job", "show", started.json().jobId)).code, 0);
  const failed = await run("model", "refine", "Crate", "--code", "oops", "--note", "x");
  assert.equal(failed.code, 1);
  assert.match(failed.json().error.message, /NameError/);
  const text = await run("pack", "list", "--text");
  assert.match(text.out, /Market/);
  assert.throws(() => JSON.parse(text.out));
});

test(
  "a command cut off has said which job to wait for, and its pictures can be kept",
  {
    skip,
  },
  async (t) => {
    const { run, start, folder } = shell(t);
    await run("pack", "create", "Market");
    const needs = await run("model", "build", "Crate", "--code", box);
    assert.equal(needs.code, 2);
    assert.match(needs.json().error.message, /catkit model build needs --note/);
    await run("model", "plan", "--models", '[{"name":"Crate","brief":""}]');
    const pause = `import time; time.sleep(1.5)\n${box}`;
    const cut = start(["model", "build", "Crate", "--code", pause, "--note", "First"]);
    let said = "";
    cut.child.stderr.on("data", (chunk) => (said += chunk));
    const [, job] = await until(() => /catkit job wait (job-\w+)/.exec(said), "the job was named");
    cut.child.kill("SIGKILL");
    // Asking how it stands answers at once; waiting gives what the build would have.
    const state = await run("job", "show", job!);
    assert.equal(state.code, 0);
    assert.match(state.json().state, /queued|running/);
    const waited = await run("job", "wait", job!, "--images", "kept pictures");
    assert.equal(waited.code, 0, waited.out);
    const [image] = waited.json().images;
    assert.equal(path.dirname(image), path.join(fs.realpathSync(folder), "kept pictures"));
    assert.ok(fs.existsSync(image));

    // Saved, but not what was asked for.
    await run(
      "model",
      "edit",
      "Crate",
      "--acceptance",
      '{"size":{"width":4,"depth":4,"height":4}}',
    );
    const wrong = await run("model", "refine", "Crate", "--code", box, "--note", "Same");
    assert.equal(wrong.code, 8, wrong.out);
    assert.equal(wrong.json().checks.status, "fail");
    await run(
      "model",
      "plan",
      "--models",
      '[{"name":"Barrel","brief":""},{"name":"Shelf","brief":""}]',
    );
    const models = JSON.stringify([
      { model: "Crate", code: box },
      { model: "Barrel", code: pause },
      { model: "Shelf", code: pause.replace("1.5", "3") },
    ]);
    const many = await run("model", "build-many", "--models", models);
    assert.equal(many.code, 8, many.out);
    assert.match(many.err, /[12] of 3: \w+/);
    // Its own builds wait for each other, not for anyone else.
    assert.doesNotMatch(many.err, /ahead in line/);
  },
);

test("--standalone works without an engine, and not beside one", async (t) => {
  const { run, engine, library } = shell(t);
  const created = await run("pack", "create", "Market", "--standalone");
  assert.equal(created.code, 0, created.out);
  assert.equal(engine(), undefined);
  assert.equal((await run("pack", "list")).json().packs.length, 1);
  assert.equal((await run("pack", "list", "--standalone")).code, 6);
  assert.ok(fs.existsSync(path.join(library, "library.json")));
});

test("--standalone refuses to leave a job behind, before anything starts", async (t) => {
  const { run, library, folder } = shell(t);
  fs.writeFileSync(path.join(folder, "build.json"), '{"note":"First","waitSeconds":1}');
  const build = ["model", "build", "Crate", "--code", box, "--input", "build.json", "--standalone"];
  for (const flags of [["--no-wait"], ["--wait", "5"], ["--wait=0"]]) {
    const { code, json } = await run(...build, ...flags);
    assert.equal(code, 2);
    const { message, next } = json().error;
    assert.match(message, /^--standalone runs the engine inside this command/);
    assert.match(next, /Leave that flag out.*Without --standalone/);
  }
  assert.equal(fs.existsSync(library), false);
  // What has nothing to leave behind takes them, and a write waits for its end.
  assert.equal((await run("pack", "create", "Market", "--standalone")).code, 0);
  assert.equal((await run("pack", "list", "--standalone", "--wait", "5")).code, 0);
  assert.equal((await run("job", "list", "--standalone")).json().total, 0);
});

test("--wait and --no-wait win over a saved input's waitSeconds", { skip }, async (t) => {
  const { run } = shell(t);
  await run("pack", "create", "Market");
  await run("model", "plan", "--models", '[{"name":"Crate","brief":""}]');
  const input = JSON.stringify({ note: "First", code: slow, waitSeconds: 30 });
  const started = Date.now();
  const job = await run("model", "build", "Crate", "--input", input, "--no-wait");
  assert.equal(job.code, 0, job.out);
  const { jobId } = job.json();
  const saved = JSON.stringify({ jobId, waitSeconds: 30 });
  assert.equal((await run("job", "wait", "--input", saved, "--wait", "1")).code, 7);
  assert.ok(Date.now() - started < 25_000);
  await run("job", "cancel", jobId);
});

test("without Blender, all but building works, and the error says what to do", async (t) => {
  const { start, folder } = shell(t);
  const none = {
    CATKIT_BLENDER: path.join(folder, "nowhere", "blender"),
    CATKIT_GODOT: path.join(folder, "nowhere", "godot"),
  };
  const run = (...args: string[]) => start(args, none).ended;
  assert.equal((await run("pack", "create", "Market")).code, 0);
  await run("model", "plan", "--models", '[{"name":"Crate","brief":""}]');
  const build = await run("model", "build", "Crate", "--code", box, "--note", "x");
  assert.equal(build.code, 5);
  assert.equal(build.json().error.code, "blender_missing");
  assert.match(build.json().error.next, /blender\.org/);
  const doctor = await run("doctor");
  assert.equal(doctor.code, 5);
  // Only Godot's own check needs Godot, so its line names that and is no fault.
  const godot = doctor.json().checks.find(({ name }: { name: string }) => name === "Godot");
  assert.equal(godot.ok, true);
  assert.match(godot.detail, /Optional: `catkit pack check --godot`/);
});

test("an MCP client over stdio builds a model and outlives its engine", { skip }, async (t) => {
  const { relay, engine } = shell(t);
  const { client, use } = await relay();
  // Listing tools needs no engine.
  assert.ok((await client.listTools()).tools.length > 10);
  assert.equal(engine(), undefined);
  await use("create_pack", { name: "Market" });
  await use("plan_models", { packId: "Market", models: [{ name: "Crate", brief: "" }] });
  const build = { packId: "Market", modelId: "Crate", note: "First", code: box };
  const built = await use("blender_create_model", build);
  assert.ok(built.some(({ type }) => type === "image"));
  const { pid } = engine();
  process.kill(pid, "SIGKILL");
  await gone(pid);
  assert.match(JSON.stringify(await use("pack_context", { packId: "Market" })), /Crate/);
  assert.notEqual(engine().pid, pid);
});

test("an MCP client started again, also beside a new engine, does nothing twice", async (t) => {
  const { relay, run, engine } = shell(t);
  for (const [name, CATKIT_AGENT] of [
    ["Market", "tester"],
    ["Harbour", ""],
  ] as const) {
    const made = { name, requestId: `make-${name}` };
    const [first] = await (await relay({ CATKIT_AGENT })).use("create_pack", made);
    assert.ok(first?.type === "text");
    const again = async () => {
      const [second] = await (await relay({ CATKIT_AGENT })).use("create_pack", made);
      assert.ok(second?.type === "text");
      assert.deepEqual(JSON.parse(second.text), { ...JSON.parse(first.text), repeat: true });
    };
    await again();
    const { pid } = engine();
    process.kill(pid, "SIGKILL");
    await gone(pid);
    await again();
  }
  // A shell's saved input may name its request too.
  const input = JSON.stringify({ name: "Market", requestId: "make-Market" });
  assert.equal((await run("pack", "create", "--input", input)).json().repeat, true);
  assert.equal((await run("pack", "list")).json().packs.length, 2);
});

test("the studio finds its engine through its own command, and again after it died", async (t) => {
  const { library, engine } = shell(t);
  const place = { library, userData: path.dirname(library) };
  const studio = connectEngine(engineByCommand(place, path.join(import.meta.dirname, "../..")));
  const packs = (requestId: string) =>
    studio.call(
      { name: "create_pack", kind: "read" },
      { owner: "chat", cwd: library, input: { name: "Market", requestId } },
    );
  const first = await packs("step_1");
  const { pid } = engine();
  process.kill(pid, "SIGKILL");
  await gone(pid);
  // The step Eve was in the middle of is asked again, and done once.
  assert.deepEqual(await packs("step_1"), first);
  assert.notEqual(engine().pid, pid);
  const list = { owner: "chat", cwd: library, input: {} };
  const reply = await studio.call({ name: "list_packs", kind: "read" }, list);
  assert.ok(reply.ok && "result" in reply);
  assert.equal((reply.result.data as { packs: unknown[] }).packs.length, 1);
});

test("`open` asks the app that is open, and says how to get one when there is none", async (t) => {
  const { library, run } = shell(t);
  const userData = path.dirname(library);
  const missing = await run("open", "Market");
  assert.equal(missing.code, 5);
  assert.match(missing.json().error.next, /https:\/\/catkit\.tyranny\.me/);
  const asked: object[] = [];
  const window = await startPlaygroundAgent({
    port: 0,
    token: "window-token",
    target: () => undefined,
    onOpen(request) {
      asked.push(request);
      if (request.pack === "Markt") throw new CatkitError("not_found", "No pack “Markt”.", "Look.");
      return "Market";
    },
  });
  t.after(() => window.close());
  fs.mkdirSync(userData, { recursive: true });
  savePort(userData, "playground", window.port);
  fs.writeFileSync(path.join(userData, "eve-token"), "window-token");
  assert.deepEqual((await run("open", "market")).json(), { opened: "Market" });
  assert.deepEqual(asked, [{ library, pack: "market" }]);
  const wrong = await run("open", "Markt");
  assert.equal(wrong.code, 3);
  assert.deepEqual(wrong.json().error, {
    code: "not_found",
    message: "No pack “Markt”.",
    next: "Look.",
  });
});

test(
  "`open` waits for the app that has the profile when the one it starts makes way for it",
  {
    skip:
      process.platform === "win32" && "Not on Windows: it needs a script that runs as a program",
  },
  async (t) => {
    const { folder, library, start } = shell(t);
    const userData = path.dirname(library);
    fs.mkdirSync(userData, { recursive: true });
    const app = path.join(folder, "app");
    const started = path.join(folder, "started");
    fs.writeFileSync(app, `#!/bin/sh\ntouch "${started}"\n`, { mode: 0o755 });
    rememberApp(userData, app);
    const opening = start(["open"]).ended;
    await until(() => fs.existsSync(started), "the app was started");
    // The open app still comes up, so its window answers a moment later.
    await delay(500);
    const window = await startPlaygroundAgent({
      port: 0,
      token: "window-token",
      target: () => undefined,
      onOpen: () => undefined,
    });
    t.after(() => window.close());
    savePort(userData, "playground", window.port);
    fs.writeFileSync(path.join(userData, "eve-token"), "window-token");
    const { code, out } = await opening;
    assert.equal(code, 0, out);
  },
);
