import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { environment } from "../agent/sandbox.ts";

const { getSandboxEnvironmentRuntime } = await import(
  new URL("shared/sandbox-environment.js", import.meta.resolve("eve")).href
);
const { implementation } = getSandboxEnvironmentRuntime(environment);

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-attachments-"));
process.env.CATKIT_SETTINGS_DIR = folder;
after(() => fs.rmSync(folder, { recursive: true, force: true }));

const session = (id: string) => ({ session: { id }, kind: "session" });
const file = "/workspace/.eve/attachments/ab12/preview.png";

test("a conversation's pictures outlive the process that saved them, and go with it", async () => {
  const picture = Buffer.from("pixels");
  const { connection, state } = await implementation.start(session("wrun:1"), undefined, {});
  assert.equal(await connection.readFile({ path: file }), null);
  await connection.writeFiles({ files: [{ path: file, content: picture }] });

  const again = await implementation.resume(session("wrun:1"), {}, state);
  assert.deepEqual(await again.readFile({ path: file }), picture);
  const other = await implementation.resume(session("wrun:2"), {}, state);
  assert.equal(await other.readFile({ path: file }), null);

  await implementation.onSessionEnd(session("wrun:1"), state, { reason: "completed" });
  await implementation.onSessionEnd(session("wrun:1"), state, { reason: "completed" });
  assert.equal(await again.readFile({ path: file }), null);
});

test("nothing is read or written outside the conversation's folder", async () => {
  const { connection } = await implementation.start(session("wrun:3"), undefined, {});
  for (const outside of ["/etc/passwd", "/workspace/../../key", "/workspace/a/../../../key"])
    await assert.rejects(async () => connection.readFile({ path: outside }), /outside/);
  await assert.rejects(connection.spawn({ command: "ls" }), /no shell/);
});
