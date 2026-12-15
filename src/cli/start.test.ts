import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { gone, shell } from "../../tests/shell.ts";
import { processRuns } from "../engine/library.ts";

// What a person or an agent is told when the engine can't start or can't be reached.
// Retrying for a minute, as after an engine that died, is too late. A busy machine needs the rest.
const soon = 45_000;

/** Runs a script in every CatKit process this environment reaches, before CatKit. */
function preload(folder: string, code: string): NodeJS.ProcessEnv {
  const file = path.join(folder, "preload.cjs");
  fs.writeFileSync(file, code);
  return { NODE_OPTIONS: `--require ${JSON.stringify(file)}` };
}
/** As in a sandbox that allows no connection, not even to this computer. */
const noNetwork = (folder: string) =>
  preload(
    folder,
    `const net = require("node:net");
     net.Socket.prototype.connect = function () {
       process.nextTick(() => this.destroy(Object.assign(new Error("connect EPERM"), { code: "EPERM" })));
       return this;
     };`,
  );

test("a library of a newer CatKit is refused at once by the command, a relay and --standalone", async (t) => {
  const { library, run, relay } = shell(t);
  fs.mkdirSync(library, { recursive: true });
  const marker = path.join(library, "library.json");
  fs.writeFileSync(marker, '{"format": 99}');
  const began = Date.now();
  for (const more of [[], ["--standalone"]]) {
    const refused = await run("pack", "list", ...more);
    assert.equal(refused.code, 5, refused.out);
    const { error } = refused.json();
    assert.equal(error.code, "missing");
    assert.match(error.message, /newer CatKit \(format 99/);
    assert.match(error.next, /Update CatKit/);
  }
  // One start was enough to know.
  const log = () => fs.readFileSync(path.join(library, "engine.log"), "utf8").trim().split("\n");
  assert.equal(log().length, 1, log().join("\n"));
  const { client } = await relay();
  const told = await client.callTool({ name: "list_packs", arguments: {} });
  assert.equal(told.isError, true);
  assert.match(JSON.stringify(told.content), /newer CatKit.*Update CatKit/);
  assert.ok(Date.now() - began < soon, `${Date.now() - began} ms`);
  const doctor = await run("doctor");
  assert.equal(doctor.code, 5);
  assert.match(doctor.out, /newer CatKit/);
  assert.equal(fs.readFileSync(marker, "utf8"), '{"format": 99}');
  assert.ok(!fs.existsSync(path.join(library, "packs")));
  // Nothing is remembered: the same relay works once the library does.
  fs.writeFileSync(marker, '{"format": 1}');
  assert.ok(!(await client.callTool({ name: "list_packs", arguments: {} })).isError);
});

test(
  "a library that can't be written is named, by doctor too",
  {
    skip:
      process.platform === "win32"
        ? "Not on Windows: permissions work another way there"
        : process.getuid?.() === 0 && "It needs a user whom file permissions stop",
  },
  async (t) => {
    const { library, run } = shell(t);
    fs.mkdirSync(library, { recursive: true });
    fs.chmodSync(library, 0o500);
    t.after(() => fs.existsSync(library) && fs.chmodSync(library, 0o700));
    const refused = await run("pack", "list");
    assert.notEqual(refused.code, 0);
    assert.match(refused.json().error.message, /can't write to its library at .*packs-data/);
    assert.match(refused.json().error.next, /folder is yours to write/);
    const doctor = await run("doctor");
    assert.equal(doctor.code, 5);
    assert.match(doctor.out, /can't write to its library/);
    fs.chmodSync(library, 0o700);
  },
);

test("an engine that dies as it starts is started once, and the error says how it ended", async (t) => {
  const { library, folder, start } = shell(t);
  const starts = path.join(folder, "starts");
  const dies = (how: string) =>
    preload(
      folder,
      `if (process.argv.includes("daemon")) {
         require("node:fs").appendFileSync(${JSON.stringify(starts)}, "x");
         ${how}
       }`,
    );
  const began = Date.now();
  for (const [how, says] of [
    [`process.kill(process.pid, "SIGKILL")`, /didn't start: it ended with (SIGKILL|code 1)/],
    [`process.exit(7)`, /didn't start: it ended with code 7/],
    [`console.error("no such library: libnode"); process.exit(1)`, /no such library: libnode/],
  ] as const) {
    fs.writeFileSync(starts, "");
    const { code, json } = await start(["pack", "list"], dies(how)).ended;
    assert.equal(code, 5);
    assert.equal(json().error.code, "engine_unreachable");
    assert.match(json().error.message, says);
    assert.match(json().error.next, /catkit doctor.*engine\.log/);
    assert.equal(fs.readFileSync(starts, "utf8"), "x");
  }
  assert.ok(Date.now() - began < soon);
  assert.ok(!fs.existsSync(path.join(library, "engine.json")));
});

test("where nothing can connect, no engine is left behind and --standalone works", async (t) => {
  const { library, folder, start } = shell(t);
  const blocked = noNetwork(folder);
  const refused = await start(["pack", "list"], blocked).ended;
  assert.equal(refused.code, 5);
  assert.equal(refused.json().error.code, "engine_unreachable");
  assert.match(refused.json().error.next, /127\.0\.0\.1.*--standalone/);
  assert.ok(!fs.existsSync(path.join(library, "engine.json")));
  const alone = await start(["pack", "list", "--standalone"], blocked).ended;
  assert.equal(alone.code, 0, alone.out);
});

test("an engine this command can't reach is named, and left to those who can", async (t) => {
  const { folder, start, run, engine } = shell(t);
  await run("pack", "list");
  const { pid } = engine();
  const blocked = noNetwork(folder);
  for (const args of [["pack", "list"], ["pack", "list", "--standalone"], ["status"], ["stop"]]) {
    const refused = await start(args, blocked).ended;
    assert.equal(refused.code, 5, `${args.join(" ")}: ${refused.out}`);
    assert.equal(refused.json().error.code, "engine_unreachable");
    assert.match(refused.json().error.message, new RegExp(`process ${pid}`));
    assert.match(refused.json().error.next, /catkit stop/);
  }
  assert.ok(processRuns(pid));
  const stopped = await run("stop");
  assert.equal(stopped.code, 0, stopped.out + stopped.err);
  await gone(pid);
});

test("a pack another machine is saving to is refused as busy, with the lock file to look at", async (t) => {
  const { library, run } = shell(t);
  const { packId } = (await run("pack", "create", "Market")).json();
  const lock = path.join(library, "packs", ".locks", `${packId}.lock`);
  fs.writeFileSync(lock, "lock=x\npid=1\nhost=another-machine\nend=1\n");
  const refused = await run("model", "plan", "--models", '[{"name":"Crate","brief":""}]');
  assert.equal(refused.code, 6, refused.out);
  const { error } = refused.json();
  assert.equal(error.code, "busy");
  assert.ok(error.message.includes(lock));
  assert.match(error.next, /then delete that file/);
});
