import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSceneHistory,
  describeStep,
  namedReads,
  toolEditLabel,
  type ChangeSource,
  type HistoryStatus,
} from "../src/renderer/scene-history.ts";
import type { Pack, PlaygroundScene } from "../src/shared/pack.ts";

function setup() {
  let scene: PlaygroundScene = {
    id: "scene",
    name: "Scene",
    background: "cream",
    ground: "grid",
    lighting: "studio",
    camera: [4, 3, 5],
    objects: [],
  };
  let fail = false;
  let status: HistoryStatus = { undo: null, redo: null, busy: false };
  // Runs between the history's read and its write, like another conversation's save.
  let beforeSave: (() => void) | null = null;
  const editor = createSceneHistory(
    async () => structuredClone(scene),
    async (expected, next) => {
      beforeSave?.();
      beforeSave = null;
      if (fail) throw new Error("Disk full");
      // The store's replaceScene: refused unless the scene is still the expected one.
      if (JSON.stringify(scene) !== JSON.stringify(expected))
        throw new Error("The playground changed while grounding. Inspect it again.");
      scene = structuredClone(next);
    },
    (next) => (status = next),
    describeStep,
  );
  return {
    editor,
    get scene() {
      return scene;
    },
    set scene(next) {
      scene = next;
    },
    fail: (value: boolean) => {
      fail = value;
    },
    get status() {
      return status;
    },
    beforeSave(run: () => void) {
      beforeSave = run;
    },
  };
}

test("queued edits retain both changes and undo/redo in order", async () => {
  const state = setup();
  const first = state.editor.edit((scene) => ({ ...scene, background: "sky" }));
  const second = state.editor.edit((scene) => ({ ...scene, ground: "plain" }));
  await Promise.all([first, second]);
  assert.equal(state.scene.background, "sky");
  assert.equal(state.scene.ground, "plain");
  await state.editor.undo();
  assert.equal(state.scene.ground, "grid");
  assert.equal(state.scene.background, "sky");
  await state.editor.undo();
  assert.equal(state.scene.background, "cream");
  await state.editor.redo();
  assert.equal(state.scene.background, "sky");
});

test("failed writes do not enter history or poison subsequent edits", async () => {
  const state = setup();
  state.fail(true);
  await assert.rejects(
    state.editor.edit((scene) => ({ ...scene, background: "sky" })),
    /Disk full/,
  );
  state.fail(false);
  await state.editor.edit((scene) => ({ ...scene, ground: "plain" }));
  await state.editor.undo();
  assert.equal(state.scene.background, "cream");
  assert.equal(state.scene.ground, "grid");
  await state.editor.undo();
  assert.equal(state.scene.background, "cream");
});

test("an outside edit becomes an undo step of its own, under its label", async () => {
  const state = setup();
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }), "Background");
  // The agent's change lands on disk; the reload shows it to the history.
  state.scene = { ...state.scene, name: "Agent edit" };
  await state.editor.observe(state.scene, { label: "Agent: arrange playground" });
  assert.equal(state.status.undo, "Agent: arrange playground");
  assert.equal(await state.editor.undo(), "Agent: arrange playground");
  assert.equal(state.scene.name, "Scene");
  assert.equal(state.scene.background, "sky");
  assert.equal(await state.editor.undo(), "Background");
  assert.equal(state.scene.background, "cream");
  assert.equal(await state.editor.redo(), "Background");
  assert.equal(await state.editor.redo(), "Agent: arrange playground");
  assert.equal(state.scene.name, "Agent edit");
});

test("an outside edit the history hasn't been shown is caught up before undo", async () => {
  const state = setup();
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }));
  state.scene = { ...state.scene, name: "External edit" };
  // Undo takes back the latest change, which was made elsewhere, and keeps the user's.
  assert.equal(await state.editor.undo(), "Outside edit");
  assert.equal(state.scene.name, "Scene");
  assert.equal(state.scene.background, "sky");
  await state.editor.undo();
  assert.equal(state.scene.background, "cream");
});

test("the user's edit after an agent edit keeps both, as two steps", async () => {
  const state = setup();
  await state.editor.observe(state.scene);
  // The agent moves things while the user drags; their release saves on top of its scene.
  state.scene = { ...state.scene, lighting: "dusk" };
  await state.editor.edit((scene) => ({ ...scene, ground: "plain" }), "Transform");
  assert.equal(state.scene.lighting, "dusk");
  assert.equal(state.scene.ground, "plain");
  assert.equal(await state.editor.undo(), "Transform");
  assert.equal(state.scene.lighting, "dusk");
  assert.equal(await state.editor.undo(), "Outside edit");
  assert.equal(state.scene.lighting, "studio");
});

test("an agent edit after undo clears redo instead of being overwritten", async () => {
  const state = setup();
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }));
  await state.editor.undo();
  assert.equal(state.status.redo, "Scene edit");
  state.scene = { ...state.scene, name: "Agent edit" };
  await state.editor.observe(state.scene, { label: "Agent: arrange playground" });
  assert.equal(state.status.redo, null);
  assert.equal(await state.editor.redo(), null);
  assert.equal(state.scene.name, "Agent edit");
  assert.equal(state.scene.background, "cream");
});

test("the history's own saves and stale reloads are not outside steps", async () => {
  const state = setup();
  await state.editor.observe(state.scene);
  const before = structuredClone(state.scene);
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }));
  await state.editor.observe(state.scene, { label: "Agent: x" });
  // A reload that read the pack before the save landed.
  await state.editor.observe(before, { label: "Agent: x" });
  assert.equal(state.status.undo, "Scene edit");
  await state.editor.undo();
  assert.equal(state.status.undo, null);
});

test("a change between undo's read and write is kept and becomes the next step", async () => {
  const state = setup();
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }), "Background");
  state.beforeSave(() => {
    state.scene = { ...state.scene, name: "Raced" };
  });
  await assert.rejects(state.editor.undo(), /changed just then/);
  assert.equal(state.scene.name, "Raced");
  assert.equal(state.scene.background, "sky");
  assert.equal(await state.editor.undo(), "Outside edit");
  assert.equal(state.scene.name, "Scene");
  assert.equal(await state.editor.undo(), "Background");
});

test("redo says so when an unseen outside edit has just cleared it", async () => {
  const state = setup();
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }));
  await state.editor.undo();
  state.scene = { ...state.scene, name: "Agent edit" };
  await assert.rejects(state.editor.redo(), /nothing to redo/);
  assert.equal(state.scene.name, "Agent edit");
  assert.equal(await state.editor.undo(), "Outside edit");
});

test("a step that can no longer be saved clears that side's history with the reason", async () => {
  const state = setup();
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }), "Background");
  state.fail(true);
  await assert.rejects(
    state.editor.undo(),
    /That undo step can't be applied, so undo history was cleared\. Disk full/,
  );
  state.fail(false);
  assert.equal(state.status.undo, null);
  assert.equal(state.scene.background, "sky");
});

test("a new edit after undo clears redo", async () => {
  const state = setup();
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }));
  await state.editor.undo();
  await state.editor.edit((scene) => ({ ...scene, ground: "plain" }));
  await state.editor.redo();
  assert.equal(state.scene.background, "cream");
  assert.equal(state.scene.ground, "plain");
});

test("an undo the store refuses clears the undo history, so undo isn't stuck behind it", async () => {
  const state = setup();
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }));
  await state.editor.edit((scene) => ({ ...scene, ground: "plain" }));
  await state.editor.undo();
  await state.editor.redo();
  await state.editor.edit((scene) => ({ ...scene, background: "slate" }));
  await state.editor.undo();
  state.fail(true);
  await assert.rejects(state.editor.undo(), /undo history was cleared.*Disk full/);
  state.fail(false);
  // Nothing older is left to undo, and the redo that was still valid survives.
  await state.editor.undo();
  assert.equal(state.scene.background, "sky");
  assert.equal(state.scene.ground, "plain");
  await state.editor.redo();
  assert.equal(state.scene.background, "slate");
  await state.editor.undo();
  // Edits work and undo again.
  await state.editor.edit((scene) => ({ ...scene, background: "slate" }));
  await state.editor.undo();
  assert.equal(state.scene.background, "sky");
});

test("a redo the store refuses clears the redo history too", async () => {
  const state = setup();
  await state.editor.edit((scene) => ({ ...scene, background: "sky" }));
  await state.editor.undo();
  state.fail(true);
  await assert.rejects(
    state.editor.redo(),
    /redo step can't be applied, so redo history was cleared/,
  );
  state.fail(false);
  await state.editor.redo();
  assert.equal(state.scene.background, "cream");
});

test("the user's edit that loses the race to an outside save is made again on top of it", async () => {
  const state = setup();
  await state.editor.observe(state.scene);
  // The agent saves between the drag's read and its write.
  state.beforeSave(() => {
    state.scene = { ...state.scene, lighting: "dusk" };
  });
  await state.editor.edit((scene) => ({ ...scene, ground: "plain" }), "Transform");
  assert.equal(state.scene.lighting, "dusk", "the agent's change is kept");
  assert.equal(state.scene.ground, "plain", "the user's change is not lost");
  assert.equal(await state.editor.undo(), "Transform");
  assert.equal(state.scene.ground, "grid");
  assert.equal(state.scene.lighting, "dusk");
  assert.equal(await state.editor.undo(), "Outside edit");
  assert.equal(state.scene.lighting, "studio");
});

test("one agent turn is one step, named after its tools", async () => {
  const state = setup();
  await state.editor.observe(state.scene);
  const turn = (label: string): ChangeSource => ({ label: `Agent: ${label}`, key: "turn-1" });
  for (const background of ["sky", "slate", "sky"] as const) {
    state.scene = { ...state.scene, background };
    await state.editor.observe(state.scene, turn("arrange playground"));
  }
  state.scene = { ...state.scene, ground: "plain" };
  await state.editor.observe(state.scene, turn("ground playground"));
  assert.equal(state.status.undo, "Agent: arrange playground ×3, ground playground");
  assert.equal(await state.editor.undo(), "Agent: arrange playground ×3, ground playground");
  assert.equal(state.scene.background, "cream");
  assert.equal(state.scene.ground, "grid");
  assert.equal(state.status.undo, null);
  await state.editor.redo();
  // The user's own edit ends the step; the turn's next change is a new one, as is a new turn.
  await state.editor.edit((scene) => ({ ...scene, lighting: "warm" }), "Lighting");
  state.scene = { ...state.scene, lighting: "dusk" };
  await state.editor.observe(state.scene, turn("arrange playground"));
  state.scene = { ...state.scene, background: "cream" };
  await state.editor.observe(state.scene, { label: "Agent: arrange playground", key: "turn-2" });
  assert.equal(await state.editor.undo(), "Agent: arrange playground");
  assert.equal(await state.editor.undo(), "Agent: arrange playground");
  assert.equal(await state.editor.undo(), "Lighting");
});

test("a burst of tool results shares reads, and names only what its read finds", async () => {
  const state = setup();
  await state.editor.observe(state.scene);
  let reads = 0;
  const read = async () => {
    reads += 1;
    return { scenes: [structuredClone(state.scene)] } as unknown as Pack;
  };
  let seen: Promise<void> = Promise.resolve();
  const observe = (pack: Pack, source?: ChangeSource) => {
    seen = state.editor.observe(pack.scenes[0]!, source);
  };
  const reload = namedReads(read, observe, () => {});
  const tool = (name: string, turn: string) => ({ label: toolEditLabel(name), key: turn });
  // Opening a pack replays a long conversation: fifty results cost two reads, not fifty.
  await Promise.all(Array.from({ length: 50 }, () => reload(tool("playground_context", "t0"))));
  assert.equal(reads, 2);
  await seen;
  // A read-only tool finishes; nothing changed, and nothing is left to name later.
  await reload(tool("playground_context", "turn-1"));
  // The user renames the scene elsewhere; it is no tool's step.
  state.scene = { ...state.scene, name: "Market" };
  await reload();
  await seen;
  assert.equal(state.status.undo, "Outside edit");
  // An arrange saved, then a read-only tool finished: the read made for the arrange
  // names its change.
  state.scene = { ...state.scene, background: "sky" };
  await reload(tool("arrange_playground", "turn-2"));
  await seen;
  await reload(tool("playground_context", "turn-2"));
  await seen;
  assert.equal(state.status.undo, "Agent: arrange playground");
});

test("a change that lands after a tool's read is not named after the tool", async () => {
  const state = setup();
  await state.editor.observe(state.scene);
  const turn: ChangeSource = { label: "Agent: arrange playground", key: "turn-1" };
  state.scene = { ...state.scene, background: "sky" };
  await state.editor.observe(state.scene, turn);
  // The turn's next tool read the pack; then Claude Code saved before the history looked.
  state.scene = { ...state.scene, ground: "plain" };
  const read = structuredClone(state.scene);
  state.scene = { ...state.scene, lighting: "dusk" };
  await state.editor.observe(read, turn);
  assert.equal(state.status.undo, "Outside edit", "not merged into the turn's step");
  await state.editor.undo();
  assert.equal(state.scene.background, "sky", "undoing it leaves the turn's change");
  assert.equal(await state.editor.undo(), "Agent: arrange playground");
  assert.equal(state.scene.background, "cream");
});

test("a read asked for by two turns is no one turn's step", async () => {
  const state = setup();
  await state.editor.observe(state.scene);
  let release: () => void = () => {};
  let reads = 0;
  const read = async () => {
    reads += 1;
    const saved = structuredClone(state.scene);
    // The first read is held, so both results below wait for the same next one.
    if (reads === 1) await new Promise<void>((resolve) => (release = resolve));
    return { scenes: [saved] } as unknown as Pack;
  };
  let seen: Promise<void> = Promise.resolve();
  const reload = namedReads(
    read,
    (pack, source) => {
      seen = state.editor.observe(pack.scenes[0]!, source);
    },
    () => {},
  );
  const first = reload();
  // Conversation A arranges the scene; conversation B, in the same pack, finishes a
  // read-only tool in the same burst.
  state.scene = { ...state.scene, background: "sky" };
  const a = reload({ label: "Agent: arrange playground", key: "conversation-a" });
  const b = reload({ label: "Agent: playground context", key: "conversation-b" });
  release();
  await Promise.all([first, a, b]);
  await seen;
  assert.equal(reads, 2);
  assert.equal(state.status.undo, "Outside edit");
  // One turn's burst still names its step.
  state.scene = { ...state.scene, ground: "plain" };
  await Promise.all([
    reload({ label: "Agent: arrange playground", key: "conversation-a" }),
    reload({ label: "Agent: playground context", key: "conversation-a" }),
  ]);
  await seen;
  assert.equal(state.status.undo, "Agent: arrange playground");
});

test("a read only background work asked for says so", async () => {
  let release: () => void = () => {};
  let reads = 0;
  const read = async () => {
    reads += 1;
    if (reads === 1) await new Promise<void>((resolve) => (release = resolve));
    return { scenes: [] } as unknown as Pack;
  };
  const shown: boolean[] = [];
  const reload = namedReads(
    read,
    () => {},
    (_pack, background) => shown.push(background),
  );
  const first = reload(undefined, true);
  // While that read is out, a tool result and the user's own action both ask: the next
  // read serves the user too, so it is not background.
  const tool = reload({ label: "Agent: arrange playground", key: "turn" }, true);
  const own = reload();
  release();
  await Promise.all([first, tool, own]);
  await reload(undefined, true);
  assert.deepEqual(shown, [true, false, true]);
});
