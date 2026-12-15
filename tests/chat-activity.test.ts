import assert from "node:assert/strict";
import { test } from "node:test";
import {
  groupChatActivity,
  summarizeActivity,
  toolLabel,
  toolPreview,
  type ToolPart,
} from "../src/renderer/chat-activity.ts";
import type { ChatMessage } from "../src/renderer/eve-chat-state.ts";
import type { Pack } from "../src/shared/pack.ts";

const tool = (callId: string, state: ToolPart["state"] = "done"): ToolPart => ({
  type: "tool",
  callId,
  name: "load_skill",
  state,
});
const assistant = (id: string, ...parts: ChatMessage["parts"]): ChatMessage => ({
  id,
  role: "assistant",
  parts,
});

test("five separate skill calls form one activity block with a stable identity as calls arrive", () => {
  const messages = [1, 2, 3, 4, 5].map((id) => assistant(String(id), tool(String(id))));
  const blocks = groupChatActivity(messages);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, "activity");
  if (blocks[0].type !== "activity") return;
  assert.equal(blocks[0].tools.length, 5);
  assert.equal(blocks[0].id, groupChatActivity(messages.slice(0, 1))[0].id);
  assert.equal(messages[0].parts.length, 1);
});

test("assistant narration, attachments, approvals and user turns preserve activity boundaries", () => {
  const blocks = groupChatActivity([
    assistant("a", tool("a"), { type: "text", text: "Checking proportions." }, tool("b")),
    assistant("b", { type: "file", filename: "preview.png" }, tool("c")),
    { id: "user", role: "user", parts: [{ type: "text", text: "Make it smaller." }] },
    assistant(
      "c",
      tool("d"),
      { type: "authorization", name: "Image", description: "Approval" },
      tool("e"),
    ),
  ]);
  assert.deepEqual(
    blocks.map((block) => block.type),
    [
      "activity",
      "message",
      "activity",
      "message",
      "activity",
      "message",
      "activity",
      "message",
      "activity",
    ],
  );
  assert.equal(blocks[5].type === "message" && blocks[5].role, "user");
});

test("the collapsed summary retains current preparation and earlier failures", () => {
  const tools = [
    tool("done"),
    tool("failed", "failed"),
    tool("run", "working"),
    tool("write", "preparing"),
  ];
  assert.deepEqual(summarizeActivity(tools), {
    current: tools[3],
    activeCount: 2,
    failed: 1,
    completed: 1,
    total: 4,
  });
});

test("model activity describes the user's asset while streamed parameters are incomplete", () => {
  const pack = { models: [{ id: "stall", name: "Market stall" }] } as Pack;
  assert.equal(
    toolLabel({ ...tool("create", "preparing"), name: "blender_create_model" }, pack),
    "Preparing model",
  );
  assert.equal(
    toolLabel(
      { ...tool("create", "preparing"), name: "blender_create_model", modelId: "stall" },
      pack,
    ),
    "Preparing Market stall",
  );
  assert.equal(
    toolLabel(
      { ...tool("refine", "preparing"), name: "blender_refine_model", modelId: "stall" },
      pack,
    ),
    "Preparing to refine Market stall",
  );
  assert.equal(
    toolLabel(
      { ...tool("refine", "working"), name: "blender_refine_model", modelId: "stall" },
      pack,
    ),
    "Refining Market stall",
  );
});

const revision = (id: string) => ({ id, path: `models/${id}.glb` });
const previewPack = {
  id: "pack",
  references: [{ id: "ref", name: "Concept", path: "references/concept.png" }],
  models: [
    {
      id: "stall",
      name: "Market stall",
      references: [],
      revisions: [revision("r1"), revision("r2")],
      selectedRevisionId: "r2",
    },
    { id: "planned", name: "Well", references: [], revisions: [], selectedRevisionId: null },
  ],
} as unknown as Pack;

test("tool previews show the image or model a call made, pinned to the revision it produced", () => {
  const preview = (part: Partial<ToolPart>) =>
    toolPreview({ ...tool("p"), ...part } as ToolPart, previewPack);
  assert.deepEqual(
    preview({ artifact: { kind: "capture", path: "captures/a.png", label: "Scene capture" } }),
    { kind: "image", path: "captures/a.png", label: "Scene capture" },
  );
  assert.deepEqual(preview({ artifact: { kind: "reference", referenceId: "ref" } }), {
    kind: "image",
    path: "references/concept.png",
    label: "Concept",
  });
  const first = preview({ artifact: { kind: "model", modelId: "stall", revisionId: "r1" } });
  assert.equal(first?.kind === "model" && first.model.selectedRevisionId, "r1");
  const gone = preview({ artifact: { kind: "model", modelId: "stall", revisionId: "deleted" } });
  assert.equal(gone?.kind === "model" && gone.model, previewPack.models[0]);
  const inspected = preview({ name: "blender_inspect_model", modelId: "stall" });
  assert.equal(inspected?.kind === "model" && inspected.model, previewPack.models[0]);
  assert.equal(preview({ name: "plan_model", modelId: "planned" }), undefined);
  assert.equal(preview({ name: "todo" }), undefined);
});

test("independent reviews read as the reviewer's work, not a generic model edit", () => {
  const review = (state: ToolPart["state"], extra: Partial<NonNullable<ToolPart["review"]>> = {}) =>
    toolLabel(
      {
        ...tool("r", state),
        name: "edit_model",
        modelId: "stall",
        review: { mode: "ready", defects: [], images: [], ...extra },
      },
      previewPack,
    );
  assert.equal(review("working"), "Reviewer checking Market stall…");
  assert.equal(
    review("working", { mode: "blockout" }),
    "Reviewer checking the blockout of Market stall…",
  );
  assert.equal(review("done", { verdict: "ready" }), "Reviewer approved Market stall");
  assert.equal(review("done", { verdict: "revise" }), "Reviewer asked for changes to Market stall");
  assert.equal(review("done", { verdict: "unavailable" }), "Couldn't review Market stall");
  assert.equal(review("failed"), "Review of Market stall failed");
});
