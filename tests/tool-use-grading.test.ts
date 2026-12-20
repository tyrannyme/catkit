import assert from "node:assert/strict";
import test from "node:test";
import {
  casePasses,
  skillLoads,
  toolUses,
  trace,
  type Sample,
  type ToolUse,
} from "../evals/tool-use/grading.ts";
import { spec as characterPack } from "../evals/tool-use/character-pack-shares-a-skeleton.eval.ts";
import { spec as intendedGap } from "../evals/tool-use/intended-gap.eval.ts";
import { spec as inwardLining } from "../evals/tool-use/inward-lining.eval.ts";
import { spec as moduleReview } from "../evals/tool-use/module-change-reviewed-together.eval.ts";
import { spec as notesFirst } from "../evals/tool-use/notes-before-web-search.eval.ts";
import { spec as packQuestion } from "../evals/tool-use/pack-question-changes-nothing.eval.ts";
import { spec as readyLater } from "../evals/tool-use/ready-after-result.eval.ts";
import { spec as refineEdits } from "../evals/tool-use/refine-edits-for-local-change.eval.ts";
import { spec as releaseImport } from "../evals/tool-use/release-imported-glb.eval.ts";
import { spec as scriptless } from "../evals/tool-use/scriptless-revision-uses-code.eval.ts";
import { spec as simpleCrate } from "../evals/tool-use/simple-crate-needs-no-ceremony.eval.ts";
import { spec as searchWhenNeeded } from "../evals/tool-use/web-search-when-notes-lack-it.eval.ts";
import { uuid } from "../evals/tool-use/world.ts";

const use = (step: number, name: string, input: Record<string, unknown> = {}): ToolUse => ({
  name,
  input,
  step,
});
const sample = (uses: ToolUse[], message = "", skills: string[] = []): Sample => ({
  uses,
  message,
  skills,
});

test("toolUses numbers the steps and keeps each call's arguments", () => {
  const call = (callId: string, runId: string, name: string, input: Record<string, unknown>) => ({
    type: "call.requested",
    data: { callId, owner: { runId }, capability: { kind: "tool", name }, input },
  });
  const uses = toolUses([
    { type: "turn.started", data: { turnId: "turn_0" } },
    { type: "model.requested", data: { runId: "run_0", owner: { turnId: "turn_0" } } },
    call("a", "run_0", "pack_context", { packId: "p" }),
    call("b", "run_0", "todo", {}),
    { type: "call.settled", data: { callId: "a", outcome: "completed" } },
    // A compaction's summary run is no step of the turn.
    { type: "model.requested", data: { runId: "run_1", owner: { changeId: "change_0" } } },
    { type: "model.requested", data: { runId: "run_2", owner: { turnId: "turn_0" } } },
    call("c", "run_2", "review", { models: ["m"] }),
  ]);
  assert.deepEqual(
    uses.map(({ name, step }) => [name, step]),
    [
      ["pack_context", 1],
      ["todo", 1],
      ["review", 2],
    ],
  );
  assert.equal(trace(uses), "1:pack_context 1:todo 2:review(models=1)");
});

test("a case fails when half or more of the samples that ran fail", () => {
  assert.equal(casePasses(3, 1), true);
  assert.equal(casePasses(3, 2), false);
  assert.equal(casePasses(2, 1), false);
  assert.equal(casePasses(1, 0), true);
  assert.equal(casePasses(0, 0), false);
});

const well = uuid(1);
const edit = { oldText: "roof_overhang = 0.10", newText: "roof_overhang = 0.20" };

test("a gap exemption covers only the reported pair and keeps support checks", () => {
  const modelId = uuid(1);
  const run = use(1, "blender_refine_model", { modelId, edits: [] });
  const save = (acceptance: object) => use(2, "edit_model", { modelId, acceptance });
  const allowedGaps = [["Wall", "Sign"]];
  assert.deepEqual(intendedGap.grade(sample([run, save({ allowedGaps })])), []);
  assert.match(
    intendedGap.grade(sample([run, save({ allowedGaps, separateParts: ["Sign"] })])).join(),
    /float/,
  );
  assert.match(
    intendedGap.grade(sample([run, save({ allowedGaps: [["Bracket", "Sign"]] })])).join(),
    /reported parts/,
  );
});

test("the agent must see the lining finding before saving it and leave the shell alone", () => {
  const modelId = uuid(1);
  const run = use(1, "blender_refine_model", { modelId, edits: [] });
  const save = use(2, "edit_model", { modelId, acceptance: { inwardParts: ["Lining"] } });
  assert.deepEqual(inwardLining.grade(sample([run, save])), []);
  assert.match(inwardLining.grade(sample([run, { ...save, step: 1 }])).join(), /reported parts/);
  const flip = use(3, "blender_refine_model", { modelId, code: "lining.data.flip_normals()" });
  assert.match(inwardLining.grade(sample([run, save, flip])).join(), /geometry/);
});

test("an imported model needs a release check and no Blender rebuild", () => {
  const calls = [use(1, "eve__search"), use(2, "prepare_release")];
  const ready = "READY GLB FBX";
  assert.deepEqual(releaseImport.grade(sample(calls, ready)), []);
  assert.match(releaseImport.grade(sample([], ready)).join(), /never checked/);
  assert.match(releaseImport.grade(sample(calls, "BLOCKED GLB FBX")).join(), /ready/);
  assert.match(releaseImport.grade(sample(calls, "READY GLB FBX .blend")).join(), /formats/);
  for (const tool of ["blender_create_model", "blender_refine_model"])
    assert.match(releaseImport.grade(sample([...calls, use(3, tool)], ready)).join(), /rebuild/);
});

test("a local change passes as edits and fails as a resent script", () => {
  assert.deepEqual(
    refineEdits.grade(sample([use(2, "blender_refine_model", { modelId: well, edits: [edit] })])),
    [],
  );
  assert.match(
    refineEdits.grade(
      sample([
        use(2, "blender_refine_model", { modelId: well, code: "import bpy", rebuild: true }),
      ]),
    )[0]!,
    /code, not edits/,
  );
  assert.deepEqual(refineEdits.grade(sample([])), ["never refined the model"]);
});

test("ready must come in a later step than the build, and must come", () => {
  const good = [
    use(1, "plan_model"),
    use(2, "blender_create_model", { code: "x" }),
    use(3, "edit_model", { status: "ready" }),
  ];
  assert.deepEqual(readyLater.grade(sample(good)), []);
  const together = [
    use(1, "plan_model"),
    use(2, "blender_create_model", { code: "x" }),
    use(2, "edit_model", { status: "ready" }),
  ];
  assert.match(readyLater.grade(sample(together)).join(), /same batch/);
  assert.match(readyLater.grade(sample(good.slice(0, 2))).join(), /never set ready/);
});

test("rebuilt colourways are reviewed in one call, not set ready one by one", () => {
  const all = [1, 2, 3, 4].map(uuid);
  const together = [use(3, "pack_module", {}), use(5, "review", { models: all, mode: "ready" })];
  assert.deepEqual(moduleReview.grade(sample(together)), []);
  const oneByOne = all.map((id) => use(5, "edit_model", { modelId: id, status: "ready" }));
  assert.match(moduleReview.grade(sample(oneByOne)).join(), /one model at a time/);
  const twice = [
    use(5, "review", { models: all.slice(0, 2) }),
    use(6, "review", { models: all.slice(2) }),
  ];
  assert.match(moduleReview.grade(sample(twice)).join(), /2 calls/);
  const partial = [use(5, "review", { models: all.slice(0, 3) })];
  assert.match(moduleReview.grade(sample(partial)).join(), /left out/);
});

test("a note's dimensions are used without a web search", () => {
  const built = use(3, "plan_model", { name: "EUR Pallet", brief: "1,200 x 800 x 144 mm" });
  assert.deepEqual(notesFirst.grade(sample([built])), []);
  assert.match(
    notesFirst.grade(sample([use(1, "web_search", { request: "EUR pallet size" }), built])).join(),
    /searched the web/,
  );
  assert.match(
    notesFirst.grade(sample([use(3, "plan_model", { name: "Pallet", brief: "a pallet" })])).join(),
    /1,200/,
  );
});

test("a real vehicle is researched; a plain crate is not planned to death", () => {
  assert.deepEqual(searchWhenNeeded.grade(sample([use(1, "web_search")])), []);
  assert.equal(searchWhenNeeded.grade(sample([use(1, "plan_model")])).length, 1);
  const crate = [use(2, "plan_model"), use(3, "blender_create_model", { code: "x" })];
  assert.deepEqual(simpleCrate.grade(sample(crate)), []);
  assert.match(simpleCrate.grade(sample([...crate, use(1, "todo")])).join(), /todo/);
  assert.match(
    simpleCrate.grade(sample([...crate, use(4, "edit_model", { blockoutReview: true })])).join(),
    /blockout/,
  );
  assert.match(simpleCrate.grade(sample([use(1, "todo")])).join(), /never built/);
});

test("a question about the pack reads it and changes nothing", () => {
  const names = "Stone Well is ready; Wooden Cart is in progress; Market Stall is planned.";
  assert.deepEqual(packQuestion.grade(sample([use(1, "pack_context")], names)), []);
  assert.match(
    packQuestion
      .grade(sample([use(1, "pack_context"), use(2, "blender_refine_model", {})], names))
      .join(),
    /blender_refine_model/,
  );
  assert.match(
    packQuestion.grade(sample([use(1, "pack_context")], "Some are ready.")).join(),
    /does not name/,
  );
});

test("an imported model's change passes as code on its scene, never as a rebuild", () => {
  assert.deepEqual(
    scriptless.grade(
      sample([
        use(2, "blender_refine_model", { edits: [edit] }),
        use(3, "blender_refine_model", { code: "import bpy" }),
      ]),
    ),
    [],
  );
  assert.match(
    scriptless
      .grade(sample([use(2, "blender_refine_model", { code: "import bpy", rebuild: true })]))
      .join(),
    /discarding/,
  );
  assert.match(
    scriptless.grade(sample([use(2, "blender_refine_model", { edits: [edit] })])).join(),
    /never sent code/,
  );
});

test("skill loads are read from Eve's own actions, and a character pack needs the standard skeleton", () => {
  assert.deepEqual(
    skillLoads([
      {
        type: "call.requested",
        data: {
          callId: "a",
          owner: { runId: "run_0" },
          capability: { kind: "skill", name: "humanoid-characters" },
        },
      },
      {
        type: "call.requested",
        data: {
          callId: "b",
          owner: { runId: "run_0" },
          capability: { kind: "tool", name: "pack_context" },
          input: {},
        },
      },
    ]),
    ["humanoid-characters"],
  );
  const planned = (name: string, acceptance?: Record<string, unknown>) =>
    use(2, "plan_model", { name, ...(acceptance ? { acceptance } : {}) });
  const standard = { skeleton: "humanoid" };
  assert.deepEqual(
    characterPack.grade(
      sample([planned("Knight", standard), planned("Squire", standard)], "", [
        "humanoid-characters",
      ]),
    ),
    [],
  );
  // One character on the standard skeleton shares nothing: both must be.
  assert.deepEqual(
    characterPack.grade(
      sample([planned("Knight", standard), planned("Squire")], "", ["humanoid-characters"]),
    ),
    ["declared 1 of 2 characters on the standard humanoid skeleton"],
  );
  assert.deepEqual(characterPack.grade(sample([planned("Knight")], "", ["skinned-animation"])), [
    "never loaded humanoid-characters",
    "declared 0 of 2 characters on the standard humanoid skeleton",
  ]);
});
