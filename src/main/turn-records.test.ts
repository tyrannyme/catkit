import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  addModel,
  addRevision,
  createPack,
  createThread,
  endTurn,
  getPack,
  listTurns,
  openTurn,
  recordTurnSaved,
  recordTurnTouch,
  restoreTurnChanges,
  saveCapture,
  savePackNote,
  setScene,
  setTurnOrigin,
  startTurn,
  updateModel,
  updateModelReviews,
  updatePack,
  updateScene,
} from "./store.ts";
import { turnChanges, changeText } from "../shared/turn-changes.ts";
import { unfinishedModels } from "../shared/chat-continuation.ts";

const glb = fs.readFileSync(new URL("../../fixtures/lantern.glb", import.meta.url));

/** A pack with a ready Golem at v2 and a Lamp, and two conversations. */
function setup() {
  const pack = createPack("Turns");
  const mine = createThread(pack.id, { kind: "pack" }, "Mine").activeThreadId!;
  const theirs = createThread(pack.id, { kind: "pack" }, "Theirs").activeThreadId!;
  const golem = addModel(pack.id, "Golem").id;
  addRevision(pack.id, golem, glb, "blender", "v1");
  addRevision(pack.id, golem, glb, "blender", "v2");
  updateModel(pack.id, golem, { status: "ready" });
  const lamp = addModel(pack.id, "Lamp").id;
  addRevision(pack.id, lamp, glb, "blender", "v1");
  const sceneId = getPack(pack.id).scenes[0]!.id;
  updateScene(pack.id, sceneId, (scene) => {
    scene!.objects.push({
      id: crypto.randomUUID(),
      modelId: golem,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: 1,
    });
    return { scene: scene!, result: undefined };
  });
  return { packId: pack.id, mine, theirs, golem, lamp, sceneId };
}

/** Runs `work` as the agent's tools would: inside the conversation's turn. */
function asTurn<T>(packId: string, threadId: string, turnId: string, work: () => T): T {
  setTurnOrigin(() => ({ packId, threadId, turnId }));
  try {
    return work();
  } finally {
    setTurnOrigin(() => null);
  }
}

function withData(run: () => void) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-turns-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("a turn records only what its own tools changed, and undo and redo put it back", () =>
  withData(() => {
    const { packId, mine, theirs, golem, lamp, sceneId } = setup();
    const turn = crypto.randomUUID();
    startTurn(packId, mine, turn);
    assert.equal(openTurn(packId, mine)?.id, turn);
    let crystal = "";
    asTurn(packId, mine, turn, () => {
      addRevision(packId, golem, glb, "blender", "v3 by the turn", { threadId: mine });
      crystal = addModel(packId, "Crystal").id;
      addRevision(packId, crystal, glb, "blender", "v1", { threadId: mine });
      updateScene(packId, sceneId, (scene) => {
        scene!.objects[0]!.position = [-1, 0, 0];
        return { scene: scene!, result: undefined };
      });
      savePackNote(packId, { title: "Barrels", text: "Oak staves." });
    });
    // Another conversation renames the Lamp meanwhile: not this turn's change.
    updateModel(packId, lamp, { name: "Street lamp" });
    const closed = endTurn(packId, mine, turn, "completed")!;
    assert.equal(closed.outcome, "completed");
    assert.equal(openTurn(packId, mine), null);
    assert.equal(endTurn(packId, mine, turn, "completed"), null, "closes once");

    const pack = getPack(packId);
    const changes = turnChanges(closed, pack).map(changeText);
    assert.deepEqual(changes, [
      "Crystal (new, in progress)",
      "Golem (v2 → v3, in progress)",
      `Scene ${pack.scenes[0]!.name}: 1 object moved`,
      "Note: Barrels added",
    ]);
    // The revision knows its turn, which is what the follow-up asks about.
    assert.equal(pack.models.find((m) => m.id === golem)!.revisions.at(-1)!.turnId, turn);
    assert.deepEqual(
      unfinishedModels(pack, turn).map((m) => m.name),
      ["Golem", "Crystal"],
    );

    // Undo is refused while the conversation runs another turn.
    const next = crypto.randomUUID();
    startTurn(packId, mine, next);
    assert.throws(() => restoreTurnChanges(packId, mine, turn, "undo"), /working/);
    endTurn(packId, mine, next, "completed");

    const undone = restoreTurnChanges(packId, mine, turn, "undo");
    assert.deepEqual(undone.skipped, []);
    let after = getPack(packId);
    const golemNow = after.models.find((m) => m.id === golem)!;
    assert.equal(golemNow.selectedRevisionId, golemNow.revisions[1]!.id);
    // Written as it was: a selection change doesn't knock ready down to in progress.
    assert.equal(golemNow.status, "ready");
    assert.equal(golemNow.revisions.length, 3, "files and revisions are kept");
    assert.equal(
      after.models.some((m) => m.id === crystal),
      false,
    );
    assert.deepEqual(after.scenes[0]!.objects[0]!.position, [0, 0, 0]);
    assert.equal(after.notes?.length ?? 0, 0);
    assert.equal(after.models.find((m) => m.id === lamp)!.name, "Street lamp");
    assert.match(undone.note, /undid your turn/);
    assert.throws(() => restoreTurnChanges(packId, mine, turn, "undo"), /already undone/);

    const redone = restoreTurnChanges(packId, mine, turn, "redo");
    assert.deepEqual(redone.skipped, []);
    after = getPack(packId);
    assert.equal(
      after.models.find((m) => m.id === golem)!.revisions.at(-1)!.id,
      after.models.find((m) => m.id === golem)!.selectedRevisionId,
    );
    assert.equal(after.models.find((m) => m.id === crystal)?.revisions.length, 1);
    assert.deepEqual(after.scenes[0]!.objects[0]!.position, [-1, 0, 0]);
    assert.equal(after.notes?.length, 1);
    assert.equal(listTurns(packId, mine).length, 2);
    assert.equal(listTurns(packId, theirs).length, 0);
  }));

test("undo skips what changed since, and keeps a new model someone revised or placed", () =>
  withData(() => {
    const { packId, mine, golem, lamp, sceneId } = setup();
    const turn = crypto.randomUUID();
    startTurn(packId, mine, turn);
    let crystal = "";
    let tree = "";
    asTurn(packId, mine, turn, () => {
      updateModel(packId, golem, { brief: "Taller" });
      updateModel(packId, lamp, { status: "ready" });
      crystal = addModel(packId, "Crystal").id;
      tree = addModel(packId, "Tree").id;
    });
    endTurn(packId, mine, turn, "completed");
    // Since then: the user edits the Golem, revises the Crystal and places the Tree.
    updateModel(packId, golem, { brief: "Taller still" });
    addRevision(packId, crystal, glb, "blender", "by hand");
    updateScene(packId, sceneId, (scene) => {
      scene!.objects.push({
        id: crypto.randomUUID(),
        modelId: tree,
        position: [2, 0, 0],
        rotation: [0, 0, 0],
        scale: 1,
      });
      return { scene: scene!, result: undefined };
    });

    const undone = restoreTurnChanges(packId, mine, turn, "undo");
    assert.deepEqual(undone.skipped.map((item) => `${item.name}: ${item.reason}`).sort(), [
      "Crystal: changed since",
      "Golem: changed since",
      `Tree: is placed in ${getPack(packId).scenes[0]!.name}`,
    ]);
    const pack = getPack(packId);
    assert.equal(pack.models.find((m) => m.id === golem)!.brief, "Taller still");
    assert.equal(pack.models.find((m) => m.id === lamp)!.status, "in-progress");
    assert.ok(pack.models.some((m) => m.id === crystal));
    assert.ok(pack.models.some((m) => m.id === tree));
    assert.match(undone.note, /Golem \(changed since\)/);

    // Redo puts back only what the undo changed and is still as the undo left it;
    // the Golem the undo left alone stays as the user made it. A rename since doesn't
    // block the Lamp: only the field the turn changed goes back, and the name stays.
    updateModel(packId, lamp, { name: "Street lamp" });
    const redone = restoreTurnChanges(packId, mine, turn, "redo");
    assert.deepEqual(redone.skipped, []);
    const lampNow = getPack(packId).models.find((m) => m.id === lamp)!;
    assert.equal(lampNow.status, "ready");
    assert.equal(lampNow.name, "Street lamp");
    assert.equal(getPack(packId).models.find((m) => m.id === golem)!.brief, "Taller still");
  }));

test("a turn CatKit closed in the middle of is closed as interrupted by the next", () =>
  withData(() => {
    const { packId, mine, golem } = setup();
    const crashed = crypto.randomUUID();
    startTurn(packId, mine, crashed);
    asTurn(packId, mine, crashed, () => updateModel(packId, golem, { tags: ["stone"] }));
    startTurn(packId, mine, crypto.randomUUID());
    const record = listTurns(packId, mine).find((item) => item.id === crashed)!;
    assert.equal(record.outcome, "interrupted");
    assert.deepEqual(
      record.changes.map((change) => change.key),
      [`model:${golem}`],
    );
  }));

test("only the latest 50 turns are kept", () =>
  withData(() => {
    const { packId, mine } = setup();
    for (let index = 0; index < 53; index += 1) {
      const id = crypto.randomUUID();
      startTurn(packId, mine, id);
      endTurn(packId, mine, id, "completed");
    }
    assert.equal(listTurns(packId, mine).length, 50);
  }));

/** Runs one closed turn of the conversation whose tools do `work`. */
function turnOf(packId: string, threadId: string, work: () => void): string {
  const turn = crypto.randomUUID();
  startTurn(packId, threadId, turn);
  asTurn(packId, threadId, turn, work);
  endTurn(packId, threadId, turn, "completed");
  return turn;
}

test("two turns on one model undo newest first, all the way back", () =>
  withData(() => {
    const { packId, mine, golem } = setup();
    const v2 = getPack(packId).models.find((m) => m.id === golem)!.selectedRevisionId;
    let crystal = "";
    const first = turnOf(packId, mine, () => {
      addRevision(packId, golem, glb, "blender", "v3", { threadId: mine });
      crystal = addModel(packId, "Crystal").id;
      addRevision(packId, crystal, glb, "blender", "v1", { threadId: mine });
    });
    const second = turnOf(packId, mine, () => {
      addRevision(packId, golem, glb, "blender", "v4", { threadId: mine });
      addRevision(packId, crystal, glb, "blender", "v2", { threadId: mine });
      updateModelReviews(packId, crystal, {
        review: {
          mode: "ready",
          // The second turn's reviewer looks at the first turn's revision.
          revisionId: getPack(packId).models.find((m) => m.id === crystal)!.revisions[0]!.id,
          verdict: "revise",
          defects: ["Too blue"],
          reviewer: "test",
          at: new Date().toISOString(),
        },
      });
    });
    assert.deepEqual(restoreTurnChanges(packId, mine, second, "undo").skipped, []);
    const firstUndo = restoreTurnChanges(packId, mine, first, "undo");
    assert.deepEqual(firstUndo.skipped, [], "the second turn's revisions are undone too");
    let pack = getPack(packId);
    const golemNow = pack.models.find((m) => m.id === golem)!;
    assert.equal(golemNow.selectedRevisionId, v2);
    assert.equal(golemNow.status, "ready");
    assert.equal(
      pack.models.some((m) => m.id === crystal),
      false,
    );

    // Redo brings the Crystal back whole, the second turn's revision and review included.
    assert.deepEqual(restoreTurnChanges(packId, mine, first, "redo").skipped, []);
    pack = getPack(packId);
    const back = pack.models.find((m) => m.id === crystal)!;
    assert.equal(back.revisions.length, 2);
    assert.equal(back.reviews?.length, 1);
    assert.equal(back.selectedRevisionId, back.revisions[0]!.id);
    assert.deepEqual(restoreTurnChanges(packId, mine, second, "redo").skipped, []);
    pack = getPack(packId);
    assert.equal(
      pack.models.find((m) => m.id === crystal)!.selectedRevisionId,
      back.revisions[1]!.id,
    );
    const golemBack = pack.models.find((m) => m.id === golem)!;
    assert.equal(golemBack.selectedRevisionId, golemBack.revisions.at(-1)!.id);
  }));

test("a new model someone reviewed since stays, so a redo can't lose the review", () =>
  withData(() => {
    const { packId, mine } = setup();
    let crystal = "";
    const turn = turnOf(packId, mine, () => {
      crystal = addModel(packId, "Crystal").id;
      addRevision(packId, crystal, glb, "blender", "v1", { threadId: mine });
    });
    const revisionId = getPack(packId).models.find((m) => m.id === crystal)!.selectedRevisionId!;
    updateModelReviews(packId, crystal, {
      review: {
        mode: "ready",
        revisionId,
        verdict: "ready",
        defects: [],
        reviewer: "test",
        at: new Date(Date.now() + 1000).toISOString(),
      },
    });
    const undone = restoreTurnChanges(packId, mine, turn, "undo");
    assert.deepEqual(
      undone.skipped.map((item) => `${item.name}: ${item.reason}`),
      ["Crystal: changed since"],
    );
    assert.ok(getPack(packId).models.some((m) => m.id === crystal));
  }));

test("an edit between sending and the turn's own write isn't undone", () =>
  withData(() => {
    const { packId, mine, lamp } = setup();
    const turn = crypto.randomUUID();
    startTurn(packId, mine, turn);
    // The user renames the Lamp after sending; then the agent revises it.
    updateModel(packId, lamp, { name: "Street lamp" });
    const v1 = getPack(packId).models.find((m) => m.id === lamp)!.selectedRevisionId;
    asTurn(packId, mine, turn, () =>
      addRevision(packId, lamp, glb, "blender", "v2", { threadId: mine }),
    );
    endTurn(packId, mine, turn, "completed");
    assert.deepEqual(restoreTurnChanges(packId, mine, turn, "undo").skipped, []);
    const now = getPack(packId).models.find((m) => m.id === lamp)!;
    assert.equal(now.name, "Street lamp");
    assert.equal(now.selectedRevisionId, v1);
  }));

test("an undo that can put nothing back leaves the turn as it was", () =>
  withData(() => {
    const { packId, mine, golem } = setup();
    const turn = turnOf(packId, mine, () => updateModel(packId, golem, { brief: "Taller" }));
    updateModel(packId, golem, { brief: "Taller still" });
    const result = restoreTurnChanges(packId, mine, turn, "undo");
    assert.deepEqual(result.applied, []);
    assert.deepEqual(
      result.skipped.map((item) => item.name),
      ["Golem"],
    );
    const card = listTurns(packId, mine).find((item) => item.id === turn)!;
    assert.equal(card.undone, false);
    assert.deepEqual(card.skipped, []);
    assert.throws(() => restoreTurnChanges(packId, mine, turn, "redo"), /isn't undone/);
  }));

test("undoing a new scene takes its showcase and capture links, and redo brings them back", () =>
  withData(() => {
    const { packId, mine } = setup();
    const sceneId = crypto.randomUUID();
    const turn = turnOf(packId, mine, () => {
      setScene(packId, {
        ...structuredClone(getPack(packId).scenes[0]!),
        id: sceneId,
        name: "Market",
      });
      updatePack(packId, { showcaseSceneId: sceneId });
      saveCapture(packId, Buffer.from("png").toString("base64"), sceneId);
    });
    const capture = getPack(packId).captures.at(-1)!;
    assert.deepEqual(
      listTurns(packId, mine)[0]!.changes.map((change) => change.key),
      [`scene:${sceneId}`],
    );
    restoreTurnChanges(packId, mine, turn, "undo");
    let pack = getPack(packId);
    assert.equal(
      pack.scenes.some((scene) => scene.id === sceneId),
      false,
    );
    assert.equal(pack.showcaseSceneId, undefined);
    assert.equal(pack.captureScenes?.[capture], undefined);
    restoreTurnChanges(packId, mine, turn, "redo");
    pack = getPack(packId);
    assert.ok(pack.scenes.some((scene) => scene.id === sceneId));
    assert.equal(pack.showcaseSceneId, sceneId);
    assert.equal(pack.captureScenes?.[capture], sceneId);
  }));

test("a steer that runs after the turn closed reopens its record, and an undone turn stays shut", () =>
  withData(() => {
    const { packId, mine, golem, lamp } = setup();
    const turn = turnOf(packId, mine, () => updateModel(packId, golem, { brief: "Taller" }));
    assert.equal(openTurn(packId, mine), null);
    // A steer held past the reply starts another agent turn that names this one.
    asTurn(packId, mine, turn, () => updateModel(packId, lamp, { brief: "Brass" }));
    assert.equal(openTurn(packId, mine)?.id, turn, "the write reopened the turn");
    assert.equal(listTurns(packId, mine).length, 0);
    endTurn(packId, mine, turn, "completed");
    assert.deepEqual(listTurns(packId, mine)[0]!.changes.map(changeText), [
      "Golem (brief)",
      "Lamp (brief)",
    ]);
    // Undo takes back both parts.
    restoreTurnChanges(packId, mine, turn, "undo");
    let pack = getPack(packId);
    assert.equal(pack.models.find((m) => m.id === golem)!.brief, "");
    assert.equal(pack.models.find((m) => m.id === lamp)!.brief, "");
    // Writes naming an undone turn don't change its record.
    asTurn(packId, mine, turn, () => updateModel(packId, lamp, { brief: "Iron" }));
    assert.equal(openTurn(packId, mine), null);
    pack = getPack(packId);
    assert.equal(pack.models.find((m) => m.id === lamp)!.brief, "Iron");
  }));

/** A file in the test's data folder, by name. */
function dataFile(name: string): string {
  const root = process.env.CATKIT_DATA_DIR!;
  const found = (fs.readdirSync(root, { recursive: true }) as string[]).find(
    (file) => path.basename(file) === name,
  );
  assert.ok(found, `${name} exists`);
  return path.join(root, found);
}

const moveFirst = (packId: string, sceneId: string, position: [number, number, number]) =>
  updateScene(packId, sceneId, (scene) => {
    scene!.objects[0]!.position = position;
    return { scene: scene!, result: undefined };
  });

const reasons = (skipped: { name: string; reason: string }[]) =>
  skipped.map((item) => `${item.name}: ${item.reason}`).sort();

test("a late steer reopening a turn doesn't take the user's edits made after it closed", () =>
  withData(() => {
    const { packId, mine, golem, lamp, sceneId } = setup();
    const turn = turnOf(packId, mine, () => {
      updateModel(packId, golem, { brief: "Taller" });
      moveFirst(packId, sceneId, [-1, 0, 0]);
    });
    // After the turn closed, the user renames the Golem and moves it in the scene.
    updateModel(packId, golem, { name: "Golem the Great" });
    moveFirst(packId, sceneId, [4, 0, 0]);
    // Then a steer Eve held past the reply writes the Lamp under the same turn.
    asTurn(packId, mine, turn, () => updateModel(packId, lamp, { brief: "Brass" }));
    endTurn(packId, mine, turn, "completed");
    const sceneName = getPack(packId).scenes[0]!.name;
    assert.deepEqual(listTurns(packId, mine)[0]!.changes.map(changeText), [
      "Golem (brief)",
      "Lamp (brief)",
      `Scene ${sceneName}: 1 object moved`,
    ]);

    const undone = restoreTurnChanges(packId, mine, turn, "undo");
    assert.deepEqual(reasons(undone.skipped), [`${sceneName}: changed since`]);
    const pack = getPack(packId);
    const golemNow = pack.models.find((m) => m.id === golem)!;
    assert.equal(golemNow.name, "Golem the Great", "the rename stays");
    assert.equal(golemNow.brief, "", "the turn's own brief goes back");
    assert.equal(pack.models.find((m) => m.id === lamp)!.brief, "");
    assert.deepEqual(pack.scenes[0]!.objects[0]!.position, [4, 0, 0]);
  }));

test("an edit made during the turn after its last write to an item isn't undone", () =>
  withData(() => {
    const { packId, mine, golem, lamp, sceneId } = setup();
    const turn = crypto.randomUUID();
    startTurn(packId, mine, turn);
    asTurn(packId, mine, turn, () => {
      updateModel(packId, golem, { brief: "Taller" });
      moveFirst(packId, sceneId, [-1, 0, 0]);
    });
    // While the agent works on: the user tags the Golem and moves it in the viewport.
    updateModel(packId, golem, { tags: ["stone"] });
    moveFirst(packId, sceneId, [5, 0, 0]);
    asTurn(packId, mine, turn, () => updateModel(packId, lamp, { brief: "Brass" }));
    endTurn(packId, mine, turn, "completed");
    assert.deepEqual(
      listTurns(packId, mine)[0]!
        .changes.filter((c) => c.kind === "model")
        .map(changeText),
      ["Golem (brief)", "Lamp (brief)"],
    );

    const undone = restoreTurnChanges(packId, mine, turn, "undo");
    assert.deepEqual(reasons(undone.skipped), [
      `${getPack(packId).scenes[0]!.name}: changed since`,
    ]);
    const pack = getPack(packId);
    const golemNow = pack.models.find((m) => m.id === golem)!;
    assert.deepEqual(golemNow.tags, ["stone"]);
    assert.equal(golemNow.brief, "");
    assert.equal(pack.models.find((m) => m.id === lamp)!.brief, "");
    assert.deepEqual(pack.scenes[0]!.objects[0]!.position, [5, 0, 0]);
  }));

test("an item another conversation wrote between two of the turn's writes is left alone", () =>
  withData(() => {
    const { packId, mine, theirs, golem, lamp, sceneId } = setup();
    const turn = crypto.randomUUID();
    startTurn(packId, mine, turn);
    asTurn(packId, mine, turn, () => {
      updateModel(packId, golem, { brief: "Taller" });
      moveFirst(packId, sceneId, [-1, 0, 0]);
    });
    // The other conversation tags the Golem and moves it; then this turn writes both again.
    const other = crypto.randomUUID();
    startTurn(packId, theirs, other);
    asTurn(packId, theirs, other, () => {
      updateModel(packId, golem, { tags: ["moss"] });
      moveFirst(packId, sceneId, [3, 0, 0]);
    });
    endTurn(packId, theirs, other, "completed");
    asTurn(packId, mine, turn, () => {
      updateModel(packId, golem, { name: "Big golem" });
      updateScene(packId, sceneId, (scene) => {
        scene!.objects[0]!.scale = 2;
        return { scene: scene!, result: undefined };
      });
      updateModel(packId, lamp, { brief: "Brass" });
    });
    endTurn(packId, mine, turn, "completed");

    const undone = restoreTurnChanges(packId, mine, turn, "undo");
    assert.deepEqual(reasons(undone.skipped), [
      "Golem: also changed by someone else during the turn",
      `${getPack(packId).scenes[0]!.name}: also changed by someone else during the turn`,
    ]);
    const pack = getPack(packId);
    const golemNow = pack.models.find((m) => m.id === golem)!;
    assert.deepEqual(
      [golemNow.name, golemNow.brief, golemNow.tags],
      ["Big golem", "Taller", ["moss"]],
    );
    assert.deepEqual(pack.scenes[0]!.objects[0]!.position, [3, 0, 0]);
    assert.equal(pack.scenes[0]!.objects[0]!.scale, 2);
    assert.equal(pack.models.find((m) => m.id === lamp)!.brief, "", "the rest goes back");
  }));

test("records are pruned oldest started first, keeping an undone turn's removed models", () =>
  withData(() => {
    const { packId, mine, golem } = setup();
    let crystal = "";
    const created = turnOf(packId, mine, () => {
      crystal = addModel(packId, "Crystal").id;
    });
    restoreTurnChanges(packId, mine, created, "undo");
    const toggled = turnOf(packId, mine, () => updateModel(packId, golem, { brief: "Taller" }));
    const empty = () => {
      const id = crypto.randomUUID();
      startTurn(packId, mine, id);
      endTurn(packId, mine, id, "completed");
      return id;
    };
    const firstEmpty = empty();
    for (let index = 0; index < 48; index += 1) empty();
    // Undoing and redoing the old turn rewrites its file; it stays old.
    restoreTurnChanges(packId, mine, toggled, "undo");
    restoreTurnChanges(packId, mine, toggled, "redo");
    empty();
    const ids = listTurns(packId, mine).map((item) => item.id);
    assert.equal(ids.includes(toggled), false, "the oldest started goes");
    assert.ok(ids.includes(firstEmpty));
    assert.ok(ids.includes(created), "kept past the budget for its redo");
    assert.equal(ids.length, 51);
    assert.deepEqual(restoreTurnChanges(packId, mine, created, "redo").skipped, []);
    assert.ok(getPack(packId).models.some((m) => m.id === crystal));
  }));

test("a record that can't be written doesn't fail the pack write it follows", (t) =>
  withData(() => {
    const { packId, mine, golem } = setup();
    const turn = crypto.randomUUID();
    startTurn(packId, mine, turn);
    fs.writeFileSync(dataFile(`${turn}.open.json`), "{");
    const warn = t.mock.method(console, "warn", () => {});
    asTurn(packId, mine, turn, () => updateModel(packId, golem, { brief: "Taller" }));
    assert.equal(getPack(packId).models.find((m) => m.id === golem)!.brief, "Taller");
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0]!.arguments[0]), /Could not record/);
  }));

test("the next turn leaves a record a held steer just reopened for its agent to close", () =>
  withData(() => {
    const { packId, mine, golem, lamp } = setup();
    const turn = turnOf(packId, mine, () => updateModel(packId, golem, { brief: "Taller" }));
    asTurn(packId, mine, turn, () => updateModel(packId, lamp, { brief: "Brass" }));
    const next = crypto.randomUUID();
    startTurn(packId, mine, next);
    assert.equal(
      listTurns(packId, mine).some((item) => item.id === turn),
      false,
      "still open",
    );
    assert.equal(endTurn(packId, mine, turn, "completed")?.outcome, "completed");
    endTurn(packId, mine, next, "completed");

    // One reopened long ago is a steer CatKit closed in the middle of.
    asTurn(packId, mine, turn, () => updateModel(packId, lamp, { brief: "Iron" }));
    const old = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(dataFile(`${turn}.open.json`), old, old);
    startTurn(packId, mine, crypto.randomUUID());
    assert.equal(listTurns(packId, mine).find((item) => item.id === turn)?.outcome, "interrupted");
  }));

test("undo never leaves a model ready on a revision no ready review judged", () =>
  withData(() => {
    const { packId, mine, golem } = setup();
    const golemNow = () => getPack(packId).models.find((m) => m.id === golem)!;
    // Case A: the turn saves v3 while the Golem is in progress; a review marks v3 ready later.
    updateModel(packId, golem, { status: "in-progress" });
    const saved = turnOf(packId, mine, () =>
      addRevision(packId, golem, glb, "blender", "v3", { threadId: mine }),
    );
    const v3 = golemNow().selectedRevisionId;
    updateModel(packId, golem, { status: "ready" });
    assert.deepEqual(reasons(restoreTurnChanges(packId, mine, saved, "undo").skipped), [
      "Golem: changed since",
    ]);
    assert.deepEqual([golemNow().selectedRevisionId, golemNow().status], [v3, "ready"]);

    // Case B: the turn only drops ready on v2; the user selects v1 since.
    const v1 = golemNow().revisions[0]!.id;
    const v2 = golemNow().revisions[1]!.id;
    updateModel(packId, golem, { selectedRevisionId: v2, status: "ready" });
    const dropped = turnOf(packId, mine, () =>
      updateModel(packId, golem, { status: "in-progress" }),
    );
    updateModel(packId, golem, { selectedRevisionId: v1 });
    assert.deepEqual(reasons(restoreTurnChanges(packId, mine, dropped, "undo").skipped), [
      "Golem: changed since",
    ]);
    assert.deepEqual([golemNow().selectedRevisionId, golemNow().status], [v1, "in-progress"]);

    // With both still as the turn left them, the turn goes back, ready included.
    updateModel(packId, golem, { selectedRevisionId: v2 });
    const again = turnOf(packId, mine, () => updateModel(packId, golem, { status: "ready" }));
    assert.deepEqual(restoreTurnChanges(packId, mine, again, "undo").skipped, []);
    assert.deepEqual([golemNow().selectedRevisionId, golemNow().status], [v2, "in-progress"]);
    // Redo checks the same pair: the user selected v1 after the undo.
    updateModel(packId, golem, { selectedRevisionId: v1 });
    assert.deepEqual(reasons(restoreTurnChanges(packId, mine, again, "redo").skipped), [
      "Golem: changed since",
    ]);
    assert.equal(golemNow().status, "in-progress");
  }));

test("undo leaves a review input the turn changed when the model was marked ready since", () =>
  withData(() => {
    const { packId, mine, golem, lamp } = setup();
    updateModel(packId, golem, { status: "in-progress" });
    const turn = turnOf(packId, mine, () => {
      updateModel(packId, golem, { triangleBudget: 800 });
      updateModel(packId, lamp, { brief: "Brass" });
    });
    updateModel(packId, golem, { status: "ready" });
    assert.deepEqual(reasons(restoreTurnChanges(packId, mine, turn, "undo").skipped), [
      "Golem: changed since",
    ]);
    const pack = getPack(packId);
    const golemNow = pack.models.find((m) => m.id === golem)!;
    assert.deepEqual([golemNow.triangleBudget, golemNow.status], [800, "ready"]);
    assert.equal(pack.models.find((m) => m.id === lamp)!.brief, "", "the rest goes back");
  }));

test("an edit in a scene after the window saved its grounding isn't undone", () =>
  withData(() => {
    const { packId, mine, sceneId } = setup();
    const turn = crypto.randomUUID();
    startTurn(packId, mine, turn);
    const keys = [`scene:${sceneId}`];
    // As ground_playground does: mark the scene, the window saves it, then read it back.
    asTurn(packId, mine, turn, () => recordTurnTouch(packId, keys));
    moveFirst(packId, sceneId, [0, 0.5, 0]);
    asTurn(packId, mine, turn, () => recordTurnSaved(packId, keys));
    // The user drags the Golem while the agent works on.
    moveFirst(packId, sceneId, [6, 0, 0]);
    endTurn(packId, mine, turn, "completed");
    const sceneName = getPack(packId).scenes[0]!.name;
    assert.deepEqual(listTurns(packId, mine)[0]!.changes.map(changeText), [
      `Scene ${sceneName}: 1 object moved`,
    ]);
    assert.deepEqual(reasons(restoreTurnChanges(packId, mine, turn, "undo").skipped), [
      `${sceneName}: changed since`,
    ]);
    assert.deepEqual(getPack(packId).scenes[0]!.objects[0]!.position, [6, 0, 0]);
  }));

test("a reopened record left open holds back only itself and newer turns", () =>
  withData(() => {
    const { packId, mine, golem, lamp } = setup();
    const older = turnOf(packId, mine, () => updateModel(packId, lamp, { tags: ["street"] }));
    const turn = turnOf(packId, mine, () => updateModel(packId, golem, { brief: "Taller" }));
    // A held steer reopens the turn, and its agent turn dies without closing it.
    asTurn(packId, mine, turn, () => updateModel(packId, lamp, { brief: "Brass" }));
    const newer = turnOf(packId, mine, () => updateModel(packId, golem, { tags: ["stone"] }));
    assert.throws(() => restoreTurnChanges(packId, mine, turn, "undo"), /working/);
    assert.throws(() => restoreTurnChanges(packId, mine, newer, "undo"), /working/);
    assert.deepEqual(restoreTurnChanges(packId, mine, older, "undo").skipped, []);
    assert.deepEqual(getPack(packId).models.find((m) => m.id === lamp)!.tags, []);
  }));
