import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pack, PlaygroundScene } from "../src/shared/pack.ts";
import type { PlaygroundInspection, PlaygroundRequest } from "../src/shared/playground-agent.ts";
import {
  createSceneHistory,
  describeStep,
  type ChangeSource,
  type HistoryStatus,
} from "../src/renderer/scene-history.ts";

const packId = "11111111-1111-4111-8111-111111111111";
const sceneId = "22222222-2222-4222-8222-222222222222";
const threadId = "33333333-3333-4333-8333-333333333333";

test("grounding is the agent's step, in its turn, though the pack is shown before any reload", async () => {
  let scene: PlaygroundScene = {
    id: sceneId,
    name: "Scene",
    background: "cream",
    ground: "grid",
    lighting: "studio",
    camera: [4, 3, 5],
    objects: [{ id: "o1", modelId: "m1", position: [0, 2, 0], rotation: [0, 0, 0], scale: 1 }],
  };
  const pack = () => ({ id: packId, scenes: [structuredClone(scene)] }) as unknown as Pack;
  (globalThis as { window?: unknown }).window = {
    catkit: {
      getPackText: async () => JSON.stringify(pack()),
      replaceScene: async (
        _packId: string,
        _expected: PlaygroundScene,
        next: PlaygroundScene,
        revisions: Record<string, string>,
      ) => {
        assert.deepEqual(revisions, { m1: "first" });
        scene = structuredClone(next);
        return JSON.stringify(pack());
      },
    },
  };
  // Renderer modules typed for the browser's window; loaded by path, as Node runs them.
  const agentModule = "../src/renderer/playground-agent.ts";
  const conversationsModule = "../src/renderer/conversations.ts";
  const runnerModule = "../src/renderer/playground-runner.ts";
  const { groundedStep } = (await import(agentModule)) as { groundedStep: unknown };
  const { runPlaygroundRequest } = (await import(runnerModule)) as {
    runPlaygroundRequest(
      request: PlaygroundRequest,
      signal: AbortSignal,
      viewport: { current: unknown },
      show: (pack: Pack, sceneId: string, source?: ChangeSource) => void,
      showModel: () => void,
      active: () => boolean,
      onGrounded: unknown,
    ): Promise<unknown>;
  };
  const { conversations } = (await import(conversationsModule)) as {
    conversations: { noteTurn(packId: string, threadId: string, turn: string): void };
  };
  let status: HistoryStatus = { undo: null, redo: null, busy: false };
  const history = createSceneHistory(
    async () => structuredClone(scene),
    async () => {},
    (next) => (status = next),
    describeStep,
  );
  await history.observe(structuredClone(scene));
  // The turn already arranged the scene; grounding belongs to the same step.
  conversations.noteTurn(packId, threadId, "turn-7");
  scene = { ...scene, lighting: "dusk" };
  await history.observe(structuredClone(scene), {
    label: "Agent: arrange playground",
    key: "turn-7",
  });
  const inspection = (): PlaygroundInspection =>
    ({
      packId,
      sceneId,
      scene: structuredClone(scene),
      models: [
        { id: "m1", selectedRevisionId: "first" },
        { id: "unrelated", selectedRevisionId: "second" },
      ],
      objects: [{ id: "o1", modelId: "m1", bounds: { min: [-0.5, 2, -0.5], max: [0.5, 3, 0.5] } }],
    }) as unknown as PlaygroundInspection;
  const viewport = { current: { playground: async () => inspection() } };
  const seen: Promise<void>[] = [];
  const request = {
    requestId: "r1",
    packId,
    sceneId,
    threadId,
    command: { type: "ground" },
  } as PlaygroundRequest;
  await runPlaygroundRequest(
    request,
    new AbortController().signal,
    viewport,
    // As the Scene view shows an agent's save: named first, then seen as the pack.
    (shown, _id, source?: ChangeSource) => {
      if (source) seen.push(history.observe(shown.scenes[0]!, source));
      seen.push(history.observe(shown.scenes[0]!));
    },
    () => {},
    () => true,
    groundedStep,
  );
  await Promise.all(seen);
  assert.ok(Math.abs(scene.objects[0]!.position[1]) < 0.05, "grounded");
  assert.equal(status.undo, "Agent: arrange playground, ground playground");
  await history.undo();
  assert.equal(status.undo, null, "one step for the turn");
});
