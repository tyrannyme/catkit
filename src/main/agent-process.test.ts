import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createAgentProcess } from "./agent-process.ts";

function signals() {
  const messages: string[] = [];
  const ready = Promise.withResolvers<void>();
  return {
    messages,
    ready: ready.promise,
    log(message: string) {
      messages.push(message);
      if (message === "Agent ready.") ready.resolve();
    },
  };
}

test("reuses a healthy agent without spawning or stopping it", async () => {
  const logs = signals();
  const process = createAgentProcess({
    command: "/missing/catkit-agent",
    args: [],
    spawnOptions: {},
    isHealthy: async () => true,
    restart: true,
    log: logs.log,
  });
  await process.start();
  process.stop();
  assert.deepEqual(logs.messages, ["Using the running agent."]);
});

test("reports failed launches without an unhandled child-process error", async () => {
  const logs = signals();
  const agent = createAgentProcess({
    command: "/missing/catkit-agent",
    args: [],
    spawnOptions: {},
    isHealthy: async () => false,
    restart: false,
    log: logs.log,
  });
  await agent.start();
  assert.match(logs.messages.join("\n"), /ENOENT/);
  agent.stop();
});

test(
  "retries a failed dev build, becomes ready, and stops its owned child",
  { timeout: 10_000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-agent-"));
    const marker = path.join(dir, "attempt");
    const pidFile = path.join(dir, "pid");
    const logs = signals();
    const script = `
    const fs = require('node:fs');
    if (!fs.existsSync(process.argv[1])) {
      fs.writeFileSync(process.argv[1], 'failed build');
      process.exit(1);
    }
    fs.writeFileSync(process.argv[2], String(process.pid));
    setInterval(() => {}, 1000);
  `;
    const agent = createAgentProcess({
      command: process.execPath,
      args: ["-e", script, marker, pidFile],
      spawnOptions: { stdio: "ignore" },
      isHealthy: async () => fs.existsSync(pidFile),
      restart: true,
      restartDelayMs: 10,
      log: logs.log,
    });
    t.after(() => {
      agent.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const running = agent.start();
    assert.equal(agent.start(), running, "starting twice must not spawn duplicate agents");
    await logs.ready;
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    agent.stop();
    await running;
    assert.equal(logs.messages.filter((message) => message === "Starting agent…").length, 2);
    assert.match(logs.messages.join("\n"), /code 1/);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  },
);

test("stopping during the health probe does not launch an agent", async () => {
  const health = Promise.withResolvers<boolean>();
  const logs = signals();
  const agent = createAgentProcess({
    command: "/missing/catkit-agent",
    args: [],
    spawnOptions: {},
    isHealthy: async () => health.promise,
    restart: true,
    log: logs.log,
  });
  const running = agent.start();
  agent.stop();
  health.resolve(false);
  await running;
  assert.deepEqual(logs.messages, []);
});

test("stopping an agent also stops its dev-server child", { timeout: 10_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-agent-tree-"));
  const marker = path.join(directory, "child-pid");
  const logs = signals();
  const agent = createAgentProcess({
    command: process.execPath,
    args: [
      "-e",
      `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      require('node:fs').writeFileSync(process.argv[1], String(child.pid));
      setInterval(() => {}, 1000);
    `,
      marker,
    ],
    spawnOptions: { stdio: "ignore" },
    isHealthy: async () => fs.existsSync(marker),
    restart: false,
    log: logs.log,
  });
  t.after(async () => {
    await agent.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  void agent.start();
  await logs.ready;
  const pid = Number(fs.readFileSync(marker, "utf8"));
  await agent.stop();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});
