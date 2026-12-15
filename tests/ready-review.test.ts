import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import editModel from "../agent/tools/edit_model.ts";
import reviewTool from "../agent/tools/review.ts";
import { rememberAgentRoles } from "../agent/lib/agent-roles.ts";
import { colourTextures, readyReviewer } from "../agent/lib/ready-review.ts";
import type { CheckFacts } from "../agent/lib/model-checks.ts";
import { rememberReviewRequest } from "../agent/lib/review-request.ts";
import { conductorModelLabel } from "../src/shared/models.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import {
  addModel,
  addModelReference,
  addReference,
  addRevision,
  createPack,
  getPack,
  updateModel,
} from "../src/main/store.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

/** Measurements of a sound model: the automatic checks pass and the reviewer runs. */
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

test("setting ready goes through an independent review", (t) =>
  contextStorage.run(new ContextContainer(), () => checkReadyReview(t)));

async function checkReadyReview(t: TestContext) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-ready-review-"));
  process.env.CATKIT_DATA_DIR = directory;
  const { measure, render, play, judge } = readyReviewer;
  // Never measure with a real Blender bridge: it may be the shared instance.
  readyReviewer.measure = async () => soundFacts;
  t.after(() => {
    Object.assign(readyReviewer, { measure, render, play, judge });
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const views: string[] = [];
  readyReviewer.render = async ({ view }) => {
    views.push(view ?? "perspective");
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
  let verdict = '{"verdict":"revise","defects":["The lid floats 3 cm above the rim."]}';
  const prompts: string[] = [];
  const systems: string[] = [];
  const reviewImages: string[][] = [];
  const reviewers: string[] = [];
  readyReviewer.judge = async ({ system, prompt, images, reviewer }) => {
    systems.push(system);
    prompts.push(prompt);
    reviewImages.push(images);
    reviewers.push(`${reviewer.model}:${reviewer.reasoning}`);
    return verdict;
  };

  const pack = createPack("Review");
  const model = addModel(pack.id, "Chest", "A small chest with a closed lid.");
  const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  addRevision(pack.id, model.id, glb, "blender", "Create");
  const edit = (status: "ready" | "in-progress") =>
    editModel.execute!({ packId: pack.id, modelId: model.id, status }, {} as never);

  rememberReviewRequest("Open the chest lid, keeping the hinges attached.");

  const rejected = (await edit("ready")) as {
    status: string;
    readyReview: {
      defects: string[];
      reviewer: string;
      revisionId: string;
      images: Array<{ path: string; label: string }>;
    };
    timingMs: { reviewRender: number; review: number };
  };
  assert.equal(rejected.status, "in-progress");
  assert.deepEqual(rejected.readyReview.defects, ["The lid floats 3 cm above the rim."]);
  // Without a choice in the message, Astra reviews at high effort.
  assert.deepEqual(reviewers, ["gpt-6.3-astra:high"]);
  assert.equal(rejected.readyReview.reviewer, conductorModelLabel("gpt-6.3-astra"));
  // The chat can show what the reviewer saw; the paths are not pack captures.
  const revisionId = rejected.readyReview.revisionId;
  assert.deepEqual(rejected.readyReview.images, [
    { path: `reviews/${model.id}/${revisionId}-ready-review.png`, label: "Review sheet" },
    { path: `reviews/${model.id}/${revisionId}-ready-contacts.png`, label: "Close-ups" },
  ]);
  for (const image of rejected.readyReview.images)
    assert.ok(fs.existsSync(path.join(directory, "packs", pack.id, image.path)));
  assert.deepEqual(getPack(pack.id).captures, []);
  assert.deepEqual(views, ["review", "contacts"]);
  assert.doesNotMatch(prompts[0]!, /expressions/);
  assert.deepEqual(Object.keys(rejected.timingMs), ["checks", "reviewRender", "review"]);
  assert.match(systems[0]!, /list every defect you find/);
  assert.match(prompts[0]!, /A small chest with a closed lid/);
  // A request without a model thread may cover several models.
  assert.match(
    prompts[0]!,
    /Latest user request, made in a conversation about the whole pack\.[^\n]*apply only what concerns "Chest"[^\n]*\nOpen the chest lid, keeping the hinges attached\./,
  );
  assert.match(systems[0]!, /latest request take precedence/);
  assert.deepEqual(reviewImages[0], ["AAAA", "AAAA"]);

  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1sAAAAASUVORK5CYII=";
  addModelReference(pack.id, model.id, "Chest construction", png, "image/png");
  addReference(pack.id, "Painted style", png, "image/png");
  verdict = '```json\n{"verdict":"ready","defects":[]}\n```';
  const accepted = (await edit("ready")) as { status: string };
  assert.equal(accepted.status, "ready");
  assert.deepEqual(reviewImages[1], [
    "AAAA",
    "AAAA",
    `data:image/png;base64,${png}`,
    `data:image/png;base64,${png}`,
  ]);
  assert.match(prompts[1]!, /Image 3: Model reference "Chest construction"/);
  assert.match(prompts[1]!, /Image 4: Pack style reference "Painted style"/);
  const withReferences = getPack(pack.id);
  assert.deepEqual(
    (
      accepted as unknown as { readyReview: { images: Array<{ path: string; label: string }> } }
    ).readyReview.images.slice(2),
    [
      {
        path: withReferences.models[0]!.references[0]!.path,
        label: "Reference: Chest construction",
      },
      { path: withReferences.references[0]!.path, label: "Reference: Painted style" },
    ],
  );

  // The approval stands while nothing it judged changes: setting ready again is instant.
  updateModel(pack.id, model.id, { status: "in-progress" });
  const judgedBefore = prompts.length;
  const instant = (await edit("ready")) as {
    status: string;
    readyReview: { verdict: string; carriedOver?: boolean; images: unknown[] };
  };
  assert.equal(instant.status, "ready");
  assert.equal(instant.readyReview.verdict, "ready");
  assert.equal(instant.readyReview.carriedOver, true);
  assert.deepEqual(instant.readyReview.images, []);
  assert.equal(prompts.length, judgedBefore, "no judge call for an unchanged approval");

  // A missing reference file drops that image and keeps the review.
  rememberReviewRequest("Keep the chest lid open, hinges attached.");
  updateModel(pack.id, model.id, { status: "in-progress" });
  const missing = getPack(pack.id).models[0]!.references[0]!.path;
  fs.rmSync(path.join(directory, "packs", pack.id, missing));
  const reviewed = (await edit("ready")) as { status: string; readyReview: { verdict: string } };
  assert.equal(reviewed.readyReview.verdict, "ready");
  assert.deepEqual(reviewImages[2], ["AAAA", "AAAA", `data:image/png;base64,${png}`]);
  assert.match(prompts[2]!, /Image 3: Pack style reference "Painted style"/);

  // An unavailable review keeps the model in progress and says why, unless the
  // user chose to mark it ready anyway.
  rememberReviewRequest("Open the chest lid wider.");
  updateModel(pack.id, model.id, { status: "in-progress" });
  readyReviewer.judge = async () => {
    throw new Error("Codex login unavailable");
  };
  type Unreviewed = {
    status: string;
    readyReview: { verdict: string; reason: string; defects: string[]; next?: string };
  };
  const kept = (await edit("ready")) as Unreviewed;
  assert.equal(kept.status, "in-progress");
  assert.equal(kept.readyReview.verdict, "unavailable");
  assert.equal(kept.readyReview.reason, "Codex login unavailable");
  assert.deepEqual(kept.readyReview.defects, []);
  assert.match(kept.readyReview.next!, /stays in progress/);
  const choose = (reviewUnavailable: string) => {
    const text = eveMessageBody("gpt-6-luna", "Finish the chest", [], {
      roles: { reviewUnavailable },
    }).message[0]!;
    if (text.type === "text") rememberAgentRoles(text.text);
  };
  choose("ready");
  const unreviewed = (await edit("ready")) as Unreviewed;
  assert.equal(unreviewed.status, "ready");
  assert.equal(unreviewed.readyReview.verdict, "unavailable");
  assert.equal(unreviewed.readyReview.next, undefined);
  choose("keep");

  // Skipping the reviewer marks a model ready once its checks pass, with no renders,
  // judge or saved review, and leaves blockouts unreviewed.
  const skip = (skipReview: boolean) => {
    const text = eveMessageBody("gpt-6-luna", "Finish the chest", [], {
      roles: { skipReview },
    }).message[0]!;
    if (text.type === "text") rememberAgentRoles(text.text);
  };
  skip(true);
  updateModel(pack.id, model.id, { status: "in-progress" });
  const rendered = views.length;
  const saved = getPack(pack.id).models[0]!.reviews?.length;
  type Skipped = {
    status: string;
    readyReview: { verdict: string; skipped?: true; reviewer: string; next?: string };
  };
  const fast = (await edit("ready")) as Skipped;
  assert.equal(fast.status, "ready");
  assert.equal(fast.readyReview.verdict, "ready");
  assert.equal(fast.readyReview.skipped, true);
  assert.equal(fast.readyReview.reviewer, "Review skipped");
  assert.equal(fast.readyReview.next, undefined);
  const roughly = (await editModel.execute!(
    { packId: pack.id, modelId: model.id, blockoutReview: true },
    {} as never,
  )) as { blockoutReview: { verdict: string; skipped?: true } };
  assert.equal(roughly.blockoutReview.verdict, "ready");
  assert.equal(roughly.blockoutReview.skipped, true);
  assert.equal(views.length, rendered);
  assert.equal(getPack(pack.id).models[0]!.reviews?.length, saved);
  skip(false);
  updateModel(pack.id, model.id, { status: "in-progress" });

  // Metadata edits skip review, but explicitly setting ready must review again:
  // the user may have changed the requirements since its last approval.
  const calls = views.length;
  await editModel.execute!({ packId: pack.id, modelId: model.id, tags: ["box"] }, {} as never);
  assert.equal(views.length, calls);
  rememberReviewRequest("Close the lid again without removing the hinges.");
  readyReviewer.judge = async ({ prompt }) => {
    assert.match(prompt, /about the whole pack[^\n]*\nClose the lid again/);
    return '{"verdict":"revise","defects":["The lid is still open."]}';
  };
  await edit("ready");
  assert.equal(views.length, calls + 2);
  assert.equal(getPack(pack.id).models[0]!.status, "in-progress");

  // A blockout review saves the plan first, renders only the sheet and keeps the status
  // and the selected revision.
  views.length = 0;
  updateModel(pack.id, model.id, { status: "in-progress" });
  readyReviewer.judge = async ({ system, prompt, images }) => {
    systems.push(system);
    prompts.push(prompt);
    reviewImages.push(images);
    return '{"verdict":"revise","defects":["The head is half the reference size."]}';
  };
  const blockout = (await editModel.execute!(
    {
      packId: pack.id,
      modelId: model.id,
      brief: "A small chest. Plan: lid and body modeled, straps painted; 200 triangles.",
      // Strict schemas send null for unused fields; it keeps the selected revision.
      selectedRevisionId: null,
      blockoutReview: true,
    },
    {} as never,
  )) as {
    status: string;
    blockoutReview: { verdict: string; next: string; images: Array<{ path: string }> };
  };
  assert.deepEqual(views, ["review"]);
  assert.match(blockout.blockoutReview.images[0]!.path, /-blockout-review\.png$/);
  assert.equal(blockout.status, "in-progress");
  assert.equal(blockout.blockoutReview.verdict, "revise");
  assert.match(blockout.blockoutReview.next, /continue to detailing/);
  assert.match(systems.at(-1)!, /rough blockout/);
  assert.match(prompts.at(-1)!, /Plan: lid and body modeled/);
  assert.deepEqual(reviewImages.at(-1)!.slice(0, 1), ["AAAA"]);
  await assert.rejects(
    async () =>
      editModel.execute!(
        { packId: pack.id, modelId: model.id, status: "ready", blockoutReview: true },
        {} as never,
      ),
    /separate edits/,
  );
}

test("a review reads only the references it sends, and only they key its verdict", (t) =>
  contextStorage.run(new ContextContainer(), () => checkReviewReferences(t)));

async function checkReviewReferences(t: TestContext) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-review-references-"));
  process.env.CATKIT_DATA_DIR = directory;
  const { measure, render, play, judge } = readyReviewer;
  const readFileSync = fs.readFileSync;
  readyReviewer.measure = async () => soundFacts;
  t.after(() => {
    Object.assign(readyReviewer, { measure, render, play, judge });
    fs.readFileSync = readFileSync;
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  readyReviewer.render = async () => ({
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
  });
  const sent: string[][] = [];
  readyReviewer.judge = async ({ images }) => {
    sent.push(images);
    return '{"verdict":"ready","defects":[]}';
  };
  const pack = createPack("References");
  const model = addModel(pack.id, "Chest", "A small chest.");
  addRevision(
    pack.id,
    model.id,
    fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url)),
    "blender",
    "Create",
  );
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1sAAAAASUVORK5CYII=";
  for (let index = 0; index < 20; index++)
    addReference(pack.id, `Concept ${index}`, png, "image/png");
  // Count reads of reference files: hashing and sending each.
  const referenceDir = `${path.sep}references${path.sep}`;
  let reads = 0;
  fs.readFileSync = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (String(file).includes(referenceDir)) reads++;
    return (readFileSync as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync;
  const edit = () =>
    editModel.execute!({ packId: pack.id, modelId: model.id, status: "ready" }, {} as never);
  rememberReviewRequest("Finish the chest.");
  assert.equal(((await edit()) as { status: string }).status, "ready");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.filter((image) => image.startsWith("data:image/png")).length, 4);
  // Four hashed for the key, four read to send: not all twenty, twice.
  assert.ok(reads <= 8, `read ${reads} reference files`);

  // A concept image added for something else leaves the verdict standing.
  addReference(pack.id, "Unrelated concept", png, "image/png");
  updateModel(pack.id, model.id, { status: "in-progress" });
  const again = (await edit()) as { status: string; readyReview: { carriedOver?: boolean } };
  assert.equal(again.status, "ready");
  assert.equal(again.readyReview.carriedOver, true);
  assert.equal(sent.length, 1, "no judge call for an unchanged model");
}

const face = {
  forehead: "clean",
  brow: "clean",
  hairline: "hidden: bald",
  eyes: "clean",
  nose: "clean",
  mouth: "clean",
  ears: "clean",
  neckSeam: "hidden: standalone head",
};

test("an animated model plays its clips in the viewport before it can be ready", (t) =>
  contextStorage.run(new ContextContainer(), () => checkClipReview(t)));

async function checkClipReview(t: TestContext) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-clip-review-"));
  process.env.CATKIT_DATA_DIR = directory;
  const { measure, render, play, judge } = readyReviewer;
  // Never measure with a real Blender bridge: it may be the shared instance.
  readyReviewer.measure = async () => soundFacts;
  t.after(() => {
    Object.assign(readyReviewer, { measure, render, play, judge });
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  readyReviewer.render = async () => ({
    report: {
      coordinateSystem: "Z-up",
      meshCount: 4,
      vertices: 32,
      triangles: 48,
      bounds: { min: [0, 0, 0], max: [0.4, 0.3, 0.9], size: [0.4, 0.3, 0.9] },
      objects: [],
      materials: [],
      warnings: [],
    },
    previewBase64: "SHEET",
  });
  const clip = (name: string, loop: boolean, defects: string[] = []) => ({
    name,
    seconds: 1,
    loop,
    tracks: 3,
    unboundTracks: [],
    move: 0.1,
    turn: 30,
    lowest: 0,
    defects,
  });
  const played: string[] = [];
  let clips = [clip("die", false), clip("hit", false), clip("walk", true)];
  readyReviewer.play = async (packId, modelId, revisionId) => {
    played.push(revisionId);
    return {
      packId,
      modelId,
      revisionId,
      clips,
      framesPerClip: 6,
      views: ["three-quarter", "side"],
      frameSize: 256,
      width: 1536,
      height: 768,
      base64: "FRAMES",
    };
  };
  const prompts: string[] = [];
  const images: string[][] = [];
  readyReviewer.judge = async (request) => {
    prompts.push(request.prompt);
    images.push(request.images);
    return JSON.stringify({ verdict: "ready", defects: [], face });
  };

  const pack = createPack("Critters");
  const model = addModel(pack.id, "Critter", "A box critter with walk, hit and die clips.");
  const glb = fs.readFileSync(new URL("../fixtures/jointed-critter.glb", import.meta.url));
  addRevision(pack.id, model.id, glb, "blender", "Clips");
  const revisionId = getPack(pack.id).models[0]!.selectedRevisionId!;
  const edit = () =>
    editModel.execute!(
      { packId: pack.id, modelId: model.id, status: "ready" },
      {} as never,
    ) as Promise<{
      status: string;
      readyReview: {
        verdict: string;
        defects: string[];
        clips?: unknown[];
        images: Array<{ label: string }>;
      };
      timingMs: Record<string, number>;
    }>;

  const accepted = await edit();
  assert.equal(accepted.status, "ready");
  assert.deepEqual(played, [revisionId]);
  assert.equal(accepted.readyReview.clips?.length, 3);
  assert.deepEqual(
    accepted.readyReview.images.map((image) => image.label),
    ["Review sheet", "Close-ups", "Portrait", "Clip playback"],
  );
  assert.deepEqual(Object.keys(accepted.timingMs), [
    "checks",
    "reviewRender",
    "playback",
    "review",
  ]);
  assert.deepEqual(images[0], ["SHEET", "SHEET", "SHEET", "FRAMES"]);
  assert.match(
    prompts[0]!,
    /Image 4: clips played in CatKit's viewport, two rows each \(front three-quarter, then side\), top to bottom: die \(plays once, 1\.00 s\), hit \(plays once, 1\.00 s\), walk \(loops, 1\.00 s\)\./,
  );

  // A defect the viewport measured keeps the model in progress, even if the reviewer misses it.
  rememberReviewRequest("Make the walk loop cleanly.");
  updateModel(pack.id, model.id, { status: "in-progress" });
  clips = [clip("walk", true, ["walk loops but ends 2.0 cm and 0° away from where it starts."])];
  const measured = await edit();
  assert.equal(measured.status, "in-progress");
  assert.deepEqual(measured.readyReview.defects, [
    "walk loops but ends 2.0 cm and 0° away from where it starts.",
  ]);

  // Without the viewport the review can't play the clips: it is unavailable, not a verdict
  // on the model, so it asks for no repairs and records nothing.
  rememberReviewRequest("Make the walk loop without drifting.");
  readyReviewer.play = async () => {
    throw new Error("The studio window did not answer. Try again.");
  };
  const judged = prompts.length;
  const recorded = getPack(pack.id).models[0]!.reviews?.length;
  const closed = (await edit()) as Awaited<ReturnType<typeof edit>> & {
    readyReview: { reason?: string; next?: string };
  };
  assert.equal(closed.status, "in-progress");
  assert.equal(closed.readyReview.verdict, "unavailable");
  assert.deepEqual(closed.readyReview.defects, []);
  assert.match(
    closed.readyReview.reason!,
    /could not play its clips in CatKit's viewport, so it judged nothing: The studio window did not answer/,
  );
  assert.match(closed.readyReview.next!, /clips must be played before it can be ready/);
  assert.doesNotMatch(closed.readyReview.next!, /Repair|Mark ready/);
  assert.equal(prompts.length, judged, "no review is spent on unplayed clips");
  assert.equal(getPack(pack.id).models[0]!.reviews?.length, recorded, "no verdict is recorded");

  // Even when the user lets an unavailable review mark models ready, unplayed clips can't be,
  // through edit_model or the review tool.
  const text = eveMessageBody("gpt-6-luna", "Finish the critter", [], {
    roles: { reviewUnavailable: "ready" },
  }).message[0]!;
  if (text.type === "text") rememberAgentRoles(text.text);
  rememberReviewRequest("Make the walk loop without any drift.");
  const unplayed = await edit();
  assert.equal(unplayed.readyReview.verdict, "unavailable");
  assert.equal(unplayed.status, "in-progress");
  const batch = (await reviewTool.execute!(
    { packId: pack.id, models: [model.id], scope: "The walk loop.", mode: "ready" },
    {} as never,
  )) as { reviews: Array<{ status?: string; verdict: string; unplayed?: true }> };
  assert.equal(batch.reviews[0]!.verdict, "unavailable");
  assert.equal(batch.reviews[0]!.unplayed, true);
  assert.equal(batch.reviews[0]!.status, "in-progress");
  assert.equal(getPack(pack.id).models[0]!.status, "in-progress");

  // A review that stops before playback, such as a failed render, can't mark it ready either.
  const realRender = readyReviewer.render;
  readyReviewer.render = async () => {
    throw new Error("Blender is busy.");
  };
  rememberReviewRequest("Make the walk loop with Blender busy.");
  const unrendered = await edit();
  readyReviewer.render = realRender;
  assert.equal(unrendered.readyReview.verdict, "unavailable");
  assert.equal(unrendered.status, "in-progress");
}

test("a model with expressions is reviewed with each one posed", (t) =>
  contextStorage.run(new ContextContainer(), () => checkExpressionReview(t)));

async function checkExpressionReview(t: TestContext) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-expression-review-"));
  process.env.CATKIT_DATA_DIR = directory;
  const { measure, render, play, judge } = readyReviewer;
  readyReviewer.measure = async () => soundFacts;
  t.after(() => {
    Object.assign(readyReviewer, { measure, render, play, judge });
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const views: string[] = [];
  readyReviewer.render = async ({ view }) => {
    views.push(view ?? "perspective");
    const panel = (name: string) => ({
      x: 0,
      y: 0,
      width: 512,
      height: 512,
      kind: "expression" as const,
      parts: [name],
      location: [0, 0, 0] as [number, number, number],
      camera: [0, 0, 1] as [number, number, number],
    });
    return {
      report: {
        coordinateSystem: "Z-up",
        meshCount: 1,
        vertices: 32,
        triangles: 48,
        bounds: { min: [0, 0, 0], max: [0.5, 0.5, 0.5], size: [0.5, 0.5, 0.5] },
        objects: [],
        materials: [],
        warnings: [],
      },
      previewBase64: (view ?? "").toUpperCase(),
      ...(view === "expressions"
        ? {
            contactLayout: {
              coordinateOrigin: "top-left" as const,
              imageSize: { width: 1536, height: 512 },
              panels: [panel("rest"), panel("blink"), panel("smile")],
            },
          }
        : {}),
    };
  };
  readyReviewer.play = async (packId, modelId, revisionId) => ({
    packId,
    modelId,
    revisionId,
    clips: [
      {
        name: "blink",
        seconds: 0.17,
        loop: false,
        tracks: 2,
        unboundTracks: [],
        move: 0,
        turn: 0,
        lowest: 0,
        expression: 1,
        defects: [],
      },
    ],
    framesPerClip: 6,
    views: ["three-quarter", "side"],
    frameSize: 256,
    width: 1536,
    height: 768,
    base64: "FRAMES",
  });
  const prompts: string[] = [];
  const images: string[][] = [];
  readyReviewer.judge = async (request) => {
    prompts.push(request.prompt);
    images.push(request.images);
    assert.match(request.system, /forehead, brow, hairline, eyes, nose, mouth, ears, neckSeam/);
    return JSON.stringify({ verdict: "ready", defects: [], face });
  };

  const pack = createPack("Faces");
  const model = addModel(pack.id, "Talking head", "A head that blinks and smiles.");
  const glb = fs.readFileSync(new URL("../fixtures/expressive-head.glb", import.meta.url));
  addRevision(pack.id, model.id, glb, "blender", "Expressions");
  const accepted = (await editModel.execute!(
    { packId: pack.id, modelId: model.id, status: "ready" },
    {} as never,
  )) as { status: string; readyReview: { images: Array<{ label: string; path: string }> } };

  assert.equal(accepted.status, "ready");
  assert.deepEqual(views, ["review", "contacts", "expressions", "portrait"]);
  assert.deepEqual(
    accepted.readyReview.images.map((image) => image.label),
    ["Review sheet", "Close-ups", "Expressions", "Portrait", "Clip playback"],
  );
  assert.equal(
    new Set(accepted.readyReview.images.map((image) => image.path)).size,
    5,
    "each image keeps its own file",
  );
  assert.deepEqual(images[0], ["REVIEW", "CONTACTS", "EXPRESSIONS", "PORTRAIT", "FRAMES"]);
  assert.match(
    prompts[0]!,
    /Image 3: expressions from one camera on where they move, left to right, top to bottom: rest, blink, smile\./,
  );
  assert.match(prompts[0]!, /Image 4: portrait/);
  assert.match(prompts[0]!, /Image 5: clips played in CatKit's viewport/);
  assert.deepEqual(getPack(pack.id).models[0]!.reviews?.at(-1)?.face, face);
  const edit = async () =>
    (await editModel.execute!(
      { packId: pack.id, modelId: model.id, status: "ready" },
      {} as never,
    )) as {
      status: string;
      readyReview: {
        face?: typeof face;
        carriedOver?: boolean;
        incompleteFace?: boolean;
        verdict: string;
        defects: string[];
      };
    };
  const cached = await edit();
  assert.equal(cached.readyReview.carriedOver, true);
  assert.deepEqual(cached.readyReview.face, face);
  assert.equal(prompts.length, 1);

  const text = eveMessageBody("gpt-6.3-astra", "Inspect the face", [], {
    roles: { reviewUnavailable: "ready" },
  }).message[0]!;
  if (text.type === "text") rememberAgentRoles(text.text);
  rememberReviewRequest("Check the new brow.");
  let followUp: string | undefined;
  readyReviewer.judge = async (request) => {
    const reply = JSON.stringify({ verdict: "ready", face: { ...face, forehead: undefined } });
    followUp = request.followUp?.(reply);
    return reply;
  };
  const incomplete = await edit();
  assert.match(followUp!, /Incomplete face findings for Talking head/);
  assert.equal(incomplete.status, "in-progress");
  assert.equal(incomplete.readyReview.incompleteFace, true);
  assert.equal(incomplete.readyReview.verdict, "unavailable");
  assert.equal(getPack(pack.id).models[0]!.reviews?.length, 1);

  readyReviewer.judge = async () =>
    JSON.stringify({
      verdict: "ready",
      defects: [],
      face: { ...face, forehead: "defect: mirrored brow above the left eye" },
    });
  const rejected = await edit();
  assert.equal(rejected.status, "in-progress");
  assert.equal(rejected.readyReview.verdict, "revise");
  assert.deepEqual(rejected.readyReview.defects, ["forehead: mirrored brow above the left eye"]);

  rememberReviewRequest("Verify the hairline.");
  readyReviewer.judge = async () =>
    JSON.stringify({
      verdict: "revise",
      defects: ["hair pokes through the hat", "open cuff"],
      face: { ...face, hairline: "defect: hair pokes through the hat" },
    });
  const duplicate = await edit();
  assert.deepEqual(duplicate.readyReview.defects, [
    "hairline: hair pokes through the hat",
    "open cuff",
  ]);
}

test("PS1 reviews see each colour texture's size and filtering", () => {
  // A minimal GLB: two materials, a 64×32 point-sampled PNG and a 128×128 filtered one.
  const ihdr = (width: number, height: number) => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(png.buffer).setUint32(16, width);
    new DataView(png.buffer).setUint32(20, height);
    return png;
  };
  const binary = new Uint8Array([...ihdr(64, 32), ...ihdr(128, 128)]);
  const json = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ byteLength: binary.length }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 24 },
        { buffer: 0, byteOffset: 24, byteLength: 24 },
      ],
      images: [
        { bufferView: 0, mimeType: "image/png" },
        { bufferView: 1, mimeType: "image/png" },
      ],
      samplers: [{ magFilter: 9728 }, { magFilter: 9729 }],
      textures: [
        { source: 0, sampler: 0 },
        { source: 1, sampler: 1 },
      ],
      materials: [
        { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
        { pbrMetallicRoughness: { baseColorTexture: { index: 1 } } },
        { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
      ],
    }),
  );
  const padded = new Uint8Array(Math.ceil(json.length / 4) * 4).fill(0x20);
  padded.set(json);
  const glb = new Uint8Array(12 + 8 + padded.length + 8 + binary.length);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, glb.length, true);
  view.setUint32(12, padded.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  glb.set(padded, 20);
  view.setUint32(20 + padded.length, binary.length, true);
  view.setUint32(24 + padded.length, 0x004e4942, true);
  glb.set(binary, 28 + padded.length);
  assert.deepEqual(colourTextures(glb), ["64×32 point-sampled", "128×128 filtered"]);
  assert.deepEqual(colourTextures(new Uint8Array(4)), []);
});
