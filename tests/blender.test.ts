import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { BlenderTimeoutError, callBlender } from "../agent/lib/blender.ts";
import { freePort } from "../src/main/ports.ts";
import { fakeBlender, success, type BlenderCommand } from "./fake-blender.ts";

// A fake Blender socket exercises the client without a Blender.
test("Blender socket client", async (t) => {
  let handle: (command: BlenderCommand, socket: net.Socket) => unknown = () => undefined;
  const blender = await fakeBlender((command, socket) => handle(command, socket));
  t.after(() => blender.close());

  await t.test("sends code as an execute_code command and returns its output", async () => {
    let seen: BlenderCommand | undefined;
    handle = (command) => {
      seen = command;
      return success({ executed: true, result: "printed\n" });
    };
    assert.equal(await callBlender("print('printed')"), "Code executed successfully: printed\n");
    assert.deepEqual(seen, { type: "execute_code", params: { code: "print('printed')" } });
  });

  await t.test("reads a reply split across writes, inside a character", async () => {
    handle = (_command, socket) => {
      const bytes = Buffer.from(JSON.stringify(success({ result: "模型 🐈 {}" })));
      const split = bytes.indexOf(Buffer.from("模")) + 1;
      socket.write(bytes.subarray(0, split));
      setTimeout(() => socket.write(bytes.subarray(split)), 50);
      return undefined;
    };
    assert.equal(await callBlender(""), "Code executed successfully: 模型 🐈 {}");
  });

  await t.test("round-trips Unicode in the code", async () => {
    handle = (command) => success({ result: command.params.code });
    const code = "print('C:/José/模型/🐈.blend')";
    assert.equal(await callBlender(code), `Code executed successfully: ${code}`);
  });

  await t.test("rejects Blender's errors with its message", async () => {
    handle = () => ({ status: "error", message: "Code execution error: bad mesh" });
    await assert.rejects(callBlender(""), /bad mesh/);
  });

  await t.test("names an error reply that has no message", async () => {
    handle = () => ({ status: "error", message: "" });
    await assert.rejects(callBlender(""), /^Error: Blender raised an error without a message\.$/);
  });

  await t.test("reads a reply followed by whitespace", async () => {
    handle = (_command, socket) =>
      void socket.end(`${JSON.stringify(success({ result: "ok" }))}\n`);
    assert.equal(await callBlender(""), "Code executed successfully: ok");
  });

  await t.test("rejects a reply that is not a Blender reply", async () => {
    handle = () => ({ unexpected: true });
    await assert.rejects(callBlender(""), /invalid response.*unexpected/s);
  });

  await t.test("rejects malformed JSON once Blender closes the connection", async () => {
    handle = (_command, socket) => void socket.end("not json");
    await assert.rejects(callBlender(""), /invalid response.*not json/s);
  });

  await t.test("rejects a connection closed without a reply", async () => {
    handle = (_command, socket) => void socket.destroy();
    await assert.rejects(callBlender(""), /closed the connection without answering/);
  });

  await t.test("stops reading a reply over 4 MB", async () => {
    handle = () => success({ result: "x".repeat(5 * 1024 * 1024) });
    await assert.rejects(callBlender(""), /exceeded 4 MB/);
  });

  await t.test("times out", async () => {
    handle = () => new Promise((resolve) => setTimeout(() => resolve(success({})), 300));
    await assert.rejects(callBlender("slow", { timeoutMs: 100 }), (error: Error) => {
      assert.ok(error instanceof BlenderTimeoutError);
      assert.match(error.message, /ran past CatKit's 0 s time limit/);
      return true;
    });
  });

  await t.test("cancels a running job", async () => {
    handle = () => new Promise((resolve) => setTimeout(() => resolve(success({})), 200));
    const controller = new AbortController();
    const pending = callBlender("", { abortSignal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(pending, /cancelled\. The Blender operation may still be running/);
  });

  await t.test("names the address when nothing listens", async () => {
    const previous = process.env.CATKIT_BLENDER_PORT;
    const port = await freePort();
    process.env.CATKIT_BLENDER_PORT = String(port);
    try {
      await assert.rejects(
        callBlender(""),
        new RegExp(`Could not connect to Blender at 127\\.0\\.0\\.1:${port}`),
      );
    } finally {
      process.env.CATKIT_BLENDER_PORT = previous;
    }
  });
});
