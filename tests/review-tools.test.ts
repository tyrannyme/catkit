import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import editModel from "../agent/tools/edit_model.ts";
import { moveToolImagesToUserMessages } from "../agent/lib/opencode-go.ts";
import { readyReviewer } from "../agent/lib/ready-review.ts";
import type { CheckFacts } from "../agent/lib/model-checks.ts";
import {
  rememberReviewRequest,
  requestMentions,
  reviewPackReferences,
} from "../agent/lib/review-request.ts";
import { packIndex, reviewImageCap, reviewSteps, styleContext } from "../agent/lib/review-tools.ts";
import { parseGlb } from "../src/shared/glb.ts";
import { glb } from "./glb-builder.ts";
import {
  addFixture,
  addModel,
  addModelReference,
  addReference,
  addRevision,
  createPack,
  getPack,
  savePackModule,
  saveReviewImage,
  updateModel,
  updatePack,
} from "../src/main/store.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

type CallOptions = Parameters<MockLanguageModelV4["doStream"]>[0];
type StreamPart =
  Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P>
    ? P
    : never;

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1sAAAAASUVORK5CYII=";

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
  inputTokens: { total: 100, noCache: 80, cacheRead: 20, cacheWrite: 0 },
  outputTokens: { total: 10, text: 6, reasoning: 4 },
};

/** One scripted model turn: tool calls, or the final text. */
function turn(reply: string | Array<{ name: string; input: object }>) {
  const parts: StreamPart[] =
    typeof reply === "string"
      ? [
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: reply },
          { type: "text-end", id: "t" },
        ]
      : reply.map(({ name, input }, index) => ({
          type: "tool-call",
          toolCallId: `call-${Math.random().toString(36).slice(2)}-${index}`,
          toolName: name,
          input: JSON.stringify(input),
        }));
  return {
    stream: simulateReadableStream<StreamPart>({
      chunks: [
        { type: "stream-start", warnings: [] },
        ...parts,
        {
          type: "finish",
          finishReason: {
            unified: typeof reply === "string" ? "stop" : "tool-calls",
            raw: undefined,
          },
          usage,
        },
      ],
    }),
  };
}

/** A judge model that plays its turns in order, whatever it is shown. */
function scripted(turns: Array<Parameters<typeof turn>[0]>) {
  let next = 0;
  return new MockLanguageModelV4({
    doStream: async () => turn(turns[next++] ?? '{"verdict":"ready","defects":[]}'),
  });
}

const textOf = (call: CallOptions) => JSON.stringify(call.prompt);

test("the reviewer opens the models and references it needs, within its caps", (t) =>
  contextStorage.run(new ContextContainer(), () => checkToolLoop(t)));

async function checkToolLoop(t: TestContext) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-review-tools-"));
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
      previewBase64: png,
    };
  };

  const pack = createPack("Chess");
  const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  const modules = { chess_pieces: savePackModule(pack.id, "chess_pieces", "KNIGHT = 1\n").path };
  const version = modules.chess_pieces.slice(-15, -3);
  const black = addModel(pack.id, "Chess Set – Black", "A black chess set.");
  addRevision(pack.id, black.id, glb, "blender", "Create", { modules });
  updateModel(pack.id, black.id, { status: "ready" });
  const blackRevision = getPack(pack.id).models[0]!.selectedRevisionId!;
  // Black's own ready review saved its sheet; opening it must not render again.
  const blackSheet = saveReviewImage(pack.id, black.id, blackRevision, "ready", "review", png);
  addModelReference(pack.id, black.id, "Knight sketch", png, "image/png");
  const lantern = addModel(pack.id, "Street Lantern", "A lantern for scale.");
  addRevision(pack.id, lantern.id, glb, "blender", "Create");
  addModel(pack.id, "Chess Set – Gold", "Planned.");
  addReference(pack.id, "Moodboard", png, "image/png");
  const neon = addModel(pack.id, "Chess Set – Neon", "A neon chess set.");
  addRevision(pack.id, neon.id, glb, "blender", "Create", { modules });
  const ids = getPack(pack.id);
  const sketch = ids.models[0]!.references[0]!;
  const moodboard = ids.references[0]!;

  rememberReviewRequest(
    "Make the knight match @{Chess Set – Black}, glow like @{pack reference: Moodboard} and follow @{model reference: Knight sketch}; keep it beside the street lantern.",
  );
  const view = (modelId: string, view?: string) => ({
    name: "view_model",
    input: { modelId, view: view ?? null },
  });
  const verdict = JSON.stringify({
    verdict: "revise",
    defects: ["The knight's head is shorter than Black's, the same shared geometry."],
  });
  const model = scripted([
    [
      view(black.id),
      view("street lantern"),
      { name: "view_reference", input: { referenceId: sketch.id } },
    ],
    [
      view(lantern.id),
      view(neon.id),
      view(neon.id, "front"),
      view("Queen"),
      { name: "view_reference", input: { referenceId: moodboard.id } },
    ],
    [view(black.id, "side"), view(black.id, "top"), view(black.id, "back")],
    verdict,
  ]);
  readyReviewer.model = () => ({ model });
  const edit = () =>
    editModel.execute!(
      { packId: pack.id, modelId: neon.id, status: "ready" },
      {} as never,
    ) as Promise<{
      status: string;
      readyReview: {
        verdict: string;
        defects: string[];
        images: Array<{ path: string; label: string }>;
        consulted: Array<{ kind: string; id: string; name: string; view?: string; path?: string }>;
        usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
      };
    }>;

  const reviewed = await edit();
  assert.equal(reviewed.status, "in-progress");
  assert.deepEqual(reviewed.readyReview.defects, [
    "The knight's head is shorter than Black's, the same shared geometry.",
  ]);
  assert.equal(model.doStreamCalls.length, 4);
  // Usage is the sum over every step of the loop.
  assert.equal(reviewed.readyReview.usage.inputTokens, 400);
  assert.equal(reviewed.readyReview.usage.outputTokens, 40);
  assert.equal(reviewed.readyReview.usage.cacheReadTokens, 80);

  // The seed: the candidate's renders and up-front references, the pack index and
  // what the request names; no other model's pixels.
  const seed = model.doStreamCalls[0]!;
  const system = seed.prompt[0]!;
  assert.equal(system.role, "system");
  assert.match(String(system.content), /not the quality bar/);
  assert.match(String(system.content), /in-progress and planned models never set the standard/);
  assert.match(String(system.content), /same geometry gets the same verdict/);
  const user = seed.prompt[1]!;
  assert.equal(user.role, "user");
  assert.equal(
    Array.isArray(user.content) && user.content.filter((part) => part.type === "file").length,
    3,
    "sheet, close-ups and the pack reference",
  );
  const prompt = textOf(seed);
  assert.match(
    prompt,
    new RegExp(
      `- \\\\"Chess Set – Black\\\\" \\(${black.id}\\): ready \\(approved\\); family \\\\"chess set\\\\"; imports chess_pieces@${version}; \\d+ triangles; [\\d.]+ wide × [\\d.]+ tall × [\\d.]+ deep m; references \\\\"Knight sketch\\\\" \\(${sketch.id}\\)`,
    ),
  );
  assert.match(prompt, /Chess Set – Gold[^\n]*planned; nothing built yet/);
  assert.match(prompt, /Chess Set – Neon\\" \([0-9a-f-]+\): under review/);
  assert.match(prompt, new RegExp(`Pack references: \\\\"Moodboard\\\\" \\(${moodboard.id}\\)`));
  assert.match(
    prompt,
    new RegExp(
      `names: model \\\\"Chess Set – Black\\\\" \\(${black.id}\\), reference \\\\"Moodboard\\\\" \\(image 3 above\\), reference \\\\"Knight sketch\\\\" \\(${sketch.id}\\), model \\\\"Street Lantern\\\\" \\(${lantern.id}\\)`,
    ),
  );
  assert.equal(seed.toolChoice?.type, "auto");
  assert.deepEqual(seed.tools?.map((item) => item.name).sort(), ["view_model", "view_reference"]);

  // Cached sheets are reused; only views no review rendered before go to Blender.
  assert.deepEqual(rendered, [
    "Chess Set – Neon: review",
    "Chess Set – Neon: contacts",
    "Street Lantern: review",
    "Chess Set – Neon: front",
    "Chess Set – Black: side",
    "Chess Set – Black: top",
  ]);
  const consulted = reviewed.readyReview.consulted;
  assert.equal(consulted.length, reviewImageCap);
  assert.deepEqual(
    consulted.map((item) => `${item.kind} ${item.name} ${item.view ?? ""}`.trim()).sort(),
    [
      "model Chess Set – Black sheet",
      "model Chess Set – Black side",
      "model Chess Set – Black top",
      "model Chess Set – Neon front",
      "model Street Lantern sheet",
      "reference Knight sketch",
    ],
  );
  assert.equal(
    consulted.find((item) => item.view === "sheet" && item.id === black.id)!.path,
    blackSheet,
  );
  for (const item of consulted)
    assert.ok(fs.existsSync(path.join(directory, "packs", pack.id, item.path!)), item.name);
  // The chat shows what it opened after what it was given.
  assert.deepEqual(reviewed.readyReview.images.map((image) => image.label).slice(0, 3), [
    "Review sheet",
    "Close-ups",
    "Reference: Moodboard",
  ]);
  assert.ok(
    reviewed.readyReview.images.some((image) => image.label === "Opened: Chess Set – Black"),
  );
  assert.ok(
    reviewed.readyReview.images.some((image) => image.label === "Opened: Chess Set – Neon (front)"),
  );

  // Tool images reach the model as image tool results, with clear errors for the rest.
  const results = model.doStreamCalls[3]!.prompt.flatMap((message) =>
    message.role === "tool" ? message.content : [],
  );
  const outputs = results.flatMap((part) => (part.type === "tool-result" ? [part.output] : []));
  const images = outputs.filter(
    (output) => output.type === "content" && output.value.some((item) => item.type === "file"),
  );
  assert.equal(images.length, reviewImageCap);
  const errors = outputs.flatMap((output) => (output.type === "error-text" ? [output.value] : []));
  assert.deepEqual(errors.sort(), [
    'Error: No model "Queen" in this pack; use an id from the pack index.',
    "Error: That reference is image 3 above.",
    'Error: The review sheet of "Chess Set – Neon" is image 1 above.',
    "Error: This review has opened 6 images, the most it may. Decide from what you have.",
    "Error: You already opened this image in this review.",
  ]);
  // OpenCode Go's text-only tool messages get the same images in a user message.
  const moved = moveToolImagesToUserMessages(model.doStreamCalls[3]!.prompt);
  assert.ok(
    moved.some(
      (message) =>
        message.role === "user" &&
        message.content.some(
          (part) => part.type === "text" && part.text.startsWith("Images returned by view_model"),
        ),
    ),
  );

  // A second review finds every render it opened before in the per-revision cache.
  rendered.length = 0;
  rememberReviewRequest("Make the knight match @{Chess Set – Black} and keep it by the lantern.");
  updateModel(pack.id, neon.id, { status: "in-progress" });
  const again = scripted([
    [view(lantern.id), view(neon.id, "front"), view(black.id, "side")],
    '{"verdict":"ready","defects":[]}',
  ]);
  readyReviewer.model = () => ({ model: again });
  const approved = await edit();
  assert.equal(approved.status, "ready");
  assert.deepEqual(rendered, ["Chess Set – Neon: review", "Chess Set – Neon: contacts"]);
  assert.equal(approved.readyReview.consulted.length, 3);
}

test("a reviewer that keeps opening images must answer on its last step", (t) =>
  contextStorage.run(new ContextContainer(), () => checkStepBound(t)));

async function checkStepBound(t: TestContext) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-review-steps-"));
  process.env.CATKIT_DATA_DIR = directory;
  const saved = { ...readyReviewer };
  t.after(() => {
    Object.assign(readyReviewer, saved);
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  readyReviewer.measure = async () => soundFacts;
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
    previewBase64: png,
  });
  const pack = createPack("Steps");
  const model = addModel(pack.id, "Crate", "A crate.");
  const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  addRevision(pack.id, model.id, glb, "blender", "Create");
  // Asks for a tool on every step it may; answers only when tools are off.
  const judge = new MockLanguageModelV4({
    doStream: async (options) =>
      turn(
        options.toolChoice?.type === "none"
          ? '{"verdict":"ready","defects":[]}'
          : [{ name: "view_model", input: { modelId: "Crate", view: "front" } }],
      ),
  });
  readyReviewer.model = () => ({ model: judge });
  const result = (await editModel.execute!(
    { packId: pack.id, modelId: model.id, status: "ready" },
    {} as never,
  )) as { status: string; readyReview: { consulted: unknown[]; usage: { inputTokens: number } } };
  assert.equal(result.status, "ready");
  assert.equal(judge.doStreamCalls.length, reviewSteps);
  assert.equal(result.readyReview.usage.inputTokens, 100 * reviewSteps);
  // The same view is opened once; repeats are refused without another render.
  assert.equal(result.readyReview.consulted.length, 1);
}

test("requests name pack models and references by tag or full name", () => {
  const reference = (id: string, name: string) => ({ id, name, note: "", path: "", createdAt: "" });
  const model = (id: string, name: string) => ({
    id,
    name,
    brief: "",
    tags: [],
    status: "ready" as const,
    references: [reference(`${id}-ref`, `${name} sketch`)],
    revisions: [],
    selectedRevisionId: null,
  });
  const pack = {
    references: [reference("mood", "Moodboard")],
    models: [model("a", "Lantern"), model("b", "Cup"), model("c", "Chess Set – Black")],
  } as never;
  assert.deepEqual(
    requestMentions(
      "Match @{lantern} and @{pack reference: Moodboard}, like the chess set – black one; a cup of tea.",
      pack,
      "x",
    ).map(({ kind, id }) => `${kind}:${id}`),
    ["model:a", "reference:mood", "model:c"],
  );
  // The model under review is never its own reference.
  assert.deepEqual(requestMentions("@{Lantern}", pack, "a"), []);
  assert.deepEqual(
    requestMentions("@{model reference: Cup sketch}", pack, "a").map((item) => item.id),
    ["b-ref"],
  );
});

/** A temporary pack store and stubbed Blender for one review test. */
function reviewSetup(t: TestContext, prefix: string) {
  const previous = process.env.CATKIT_DATA_DIR;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.CATKIT_DATA_DIR = directory;
  const saved = { ...readyReviewer };
  t.after(() => {
    Object.assign(readyReviewer, saved);
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  readyReviewer.measure = async () => soundFacts;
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
    previewBase64: png,
  });
}

type Reviewed = {
  status: string;
  readyReview: {
    verdict: string;
    reason?: string;
    defects: string[];
    consulted?: Array<{ kind: string; name: string }>;
    usage?: { inputTokens: number; outputTokens: number };
  };
};

/** The user turns of a call after its seed, as text. */
const followUps = (call: CallOptions) =>
  call.prompt
    .slice(2)
    .flatMap((message) =>
      message.role === "user"
        ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
        : [],
    );

test("style models are measured beside the candidate, and the reviewer must open one", (t) =>
  contextStorage.run(new ContextContainer(), () => checkStyleModels(t)));

async function checkStyleModels(t: TestContext) {
  reviewSetup(t, "catkit-review-style-");
  const fixtures = fileURLToPath(new URL("../fixtures", import.meta.url));
  const pack = createPack("Fantasy town");
  addFixture(pack.id, "cart.glb", fixtures);
  addFixture(pack.id, "lantern.glb", fixtures);
  updatePack(pack.id, {
    styleNotes: "Style reference: the Market cart and Street lantern. Match their palette.",
  });
  const well = addModel(pack.id, "Village well", "A well in the pack's style.");
  addRevision(
    pack.id,
    well.id,
    fs.readFileSync(new URL("../fixtures/tree.glb", import.meta.url)),
    "blender",
    "Create",
  );
  const cart = getPack(pack.id).models.find((model) => model.name === "Market cart")!;
  // Answers at once, is told to open a style model, opens the cart and answers again.
  const model = scripted([
    '{"verdict":"ready","defects":[]}',
    [{ name: "view_model", input: { modelId: cart.id, view: null } }],
    '{"verdict":"revise","defects":["The green is more saturated than the cart and lantern."]}',
  ]);
  readyReviewer.model = () => ({ model });
  const reviewed = (await editModel.execute!(
    { packId: pack.id, modelId: well.id, status: "ready" },
    {} as never,
  )) as Reviewed;

  const seed = model.doStreamCalls[0]!;
  const system = String(seed.prompt[0]!.content);
  // The style and structure rules.
  assert.match(system, /style fit is a requirement of the brief, not taste/);
  assert.match(system, /still be off-style for this pack/);
  assert.match(system, /colours clearly more saturated, brighter or darker/);
  assert.match(system, /geometry visibly denser than theirs/);
  assert.match(system, /bevel, facet or shading language/);
  assert.match(system, /Parts must be structurally plausible/);
  assert.match(system, /nothing is rotated off its support/);
  assert.match(system, /When the prompt lists style models, open at least one of them/);
  // The measured comparison, from the GLBs: the cart has 608 triangles, the lantern 158.
  const prompt = textOf(seed);
  assert.match(
    prompt,
    /Style models \(named by the pack style, brief or request: \\"Market cart\\", \\"Street lantern\\"\)/,
  );
  assert.match(
    prompt,
    /Triangles: 158–608 \(Market cart 608, Street lantern 158\); \\"Village well\\" 168, within their range/,
  );
  assert.match(prompt, /Market cart 0\.89 × 0\.54 × 1\.34 m/);
  assert.match(prompt, /Market cart #[0-9a-f]{6} \(s 0\.\d\d, v 0\.\d\d\) \d+%/);
  // The tree's green is nowhere in the cart's or lantern's palette.
  assert.match(
    prompt,
    /\\"Village well\\": #[0-9a-f]{6} \(s 0\.6\d, v 0\.\d\d\) 9\d%, off their palette/,
  );

  // The first answer came without opening either, so it was asked once more.
  assert.equal(model.doStreamCalls.length, 3);
  assert.deepEqual(followUps(model.doStreamCalls[1]!), [
    'You decided without opening any of the style models this model must match: "Market cart", "Street lantern". Open at least one with view_model, compare it with the candidate for style and the other rules, then reply with the JSON again.',
  ]);
  assert.equal(reviewed.status, "in-progress");
  assert.deepEqual(reviewed.readyReview.defects, [
    "The green is more saturated than the cart and lantern.",
  ]);
  assert.deepEqual(
    reviewed.readyReview.consulted?.map((item) => `${item.kind} ${item.name}`),
    ["model Market cart"],
  );
  assert.equal(reviewed.readyReview.usage?.inputTokens, 300);

  // Having opened one, it is not asked again.
  updateModel(pack.id, well.id, { status: "in-progress", brief: "A well, now taller." });
  const again = scripted([
    [{ name: "view_model", input: { modelId: "Street lantern", view: null } }],
    '{"verdict":"ready","defects":[]}',
  ]);
  readyReviewer.model = () => ({ model: again });
  const approved = (await editModel.execute!(
    { packId: pack.id, modelId: well.id, status: "ready" },
    {} as never,
  )) as Reviewed;
  assert.equal(approved.status, "ready");
  assert.equal(again.doStreamCalls.length, 2);
}

test("a painted candidate's style comparison says its paint is intended, not palette drift", (t) => {
  reviewSetup(t, "catkit-review-painted-");
  const fixtures = fileURLToPath(new URL("../fixtures", import.meta.url));
  const pack = createPack("Fantasy town");
  addFixture(pack.id, "cart.glb", fixtures);
  updatePack(pack.id, { styleNotes: "Style reference: the Market cart." });
  const well = addModel(pack.id, "Village well", "A well in the pack's style.");
  const { document, binary } = parseGlb(
    fs.readFileSync(new URL("../fixtures/tree.glb", import.meta.url)),
  ) as { document: { materials: Array<{ name?: string }> }; binary: Uint8Array };
  const plain = styleContext(getPack(pack.id), well, glb(document, binary));
  assert.doesNotMatch(plain!.measured, /painted texture/);
  for (const material of document.materials) material.name = "CatKit paint: Village well";
  const painted = styleContext(getPack(pack.id), well, glb(document, binary));
  assert.match(painted!.measured, /has a painted texture .* instead of a palette atlas/);
});

test("an empty reply is asked once more for its verdict before the review is unavailable", (t) =>
  contextStorage.run(new ContextContainer(), () => checkEmptyReply(t)));

async function checkEmptyReply(t: TestContext) {
  reviewSetup(t, "catkit-review-empty-");
  const pack = createPack("Empty replies");
  const crate = addModel(pack.id, "Crate", "A crate.");
  addRevision(
    pack.id,
    crate.id,
    fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url)),
    "blender",
    "Create",
  );
  const review = () =>
    editModel.execute!(
      { packId: pack.id, modelId: crate.id, status: "ready" },
      {} as never,
    ) as Promise<Reviewed>;

  const recovered = scripted(["", '{"verdict":"revise","defects":["The lid floats."]}']);
  readyReviewer.model = () => ({ model: recovered });
  const answered = await review();
  assert.equal(recovered.doStreamCalls.length, 2);
  assert.deepEqual(followUps(recovered.doStreamCalls[1]!), [
    'Your reply had no JSON verdict. Reply with JSON only: {"verdict":"ready"|"revise","defects":["..."]}',
  ]);
  assert.equal(answered.readyReview.verdict, "revise");
  assert.deepEqual(answered.readyReview.defects, ["The lid floats."]);
  // Both calls' tokens are counted.
  assert.equal(answered.readyReview.usage?.inputTokens, 200);
  assert.equal(answered.readyReview.usage?.outputTokens, 20);

  // Asked once only: a second empty reply makes the review unavailable, still costed.
  updateModel(pack.id, crate.id, { brief: "A crate with a lid." });
  const silent = scripted(["", "", '{"verdict":"ready","defects":[]}']);
  readyReviewer.model = () => ({ model: silent });
  const unavailable = await review();
  assert.equal(silent.doStreamCalls.length, 2);
  assert.equal(unavailable.status, "in-progress");
  assert.equal(unavailable.readyReview.verdict, "unavailable");
  assert.match(unavailable.readyReview.reason ?? "", /did not reply with JSON/);
  assert.equal(unavailable.readyReview.usage?.inputTokens, 200);
}

test("a large pack's index keeps the candidate, its family and built models over planned ones", () => {
  const model = (name: string, built = false) => ({
    id: name,
    name,
    brief: "",
    tags: [],
    status: "planned" as const,
    references: [],
    revisions: built ? [{ id: `${name}-r`, path: `models/${name}.glb` }] : [],
    selectedRevisionId: built ? `${name}-r` : null,
  });
  const planned = Array.from({ length: 60 }, (_, index) => model(`Planned ${index}`));
  const pack = {
    id: "pack",
    references: [],
    models: [
      ...planned,
      model("Built Lamp", true),
      model("Chess Set – Neon", true),
      model("Chess Set – Classic"),
    ],
  } as unknown as Parameters<typeof packIndex>[0];
  const lines = packIndex(pack, ["Chess Set – Classic"]).split("\n");
  assert.match(lines[0]!, /^- "Chess Set – Classic".*under review/);
  assert.match(lines[1]!, /^- "Chess Set – Neon"/);
  assert.match(lines[2]!, /^- "Built Lamp"/);
  assert.match(lines[3]!, /^- "Planned 0"/);
  assert.equal(lines.at(-1), "…and 23 more models.");
});

test("a review gets the pack-wide references and its own concept sheet, not other models'", () => {
  const reference = (name: string) => ({
    id: name,
    name,
    note: "",
    path: `references/${name}.png`,
  });
  const model = (name: string, brief: string) => ({ id: name, name, brief, references: [] });
  const pack = {
    references: [
      reference("Game concept"),
      reference("Concept – Enemies"),
      reference("Concept – Birds"),
    ],
    models: [
      model("Roof Wedge", "Warm roof tile."),
      model("Bat", "Concept: @{pack reference: Concept – Enemies}, figure 3."),
      model("Bird", "Concept: @{Pack Reference: concept – birds}."),
    ],
  } as unknown as Parameters<typeof reviewPackReferences>[0];
  const names = (models: string) =>
    reviewPackReferences(
      pack,
      requestMentions(pack.models.find((item) => item.name === models)!.brief, pack, models),
    ).map((item) => item.name);
  assert.deepEqual(names("Roof Wedge"), ["Game concept"]);
  assert.deepEqual(names("Bat"), ["Concept – Enemies", "Game concept"]);
});
