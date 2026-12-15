import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  addModel,
  addRevision,
  createPack,
  createThread,
  getPack,
  saveWorkCheckpoint,
  workCheckpointFor,
} from "./store.ts";

const storeUrl = new URL("./store.ts", import.meta.url).href;
const fixture = new URL("../../fixtures/lantern.glb", import.meta.url);

/**
 * Two conversations in one pack write at the same time from separate processes, as
 * CatKit and Eve do, while the chat records their messages and usage. Every write
 * must survive: chat, usage, revisions, checkpoints and objects added to one scene.
 */
test("two conversations writing one pack at once keep each other's edits", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-parallel-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  try {
    const created = createPack("Stone Golems");
    const golems = createThread(created.id, { kind: "pack" }, "Golems").activeThreadId!;
    const props = createThread(created.id, { kind: "pack" }, "Magic props").activeThreadId!;
    const golem = addModel(created.id, "Golem").id;
    const wand = addModel(created.id, "Wand").id;
    const glb = fs.readFileSync(fixture);
    addRevision(created.id, golem, glb, "blender", "first");
    addRevision(created.id, wand, glb, "blender", "first");
    const sceneId = getPack(created.id).scenes[0]!.id;
    const rounds = 12;
    const writer = (threadId: string, modelId: string) => `
      import fs from 'node:fs';
      import {
        addRevision, appendThreadChat, recordThreadUsage, saveWorkCheckpoint, updateScene,
      } from ${JSON.stringify(storeUrl)};
      const glb = fs.readFileSync(new URL(${JSON.stringify(fixture.href)}));
      for (let round = 0; round < ${rounds}; round += 1) {
        appendThreadChat(${JSON.stringify(created.id)}, ${JSON.stringify(threadId)}, {
          id: crypto.randomUUID(), role: 'assistant', text: 'step ' + round,
          createdAt: new Date().toISOString(),
        });
        recordThreadUsage(${JSON.stringify(created.id)}, ${JSON.stringify(threadId)},
          { turnId: 'turn', stepIndex: round, inputTokens: 10, outputTokens: 1 }, null);
        addRevision(${JSON.stringify(created.id)}, ${JSON.stringify(modelId)}, glb, 'blender', 'round ' + round);
        updateScene(${JSON.stringify(created.id)}, ${JSON.stringify(sceneId)}, (scene) => {
          scene.objects.push({
            id: crypto.randomUUID(), modelId: ${JSON.stringify(modelId)},
            position: [round, 0, 0], rotation: [0, 0, 0], scale: 1,
          });
          return { scene, result: undefined };
        });
        saveWorkCheckpoint(${JSON.stringify(created.id)}, {
          objective: ${JSON.stringify(threadId)}, completed: ['round ' + round], next: [], issues: [],
        }, ${JSON.stringify(threadId)});
      }
    `;
    const children = [writer(golems, golem), writer(props, wand)].map((source) =>
      spawn(process.execPath, ["--input-type=module", "-e", source], {
        env: { ...process.env, CATKIT_DATA_DIR: directory },
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
    await Promise.all(
      children.map(async (child) => {
        let stderr = "";
        child.stderr!.on("data", (data) => (stderr += data));
        const [code] = await once(child, "exit");
        assert.equal(code, 0, stderr);
      }),
    );
    const pack = getPack(created.id);
    for (const [threadId, modelId] of [
      [golems, golem],
      [props, wand],
    ] as const) {
      const thread = pack.threads!.find((item) => item.id === threadId)!;
      assert.equal(thread.chat.length, rounds);
      assert.equal(thread.usageByTurn![0]!.steps.length, rounds);
      assert.equal(thread.spend!.models[Object.keys(thread.spend!.models)[0]!]!.steps, rounds);
      assert.equal(pack.models.find((item) => item.id === modelId)!.revisions.length, rounds + 1);
      assert.equal(
        pack.scenes[0]!.objects.filter((object) => object.modelId === modelId).length,
        rounds,
      );
      assert.equal(workCheckpointFor(pack, threadId)?.checkpoint.objective, threadId);
      assert.deepEqual(workCheckpointFor(pack, threadId)?.checkpoint.completed, [
        `round ${rounds - 1}`,
      ]);
    }
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("each conversation resumes from its own checkpoint", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-checkpoint-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  try {
    const pack = createPack("Checkpoints");
    const original = pack.id;
    const props = createThread(pack.id, { kind: "pack" }, "Magic props").activeThreadId!;
    const note = (objective: string) => ({ objective, completed: [], next: [], issues: [] });
    // A checkpoint from before they were per conversation, or from Claude Code.
    saveWorkCheckpoint(pack.id, note("Pack-wide golems"));
    saveWorkCheckpoint(pack.id, note("Magic props"), props);
    const saved = getPack(pack.id);
    assert.deepEqual(workCheckpointFor(saved, props), {
      checkpoint: saved.threads!.find((item) => item.id === props)!.workCheckpoint,
      shared: false,
    });
    // Until a conversation saves its own, it sees the pack's, marked as shared.
    for (const threadId of [original, createThread(pack.id, { kind: "pack" }).activeThreadId!]) {
      const fallback = workCheckpointFor(getPack(pack.id), threadId);
      assert.equal(fallback?.checkpoint.objective, "Pack-wide golems");
      assert.equal(fallback?.shared, true);
    }
    // Claude Code has no conversation; the pack's is its own.
    assert.equal(workCheckpointFor(saved, null)?.shared, false);
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a revision names the conversation that saved it, when it is one of the pack's", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-attribution-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  try {
    const pack = createPack("Stone Golems");
    const golems = createThread(pack.id, { kind: "pack" }, "Golems").activeThreadId!;
    const helm = addModel(pack.id, "Helm").id;
    const glb = fs.readFileSync(fixture);
    addRevision(pack.id, helm, glb, "blender", "by golems", { threadId: golems });
    addRevision(pack.id, helm, glb, "import", "imported");
    addRevision(pack.id, helm, glb, "blender", "stale thread", {
      threadId: "99999999-9999-4999-8999-999999999999",
    });
    const revisions = getPack(pack.id).models[0]!.revisions;
    assert.deepEqual(
      revisions.map((revision) => revision.threadId),
      [golems, undefined, undefined],
    );
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
