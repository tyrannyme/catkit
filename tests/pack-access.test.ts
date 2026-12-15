import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  currentThreadId,
  endAgentTurn,
  rememberPackAccess,
  startAgentTurn,
} from "../agent/lib/pack-access.ts";
import {
  addModel,
  createPack,
  createThread,
  getPack,
  listTurns,
  openTurn,
  startTurn,
  updateModel,
} from "../src/main/store.ts";

// Eve keeps a session's state, which `defineState` reads, in a context container.
const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

function inSession(run: () => void): void {
  contextStorage.run(new ContextContainer(), run);
}

const message = (context: Record<string, unknown>) =>
  `<catkit-context>\n${JSON.stringify(context)}\n</catkit-context>\nHello`;

test("an agent turn's writes join the CatKit turn its first message names", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-pack-access-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  try {
    const pack = createPack("Access");
    const threadId = createThread(pack.id, { kind: "pack" }, "Mine").activeThreadId!;
    const golem = addModel(pack.id, "Golem").id;
    const lamp = addModel(pack.id, "Lamp").id;
    const [turn, queued, replayed] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];
    startTurn(pack.id, threadId, turn);
    const own = (turnId: string) =>
      message({ catkitPackId: pack.id, catkitThreadId: threadId, catkitTurnId: turnId });
    const record = () => listTurns(pack.id, threadId).find((item) => item.id === turn);

    inSession(() => {
      startAgentTurn();
      rememberPackAccess(own(turn));
      assert.equal(currentThreadId(), threadId);
      // A steer later in the same agent turn, and a memory replay of an older message,
      // don't move it.
      rememberPackAccess(own(queued));
      rememberPackAccess(own(replayed), { grantOnly: true });
      updateModel(pack.id, golem, { brief: "Taller" });
      endAgentTurn("completed");
      assert.equal(record()?.outcome, "completed");
      assert.deepEqual(
        record()!.changes.map((change) => change.key),
        [`model:${golem}`],
      );

      // A steer Eve held past the reply runs as the next agent turn. A replayed grant
      // read first doesn't bind it, so a write then is no turn's...
      startAgentTurn();
      rememberPackAccess(own(replayed), { grantOnly: true });
      updateModel(pack.id, lamp, { brief: "Brass" });
      assert.equal(openTurn(pack.id, threadId), null);
      // ...and the steer, its first message, binds it to the turn it steered.
      rememberPackAccess(own(turn));
      updateModel(pack.id, golem, { name: "Big golem" });
      assert.equal(openTurn(pack.id, threadId)?.id, turn, "the write reopened the turn");
      endAgentTurn("completed");
    });
    assert.equal(record()?.outcome, "completed");
    assert.deepEqual(
      record()!.changes.map((change) => change.kind === "model" && [change.name, change.fields]),
      [["Big golem", ["renamed", "brief"]]],
    );
    assert.equal(openTurn(pack.id, threadId), null);
    assert.equal(getPack(pack.id).models.find((m) => m.id === lamp)!.brief, "Brass");
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
