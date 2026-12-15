import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activityByModel,
  activityDigest,
  entryVerbs,
  followUpModels,
  type ToolPart,
} from "../src/renderer/chat-activity.ts";
import { automaticFollowUpPrefix, continuationMessage } from "../src/shared/chat-continuation.ts";
import type { Pack, PackModel } from "../src/shared/pack.ts";

const model = (id: string, name: string) => ({ id, name }) as unknown as PackModel;
const pack = {
  models: [
    model("wp", "White Pawn"),
    model("wr", "White Rook"),
    model("bp", "Black Pawn"),
    model("bpk", "Black Pawn King"),
  ],
} as unknown as Pack;

let calls = 0;
const call = (name: string, extra: Partial<ToolPart> = {}): ToolPart => ({
  type: "tool",
  callId: `c${(calls += 1)}`,
  name,
  state: "done",
  ...extra,
});

test("the digest counts what a batch did by verb and lists the models it touched", () => {
  const digest = activityDigest(
    [
      call("plan_model", { modelId: "wp", subject: "White Pawn" }),
      call("blender_create_model", { modelId: "wp" }),
      call("blender_create_model", { modelId: "wr" }),
      call("blender_create_model", { modelId: "bp", state: "failed" }),
      call("blender_refine_model", { artifact: { kind: "model", modelId: "wr" } }),
      call("review", {
        reviews: [
          { modelId: "wp", mode: "ready", defects: [], images: [] },
          { modelId: "bp", mode: "ready", defects: [], images: [] },
        ],
      }),
      call("load_skill"),
    ],
    pack,
  );
  assert.deepEqual(digest.verbs, [
    { label: "built", count: 2 },
    { label: "reviewed", count: 2 },
    { label: "planned", count: 1 },
    { label: "refined", count: 1 },
  ]);
  assert.deepEqual(
    digest.models.map((item) => item.id),
    ["wp", "wr", "bp"],
  );
});

test("calls group by model, and single calls of one kind in a row share an entry", () => {
  const tools = [
    call("blender_create_model", { modelId: "wp" }),
    call("blender_refine_model", { modelId: "wp" }),
    call("pack_module"),
    call("plan_model", { subject: "Black Pawn" }),
    call("plan_model", { subject: "Black Rook" }),
    call("plan_model", { subject: "Black Knight", state: "failed" }),
    call("blender_create_model", { modelId: "wr" }),
  ];
  const entries = activityByModel(tools, pack);
  assert.deepEqual(
    entries.map((entry) => [
      entry.model?.id ?? null,
      entry.run?.map((item) => item.name) ?? null,
      entry.tools.length,
    ]),
    [
      ["wp", null, 2],
      [null, null, 1],
      [null, ["Black Pawn", "Black Rook"], 2],
      [null, null, 1],
      ["wr", null, 1],
    ],
  );
  assert.equal(entryVerbs(entries[0]!.tools), "built, refined");
  assert.equal(
    entryVerbs([call("blender_refine_model"), call("blender_refine_model"), call("load_skill")]),
    "refined ×2, loading skill",
  );
});

test("CatKit's automatic follow-up names its models; other messages aren't one", () => {
  const text = continuationMessage([pack.models[0]!, pack.models[2]!]);
  assert.deepEqual(
    followUpModels(text, pack)?.map((item) => item.id),
    ["wp", "bp"],
  );
  assert.deepEqual(
    followUpModels(continuationMessage([pack.models[3]!]), pack)?.map((item) => item.id),
    ["bpk"],
  );
  assert.equal(followUpModels("Make the rook taller.", pack), null);
});

test("a follow-up saved before IDs were named still finds its models by name", () => {
  const old = (models: typeof pack.models) =>
    `${automaticFollowUpPrefix} ${models.map((item) => item.name).join(", ")} ${models.length === 1 ? "is" : "are"} still in progress after your last turn.`;
  assert.deepEqual(
    followUpModels(old([pack.models[0]!, pack.models[2]!]), pack)?.map((item) => item.id),
    ["wp", "bp"],
  );
  assert.deepEqual(
    followUpModels(old([pack.models[3]!]), pack)?.map((item) => item.id),
    ["bpk"],
  );
});
