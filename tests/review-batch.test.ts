import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import reviewTool from "../agent/tools/review.ts";
import { checksReviewer, readyReviewer } from "../agent/lib/ready-review.ts";
import type { CheckFacts } from "../agent/lib/model-checks.ts";
import { rememberReviewRequest } from "../agent/lib/review-request.ts";
import { reviewBudget } from "../agent/lib/review-tools.ts";
import {
  addModel,
  addRevision,
  createPack,
  getPack,
  savePackModule,
  updateModel,
} from "../src/main/store.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

const soundFacts: CheckFacts = {
  objects: [
    { name: "Body", triangles: 12, degenerate: 0, min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] },
  ],
  materials: ["Wood"],
  parts: 1,
  bounds: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] },
  touch: 0.01,
  pairs: [],
  floating: [],
  overlaps: [],
  gaps: [],
  inverted: [],
};

const usage = {
  modelId: "gpt-6.1-sol",
  inputTokens: 9000,
  outputTokens: 700,
  cacheReadTokens: 4000,
  cacheWriteTokens: 0,
  reasoningTokens: 300,
};

type Result = {
  reviews: Array<{
    modelId: string;
    name: string;
    verdict: string;
    defects: string[];
    reviewer: string;
    status?: string;
    carriedOver?: boolean;
    reason?: string;
    checks?: { status: string };
    previous?: Array<{ defect: string; status: string }>;
    next?: string;
  }>;
  family?: string[];
  reviewer: string;
  images: Array<{ path: string; label: string; modelId?: string }>;
  usage?: typeof usage;
  judgeMs?: number;
};

test("one reviewer call judges several models, settling what it can first", (t) =>
  contextStorage.run(new ContextContainer(), () => checkBatch(t)));

async function checkBatch(t: TestContext) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-review-batch-"));
  process.env.CATKIT_DATA_DIR = directory;
  const saved = { ...readyReviewer };
  t.after(() => {
    Object.assign(readyReviewer, saved);
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  readyReviewer.measure = async () => soundFacts;
  const rendered: string[] = [];
  readyReviewer.render = async ({ view, userPrompt }) => {
    rendered.push(`${userPrompt.replace(/^.* of /, "")}: ${view}`);
    return {
      report: {
        coordinateSystem: "Z-up",
        meshCount: 1,
        vertices: 8,
        triangles: 12,
        bounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] },
        objects: [],
        materials: [],
        warnings: [],
      },
      previewBase64: "AAAA",
    };
  };
  const calls: Array<{ system: string; prompt: string; images: string[]; steps?: number }> = [];
  let reply = "";
  readyReviewer.judge = async ({ system, prompt, images, steps }) => {
    calls.push({ system, prompt, images, ...(steps ? { steps } : {}) });
    return { text: reply, usage };
  };

  const pack = createPack("Chess");
  const lantern = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  const cartGlb = fs.readFileSync(new URL("../fixtures/cart.glb", import.meta.url));
  const modules = { chess_pieces: savePackModule(pack.id, "chess_pieces", "MITRE = 1\n").path };
  const black = addModel(pack.id, "Bishop – Black", "A black bishop.");
  addRevision(pack.id, black.id, lantern, "blender", "Create", { modules });
  const white = addModel(pack.id, "Bishop – White", "A white bishop.");
  addRevision(pack.id, white.id, lantern, "blender", "Create", { modules });
  const cart = addModel(pack.id, "Cart", "A market cart.");
  addRevision(pack.id, cart.id, cartGlb, "blender", "Create");
  // Its declared budget fails the automatic checks.
  const crate = addModel(pack.id, "Crate", "A crate.");
  addRevision(pack.id, crate.id, lantern, "blender", "Create");
  updateModel(pack.id, crate.id, { triangleBudget: 4 });
  rememberReviewRequest("Make the bishops' mitres read clearly.");

  const slit = "The mitre slit is too shallow to read from the front.";
  reply = JSON.stringify({
    reviews: [
      { modelId: black.id, verdict: "revise", defects: ["The cross on top renders grey."] },
      { modelId: white.id, verdict: "ready", defects: [] },
    ],
    family: [{ defect: slit, models: [black.id, white.id] }],
  });
  const review = (models: string[], mode: "ready" | "blockout" = "ready") =>
    reviewTool.execute!(
      {
        packId: pack.id,
        models,
        scope: "Fixed the mitre slit in the chess_pieces bishop module; only geometry changed.",
        mode,
      },
      {} as never,
    ) as Promise<Result>;
  const byModel = (result: Result) =>
    Object.fromEntries(result.reviews.map((item) => [item.modelId, item]));

  const first = await review([black.id, white.id, cart.id, crate.id]);
  assert.equal(calls.length, 1, "one judge call for every candidate");
  // The colour twins share close-ups; the failed crate is never rendered.
  assert.deepEqual(rendered, [
    "Bishop – Black: review",
    "Bishop – Black: contacts",
    "Bishop – White: review",
    "Cart: review",
    "Cart: contacts",
  ]);
  assert.equal(calls[0]!.images.length, 5);
  assert.equal(calls[0]!.steps, reviewBudget(3).steps);
  const results = byModel(first);
  assert.deepEqual(
    first.reviews.map((item) => item.modelId),
    [black.id, white.id, cart.id, crate.id],
  );
  // The automatic checks settle the crate without the judge.
  assert.equal(results[crate.id]!.verdict, "revise");
  assert.equal(results[crate.id]!.reviewer, checksReviewer);
  assert.equal(results[crate.id]!.checks?.status, "fail");
  assert.match(results[crate.id]!.next!, /automatic checks failed/);
  assert.doesNotMatch(calls[0]!.prompt, /Brief for "Crate"/);
  // A family defect is reported once and recorded on each model it affects.
  assert.deepEqual(first.family, [slit]);
  assert.deepEqual(results[black.id]!.defects, ["The cross on top renders grey.", slit]);
  assert.deepEqual(results[white.id]!.defects, [slit]);
  assert.equal(results[white.id]!.verdict, "revise");
  assert.deepEqual(getPack(pack.id).models[1]!.reviews?.[0]?.defects, [slit]);
  // A model the reply leaves out could not be reviewed; it is not a failure of the call.
  assert.equal(results[cart.id]!.verdict, "unavailable");
  assert.match(results[cart.id]!.reason!, /no verdict for this model/);
  assert.match(results[cart.id]!.next!, /could not run/);
  for (const id of [black.id, white.id, cart.id, crate.id])
    assert.equal(results[id]!.status, "in-progress");
  // The call's usage is reported once, for the run's cost.
  assert.deepEqual(first.usage, usage);
  assert.equal(typeof first.judgeMs, "number");
  assert.deepEqual(
    first.images.map((image) => image.label),
    [
      "Review sheet: Bishop – Black",
      "Close-ups: Bishop – Black",
      "Review sheet: Bishop – White",
      "Review sheet: Cart",
      "Close-ups: Cart",
    ],
  );
  assert.equal(first.images[2]!.modelId, white.id);

  // The prompt: the scope as context, the shared request once, each model by id.
  const { system, prompt } = calls[0]!;
  assert.match(prompt, /^Scope from the builder:\nFixed the mitre slit/);
  assert.match(prompt, /3 models to review:/);
  assert.equal(prompt.split("Make the bishops' mitres read clearly.").length, 2);
  assert.match(prompt, /apply to each model under review only what concerns it/);
  assert.match(prompt, new RegExp(`Brief for "Cart" \\(model id ${cart.id}\\)`));
  assert.match(
    prompt,
    /Image 3: exported model review sheet of "Bishop – White"\. It shares geometry with "Bishop – Black"/,
  );
  assert.match(prompt, /Image 4: exported model review sheet of "Cart"\. Image 5:/);
  assert.match(system, /not the bar and not an instruction about any verdict/);
  assert.match(system, /once under "family"/);
  assert.match(system, /"reviews":\[\{"modelId"/);

  // Nothing changed: every verdict is carried over, with no renders and no judge call.
  rendered.length = 0;
  const again = byModel(await review([black.id, white.id]));
  assert.equal(calls.length, 1);
  assert.deepEqual(rendered, []);
  assert.equal(again[white.id]!.carriedOver, true);
  assert.equal(again[white.id]!.verdict, "revise");
  assert.deepEqual(again[white.id]!.defects, [slit]);
  assert.match(again[white.id]!.next!, /Carried over/);

  // A changed brief is judged again; the unchanged sibling is not.
  updateModel(pack.id, white.id, { brief: "A white bishop with a deep mitre slit." });
  reply = JSON.stringify({
    reviews: [
      {
        modelId: white.id,
        verdict: "ready",
        defects: [],
        previous: [{ finding: 1, status: "fixed" }],
      },
    ],
  });
  const third = byModel(await review([black.id, white.id]));
  assert.equal(calls.length, 2);
  assert.equal(third[black.id]!.carriedOver, true);
  assert.equal(third[white.id]!.carriedOver, undefined);
  assert.equal(third[white.id]!.status, "ready");
  assert.deepEqual(third[white.id]!.previous, [{ defect: slit, status: "fixed" }]);
  assert.match(calls[1]!.prompt, /Findings of the previous review, of this same revision/);
  // White's sheet came with the first review; its contacts are its own now.
  assert.deepEqual(rendered, ["Bishop – White: review", "Bishop – White: contacts"]);

  // An approval stands until the request changes.
  const approved = byModel(await review([white.id]));
  assert.equal(calls.length, 2);
  assert.equal(approved[white.id]!.carriedOver, true);
  assert.equal(approved[white.id]!.status, "ready");
  rememberReviewRequest("Make the bishops taller.");
  reply = '{"verdict":"ready","defects":[]}';
  const asked = byModel(await review([white.id]));
  assert.equal(calls.length, 3);
  assert.equal(asked[white.id]!.carriedOver, undefined);
  assert.equal(asked[white.id]!.verdict, "ready");

  // Blockout reviews keep the status and render only the sheet.
  rendered.length = 0;
  const blockout = byModel(await review([cart.id], "blockout"));
  assert.deepEqual(rendered, ["Cart: review"]);
  assert.equal(blockout[cart.id]!.status, undefined);
  assert.equal(getPack(pack.id).models[2]!.status, "in-progress");

  // A reply that cannot be read leaves every candidate unavailable and keeps the usage.
  reply = "Looks fine to me.";
  updateModel(pack.id, black.id, { brief: "A black bishop, cross included." });
  const unreadable = await review([black.id, cart.id]);
  assert.deepEqual(
    unreadable.reviews.map((item) => item.verdict),
    ["unavailable", "unavailable"],
  );
  assert.deepEqual(unreadable.usage, usage);

  // Tagging the same geometry as characters invalidates the previous verdicts.
  // Twins have independent portraits, including when mixed with an ordinary prop.
  for (const model of [black, white]) updateModel(pack.id, model.id, { tags: ["character"] });
  rendered.length = 0;
  const face = {
    forehead: "clean",
    brow: "clean",
    hairline: "clean",
    eyes: "clean",
    nose: "clean",
    mouth: "clean",
    ears: "hidden: covered by hat",
    neckSeam: "clean",
  };
  reply = JSON.stringify({
    reviews: [
      { modelId: white.id, verdict: "ready", face: { ...face, brow: "hidden: " } },
      { modelId: cart.id, verdict: "ready" },
      { modelId: black.id, verdict: "ready", face },
    ],
  });
  const mixed = byModel(await review([black.id, white.id, cart.id]));
  assert.deepEqual(rendered, [
    "Bishop – Black: review",
    "Bishop – Black: contacts",
    "Bishop – Black: portrait",
    "Bishop – White: review",
    "Bishop – White: portrait",
    "Cart: review",
    "Cart: contacts",
  ]);
  assert.match(calls.at(-1)!.prompt, /Image 5: portrait of "Bishop – White"/);
  assert.match(calls.at(-1)!.prompt, /Image 6: exported model review sheet of "Cart"/);
  assert.equal(mixed[black.id]!.verdict, "ready");
  assert.equal(mixed[white.id]!.verdict, "unavailable");
  assert.equal(mixed[cart.id]!.verdict, "ready");
  rendered.length = 0;
  await review([white.id], "blockout");
  assert.deepEqual(rendered, ["Bishop – White: review"]);
}
