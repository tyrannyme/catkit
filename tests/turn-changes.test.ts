import assert from "node:assert/strict";
import test from "node:test";
import { turnCardPlacement, type ChatBlock } from "../src/renderer/chat-activity.ts";
import type { PlaygroundScene } from "../src/shared/pack.ts";
import {
  changeText,
  sceneDetail,
  stableJson,
  turnSpend,
  versionText,
} from "../src/shared/turn-changes.ts";

const user = (id: string, turnId?: string): ChatBlock => ({
  type: "message",
  id,
  role: "user",
  parts: [{ type: "text", text: id }],
  ...(turnId && { turnId }),
});
const reply = (id: string): ChatBlock => ({
  type: "message",
  id,
  role: "assistant",
  parts: [{ type: "text", text: id }],
});
const work = (id: string): ChatBlock => ({ type: "activity", id, tools: [] });

test("a turn's card goes after its last block, and a steer doesn't split the turn", () => {
  const blocks = [
    user("old"),
    reply("old reply"),
    user("ask", "a"),
    work("tools a"),
    user("steer", "a"),
    reply("a reply"),
    user("follow-up", "b"),
    reply("b reply"),
    user("running", "c"),
    work("tools c"),
  ];
  const placed = turnCardPlacement(blocks, new Set(["a", "b"]));
  assert.deepEqual(
    [...placed],
    [
      ["a reply", "a"],
      ["b reply", "b"],
    ],
  );
});

test("a scene's change reads as what moved, was added or removed, and what else changed", () => {
  const object = (id: string, x = 0) => ({
    id,
    modelId: "m",
    position: [x, 0, 0] as [number, number, number],
    rotation: [0, 0, 0] as [number, number, number],
    scale: 1,
  });
  const scene = {
    id: "s",
    name: "Market",
    objects: [object("1"), object("2"), object("3")],
    background: "sky",
    ground: "grid",
    lighting: "studio",
    camera: [5, 5, 5],
  } as PlaygroundScene;
  const after = {
    ...scene,
    objects: [object("1", -1), object("2", -1), object("4")],
    camera: [4, 5, 5],
  } as PlaygroundScene;
  assert.equal(sceneDetail(scene, after), "2 objects moved · 1 added · 1 removed · camera");
  assert.equal(sceneDetail(scene, { ...scene, lighting: "dusk" }), "lighting");
});

test("equal items compare equal whatever their key order", () => {
  assert.equal(stableJson({ a: 1, b: { c: 2, d: 3 } }), stableJson({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(stableJson(undefined), stableJson(null));
});

test("a turn's spend totals its own steps, and plan-billed use is an estimate", () => {
  const usage = [
    {
      turnId: "eve-1",
      catkitTurnId: "a",
      steps: [{ turnId: "eve-1", stepIndex: 0, costUsd: 0.25 }],
    },
    {
      turnId: "eve-2",
      catkitTurnId: "b",
      steps: [{ turnId: "eve-2", stepIndex: 0, costUsd: 1 }],
    },
  ];
  assert.deepEqual(turnSpend("a", usage), { usd: 0.25, estimate: false });
  assert.equal(turnSpend("missing", usage), undefined);
  const plan = turnSpend("c", [
    {
      turnId: "eve-3",
      catkitTurnId: "c",
      steps: [
        {
          turnId: "eve-3",
          stepIndex: 0,
          modelId: "gpt-6-luna",
          inputTokens: 10_000,
          outputTokens: 1_000,
        },
      ],
    },
  ]);
  assert.equal(plan?.estimate, true);
});

test("a model's version change leaves out an earlier version it doesn't know", () => {
  assert.equal(versionText([3, 5]), "v3 → v5");
  assert.equal(versionText([undefined, 5]), "v5");
  assert.equal(versionText([3, undefined]), "v3 → v?");
  assert.equal(
    changeText({
      kind: "model",
      key: "model:golem",
      modelId: "golem",
      name: "Golem",
      added: false,
      versions: [undefined, 5],
      fields: [],
    }),
    "Golem (v5)",
  );
});
