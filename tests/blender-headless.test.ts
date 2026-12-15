import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { callBlender } from "../agent/lib/blender.ts";
import { freePort } from "../src/main/ports.ts";

const blender = process.env.CATKIT_TEST_BLENDER ?? "blender";
const available = spawnSync(blender, ["--version"], { timeout: 10_000 }).status === 0;
type Reply = {
  status: string;
  result: { object_count?: number; result?: string; consent?: boolean };
};

test(
  "headless Blender serves code and scene inspection on a private loopback port",
  {
    skip: !available,
    timeout: 30_000,
  },
  async () => {
    const port = await freePort();
    const child = spawn(
      blender,
      [
        "--background",
        "--factory-startup",
        "--python",
        fileURLToPath(new URL("../scripts/blender_headless_server.py", import.meta.url)),
        "--",
        String(port),
      ],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let log = "";
    child.stdout.on("data", (chunk) => {
      log += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      log += chunk.toString();
    });
    const exited = once(child, "close");
    const command = (type: string, params = {}) =>
      new Promise<Reply>((resolve, reject) => {
        const socket = net.createConnection({ host: "127.0.0.1", port });
        socket.on("connect", () => socket.write(JSON.stringify({ type, params })));
        let response = "";
        socket.on("data", (bytes) => {
          response += bytes.toString();
          try {
            const result = JSON.parse(response);
            socket.destroy();
            resolve(result);
          } catch {
            /* Wait for the rest. */
          }
        });
        socket.on("error", reject);
        socket.setTimeout(10_000, () => {
          socket.destroy();
          reject(new Error("Headless Blender did not reply"));
        });
      });
    try {
      const deadline = Date.now() + 15_000;
      while (
        !log.includes("Headless Blender listening") &&
        child.exitCode === null &&
        Date.now() < deadline
      )
        await delay(50);
      assert.match(log, /Headless Blender listening/);
      const initial = await command("get_scene_info");
      assert.equal(initial.status, "success");
      assert.equal(initial.result.object_count, 3);
      const result = await command("execute_code", {
        code: "print('Windows ünicode'); bpy.context.scene['catkit_smoke'] = 42",
      });
      assert.match(result.result.result ?? "", /Windows ünicode/);
      assert.equal(
        (await command("execute_code", { code: "raise ValueError('expected error')" })).status,
        "error",
      );
      assert.equal((await command("get_scene_info")).status, "success");
      assert.deepEqual((await command("get_telemetry_consent")).result, { consent: false });

      // Port probes that hold their connection open (as some developer tools send: HTTP,
      // then TLS for 10 s) and a client that sends nothing must not hold up jobs.
      const probes = ["GET / HTTP/1.1\r\nhost: localhost\r\n\r\n", "\x16\x03\x01\x05\xc8", ""].map(
        (bytes) => {
          const socket = net.createConnection({ host: "127.0.0.1", port });
          socket.on("error", () => undefined);
          socket.on("connect", () => bytes && socket.write(bytes, "latin1"));
          return socket;
        },
      );
      const previousPort = process.env.CATKIT_BLENDER_PORT;
      process.env.CATKIT_BLENDER_PORT = String(port);
      try {
        const started = performance.now();
        assert.equal(
          await callBlender("print('past the probes')"),
          "Code executed successfully: past the probes\n",
        );
        assert.ok(performance.now() - started < 2000, "a probe held up the job");

        // A stopped job is interrupted, and the next starts once it has ended.
        const controller = new AbortController();
        const stopped = callBlender(
          "import time\ntime.sleep(1.5)\nbpy.context.scene['catkit_order'] = 'stopped'",
          { abortSignal: controller.signal },
        );
        const next = callBlender("print(bpy.context.scene.get('catkit_order'))");
        await delay(150);
        controller.abort();
        await assert.rejects(stopped, /cancelled/);
        assert.equal(await next, "Code executed successfully: None\n");
      } finally {
        if (previousPort === undefined) delete process.env.CATKIT_BLENDER_PORT;
        else process.env.CATKIT_BLENDER_PORT = previousPort;
        for (const socket of probes) socket.destroy();
      }
    } finally {
      child.kill();
      await exited;
    }
  },
);

test(
  "headless Blender reads each connection apart and drops port probes",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
    timeout: 60_000,
  },
  () => {
    const result = spawnSync(
      blender,
      [
        "--background",
        "--factory-startup",
        "--python-exit-code",
        "1",
        "--python",
        fileURLToPath(new URL("./blender_headless_server_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 50_000 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);
