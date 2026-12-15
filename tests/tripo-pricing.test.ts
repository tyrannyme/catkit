import assert from "node:assert/strict";
import { test } from "node:test";
import {
  creditsToUsd,
  estimateGenerationCredits,
  estimateProcessCredits,
  estimateToolCredits,
  formatCredits,
  readTripoBalance,
  tripoProvenanceSummary,
  tripoSpendCheck,
} from "../src/shared/tripo.ts";
import { generationCost } from "../src/renderer/eve-chat-state.ts";
import { spendSegments } from "../src/renderer/usage-chart.ts";
import type { ThreadSpend } from "../src/shared/chat-threads.ts";

const plan = {
  source: "text",
  model: "v3.1-20260211",
  texture: true,
  textureQuality: "standard",
  detailedGeometry: false,
  quad: false,
  smartLowPoly: false,
  generateParts: false,
} as const;

test("generation prices follow Tripo's pricing page", () => {
  // developers.tripo3d.ai/en/pricing: text 10/20, image and multiview 20/30.
  assert.equal(estimateGenerationCredits({ ...plan, texture: false }), 10);
  assert.equal(estimateGenerationCredits(plan), 20);
  assert.equal(estimateGenerationCredits({ ...plan, source: "image", texture: false }), 20);
  assert.equal(estimateGenerationCredits({ ...plan, source: "image" }), 30);
  assert.equal(estimateGenerationCredits({ ...plan, source: "multiview" }), 30);
  // Add-ons stack: HD texture +10, 8K +20, HD geometry +20, smart low-poly +10.
  assert.equal(
    estimateGenerationCredits({ ...plan, source: "image", textureQuality: "detailed" }),
    40,
  );
  assert.equal(
    estimateGenerationCredits({ ...plan, source: "image", textureQuality: "extreme" }),
    50,
  );
  assert.equal(
    estimateGenerationCredits({
      ...plan,
      source: "image",
      detailedGeometry: true,
      smartLowPoly: true,
    }),
    60,
  );
  // P series: 100 bare, 110/120/130 textured (changelog, 2026-08).
  assert.equal(estimateGenerationCredits({ ...plan, model: "P2-20260801", texture: false }), 100);
  assert.equal(estimateGenerationCredits({ ...plan, model: "P2-20260801" }), 110);
  assert.equal(
    estimateGenerationCredits({ ...plan, model: "P1-20260311", textureQuality: "extreme" }),
    130,
  );
});

test("processing prices follow the pricing page", () => {
  assert.equal(estimateProcessCredits({ operation: "texture", textureQuality: "standard" }), 10);
  assert.equal(estimateProcessCredits({ operation: "texture", textureQuality: "detailed" }), 20);
  assert.equal(estimateProcessCredits({ operation: "texture", textureQuality: "extreme" }), 30);
  assert.equal(estimateProcessCredits({ operation: "convert", advanced: false }), 5);
  assert.equal(estimateProcessCredits({ operation: "convert", advanced: true }), 10);
  assert.equal(
    estimateProcessCredits({ operation: "retopology", algorithm: "v3.0", quad: false }),
    35,
  );
  assert.equal(
    estimateProcessCredits({ operation: "retopology", algorithm: "v3.0", quad: true }),
    40,
  );
  assert.equal(estimateProcessCredits({ operation: "rig", animations: 0 }), 25);
  assert.equal(estimateProcessCredits({ operation: "rig", animations: 3 }), 55);
});

test("the approval card and MCP prompt price a call from its input", () => {
  assert.equal(
    estimateToolCredits("generate_3d_model", {
      source: "text",
      prompt: "x",
      model: "v3.1-20260211",
    }),
    20,
  );
  assert.equal(
    estimateToolCredits("generate_3d_model", {
      source: "multiview",
      model: "P2-20260801",
      textureQuality: "detailed",
    }),
    120,
  );
  assert.equal(
    estimateToolCredits("generate_3d_model", {
      source: "image",
      texture: false,
      model: "v3.1-20260211",
    }),
    20,
  );
  assert.equal(estimateToolCredits("generate_3d_model", { collectTaskId: "abc" }), 0);
  assert.equal(
    estimateToolCredits("generate_3d_model", {}),
    null,
    "an unpriced call isn't guessed",
  );
  assert.equal(
    estimateToolCredits("process_3d_model", { operation: "texture", textureQuality: "extreme" }),
    30,
  );
  assert.equal(estimateToolCredits("process_3d_model", { operation: "convert" }), 5);
  assert.equal(
    estimateToolCredits("process_3d_model", { operation: "convert", pivotToCenterBottom: true }),
    10,
  );
  assert.equal(
    estimateToolCredits("process_3d_model", { operation: "retopology", topology: "quad" }),
    40,
  );
  assert.equal(
    estimateToolCredits("process_3d_model", { operation: "rig", animations: ["preset:walk"] }),
    35,
  );
  assert.equal(estimateToolCredits("generate_reference_image", {}), null);
  assert.equal(creditsToUsd(35), 0.35);
  assert.equal(formatCredits(1), "1 credit");
  assert.equal(formatCredits(12.5), "12.50 credits");
});

test("provenance reads as one line for the version panel", () => {
  assert.equal(
    tripoProvenanceSummary({
      taskId: "1a2b3c4d-0000-4000-8000-000000000000",
      type: "image_to_model",
      modelVersion: "v3.1-20260211",
      inputs: {},
      credits: 30,
      usd: 0.3,
      createdAt: "2026-10-30T00:00:00Z",
    }),
    "Tripo · Image to 3D · v3.1-20260211 · 30 credits ($0.30) · task 1a2b3c4d",
  );
});

test("a finished Tripo call reports its cost to the thread, apart from concept images", () => {
  // A settled call names only its ID; its request named the tool.
  const result = (toolName: string, output: Record<string, unknown>) =>
    [
      { type: "call.settled", data: { callId: "call", outcome: "completed", output } },
      { name: toolName },
    ] as const;
  assert.deepEqual(generationCost(...result("generate_3d_model", { costUsd: 0.3, credits: 30 })), {
    callId: "call",
    costUsd: 0.3,
    kind: "model3d",
    credits: 30,
  });
  assert.deepEqual(generationCost(...result("process_3d_model", { costUsd: 0.1 })), {
    callId: "call",
    costUsd: 0.1,
    kind: "model3d",
    credits: undefined,
  });
  assert.deepEqual(generationCost(...result("generate_reference_image", { costUsd: 0.02 })), {
    callId: "call",
    costUsd: 0.02,
    kind: "image",
    credits: undefined,
  });
  assert.equal(generationCost(...result("generate_3d_model", { alreadySaved: true })), undefined);
  assert.equal(generationCost(...result("blender_create_model", { costUsd: 1 })), undefined);
  assert.equal(generationCost({ type: "turn.settled" }, undefined), undefined);
});

test("the usage chart gives Tripo its own segment after concept images", () => {
  const spend = {
    models: {},
    images: { count: 1, usd: 0.02, callIds: [] },
    models3d: { count: 2, usd: 0.5, credits: 50, callIds: [] },
  } as unknown as ThreadSpend;
  assert.deepEqual(
    spendSegments(spend).map(({ key, label, usd }) => ({ key, label, usd })),
    [
      { key: "images", label: "Concept images", usd: 0.02 },
      { key: "models3d", label: "3D models (Tripo)", usd: 0.5 },
    ],
  );
});

test("the balance reads Tripo's numbers, including numeric strings, and rejects anything else", () => {
  assert.deepEqual(readTripoBalance({ balance: 1240, frozen: 30 }), { balance: 1240, frozen: 30 });
  assert.deepEqual(readTripoBalance({ balance: "12.5" }), { balance: 12.5, frozen: 0 });
  assert.equal(readTripoBalance({ frozen: 30 }), undefined);
  assert.equal(readTripoBalance({ balance: "lots" }), undefined);
  assert.equal(readTripoBalance(null), undefined);
});

test("approval shows what a task leaves and stops a task the balance can't cover", () => {
  const wallet = { balance: 40, frozen: 0 };
  assert.deepEqual(tripoSpendCheck(wallet, 30), { after: 10, short: false });
  assert.deepEqual(tripoSpendCheck(wallet, 40), { after: 0, short: false });
  assert.deepEqual(tripoSpendCheck(wallet, 41), { after: -1, short: true });
  // An unpriced call still goes to Tripo, which refuses it if the balance is short.
  assert.deepEqual(tripoSpendCheck(wallet, null), { after: null, short: false });
});
