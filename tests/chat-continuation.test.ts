import assert from "node:assert/strict";
import test from "node:test";
import {
  automaticRestartPrefix,
  continuationAllowed,
  continuationMessage,
  isAutomaticMessage,
  restartContinuationMessage,
  resumeMessage,
  unfinishedModels,
} from "../src/shared/chat-continuation.ts";
import { predictionTranscript } from "../src/shared/composer-prediction.ts";
import type { Pack, PackModel } from "../src/shared/pack.ts";

const turn = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
/** A model whose revisions were saved in these turns, oldest first. */
const model = (id: string, status: PackModel["status"], savedIn: Array<string | undefined>) =>
  ({
    id,
    name: id,
    status,
    revisions: savedIn.map((turnId) => (turnId ? { turnId } : {})),
  }) as unknown as PackModel;
const pack = (...models: PackModel[]) => ({ models }) as unknown as Pack;

test("a turn that saved a revision and left the model in progress continues", () => {
  const after = pack(
    model("Crate", "in-progress", [undefined, undefined, turn]),
    model("Barrel", "in-progress", [undefined]),
    model("Anvil", "in-progress", [turn]),
  );
  assert.deepEqual(
    unfinishedModels(after, turn).map((item) => item.id),
    ["Crate", "Anvil"],
  );
  assert.match(continuationMessage(unfinishedModels(after, turn)), /^\(Automatic follow-up/);
});

test("models another conversation revised during the turn are not this turn's to finish", () => {
  // One conversation reworks the Carts while another rebuilds the Blue Crystal.
  const after = pack(
    model("Cart", "ready", [turn]),
    model("Blue Crystal", "in-progress", [undefined, other, other]),
    model("Wand", "in-progress", [other]),
  );
  assert.deepEqual(unfinishedModels(after, turn), []);
  assert.deepEqual(
    unfinishedModels(after, other).map((item) => item.id),
    ["Blue Crystal", "Wand"],
  );
  // Imports and Claude Code name no turn, so they never start a follow-up.
  assert.deepEqual(
    unfinishedModels(pack(model("Blue Crystal", "in-progress", [undefined])), turn),
    [],
  );
});

test("ready models and review-only turns end normally", () => {
  assert.deepEqual(unfinishedModels(pack(model("Inn", "in-progress", [other])), turn), []);
  assert.deepEqual(unfinishedModels(pack(model("Inn", "ready", [other, turn])), turn), []);
});

test("a resume after a dropped connection is CatKit's message, not the user's", () => {
  assert.ok(isAutomaticMessage(resumeMessage));
  assert.ok(isAutomaticMessage(continuationMessage([])));
  assert.ok(!isAutomaticMessage("Continue"));
  // The next-message guess learns how the user writes, so CatKit's own turns are left out.
  assert.deepEqual(
    predictionTranscript([
      { role: "user", parts: [{ type: "text", text: resumeMessage }] },
      { role: "assistant", parts: [{ type: "text", text: "Carrying on with the roof." }] },
    ]),
    [{ role: "assistant", text: "Carrying on with the roof." }],
  );
});

test("a restart continuation names the cut-off calls and tells the agent to check first", () => {
  const text = restartContinuationMessage(
    ["blender_create_model", "generate_3d_model", "blender_create_model"],
    "2026-11-10T10:00:00.000Z",
  );
  assert.ok(isAutomaticMessage(text));
  assert.ok(text.startsWith(automaticRestartPrefix));
  assert.match(text, /blender_create_model, generate_3d_model\./);
  assert.match(text, /2026-11-10T10:00:00\.000Z/);
  assert.match(text, /Never repeat a paid generation/);
  assert.match(text, /collectTaskId/);
  assert.match(text, /say so instead of repeating it/);
  assert.match(restartContinuationMessage([]), /No call was waiting/);
});

test("at most three automatic continuations in five minutes", () => {
  const start = 1_000_000;
  assert.equal(continuationAllowed([], start), true);
  assert.equal(continuationAllowed([start, start + 1_000], start + 2_000), true);
  const three = [start, start + 60_000, start + 120_000];
  assert.equal(continuationAllowed(three, start + 130_000), false);
  // The oldest leaves the window: five minutes after it was sent.
  assert.equal(continuationAllowed(three, start + 5 * 60_000 - 1), false);
  assert.equal(continuationAllowed(three, start + 5 * 60_000), true);
  // A clock that moved back never counts a later entry against the cap.
  assert.equal(continuationAllowed([start + 10_000, start + 10_000, start + 10_000], start), true);
});

test("the follow-up names each unfinished model with its ID", () => {
  const text = continuationMessage([
    model("11111111-1111-4111-8111-111111111111", "in-progress", []),
    model("22222222-2222-4222-8222-222222222222", "in-progress", []),
  ]);
  assert.match(
    text,
    /^\(Automatic follow-up from CatKit\) 11111111-1111-4111-8111-111111111111 \(11111111-1111-4111-8111-111111111111\), 22222222-2222-4222-8222-222222222222 \(22222222-2222-4222-8222-222222222222\) are still in progress/,
  );
});

test("a resume checks for finished work and recovers paid tasks instead of repeating them", () => {
  assert.match(resumeMessage, /pack_context/);
  assert.match(resumeMessage, /collectTaskId/);
  assert.match(resumeMessage, /Never repeat a paid generation/);
  assert.match(resumeMessage, /say so/);
});
