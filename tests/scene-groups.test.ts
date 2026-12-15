import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import {
  addModel,
  addRevision,
  createPack,
  deleteModel,
  exportBackup,
  getPack,
  restoreBackup,
  setScene,
} from "../src/main/store.ts";
import { createSceneHistory } from "../src/renderer/scene-history.ts";
import type { PlaygroundScene, SceneObject } from "../src/shared/pack.ts";
import {
  clickSelection,
  copyName,
  maxGroupName,
  duplicateObjects,
  groupMembers,
  groupObjects,
  pickObject,
  removeObjects,
  renameGroup,
  selectionCenter,
  setObjectsHidden,
  tidyGroups,
  transformObjects,
  ungroupObjects,
} from "../src/shared/scene-groups.ts";

type Vector = [number, number, number];
const close = (actual: readonly number[], expected: readonly number[]) =>
  actual.forEach((value, index) =>
    assert.ok(Math.abs(value - expected[index]!) < 1e-9, `${actual} ≈ ${expected}`),
  );

function object(id: string, position: Vector = [0, 0, 0]): SceneObject {
  return { id, modelId: "model", position, rotation: [0, 0, 0], scale: 1 };
}
function scene(objects: SceneObject[]): PlaygroundScene {
  return {
    id: "scene",
    name: "Scene",
    objects,
    background: "cream",
    ground: "plain",
    lighting: "studio",
    camera: [5, 4, 6],
  };
}

test("older scenes without groups pass through unchanged", () => {
  const before = scene([object("a"), object("b")]);
  assert.equal(tidyGroups(before), before);
  assert.equal("groups" in removeObjects(before, ["a"]), false);
  assert.equal("groups" in ungroupObjects(before, ["a"]), false);
});

test("grouping, renaming, ungrouping and removing keep groups tidy", () => {
  const start = scene([object("a"), object("b"), object("c")]);
  const { scene: grouped, groupId } = groupObjects(start, ["a", "b"]);
  assert.deepEqual(grouped.groups, [{ id: groupId, name: "Group 1" }]);
  assert.deepEqual(
    groupMembers(grouped, groupId).map((item) => item.id),
    ["a", "b"],
  );
  // A second group takes the next free name, and moves objects out of the first.
  const { scene: regrouped, groupId: second } = groupObjects(grouped, ["b", "c"]);
  assert.equal(regrouped.groups?.find((group) => group.id === second)?.name, "Group 2");
  assert.deepEqual(
    groupMembers(regrouped, groupId).map((item) => item.id),
    ["a"],
  );
  assert.equal(renameGroup(regrouped, groupId, "  Table set ").groups![0]!.name, "Table set");
  assert.throws(() => renameGroup(regrouped, groupId, " "), /needs a name/);
  // A group left without members goes, and the scene loses its groups list with the last.
  const ungrouped = ungroupObjects(regrouped, ["a"]);
  assert.deepEqual(
    ungrouped.groups?.map((group) => group.id),
    [second],
  );
  const empty = removeObjects(ungrouped, ["b", "c"]);
  assert.equal(empty.groups, undefined);
  assert.deepEqual(
    empty.objects.map((item) => item.id),
    ["a"],
  );
  // A member pointing at a group that no longer exists is let go.
  const dangling = tidyGroups({ ...start, objects: [{ ...object("a"), groupId: "gone" }] });
  assert.equal(dangling.objects[0]!.groupId, undefined);
});

test("duplicating a whole group makes a new group; part of one joins it", () => {
  const { scene: grouped, groupId } = groupObjects(
    scene([object("a", [1, 0, 0]), object("b"), object("c")]),
    ["a", "b"],
    "Stall",
  );
  const whole = duplicateObjects(grouped, ["a", "b", "c"]);
  assert.equal(whole.ids.length, 3);
  const copies = whole.scene.objects.filter((item) => whole.ids.includes(item.id));
  const copyGroup = whole.scene.groups!.find((group) => group.id !== groupId)!;
  assert.equal(copyGroup.name, "Stall copy");
  assert.deepEqual(
    copies.map((item) => item.groupId),
    [copyGroup.id, copyGroup.id, undefined],
  );
  assert.deepEqual(copies[0]!.position, [1.5, 0, 0.5]);
  // A second copy of the copy is numbered rather than "copy copy".
  const again = duplicateObjects(
    whole.scene,
    groupMembers(whole.scene, copyGroup.id).map((item) => item.id),
  );
  assert.ok(again.scene.groups!.some((group) => group.name === "Stall copy 2"));

  const part = duplicateObjects(grouped, ["a"]);
  assert.equal(part.scene.groups!.length, 1);
  assert.equal(part.scene.objects.at(-1)!.groupId, groupId);
});

test("copies of a long-named group still fit the name limit", () => {
  const long = "Stall ".repeat(20).trim().slice(0, maxGroupName);
  const first = copyName(long, [{ id: "a", name: long }]);
  assert.ok(first.length <= maxGroupName && first.endsWith(" copy"), first);
  const second = copyName(long, [{ id: "b", name: first }]);
  assert.ok(second.length <= maxGroupName && second.endsWith(" copy 2"), second);
  const { scene: grouped } = groupObjects(scene([object("a")]), ["a"], long);
  const copied = duplicateObjects(grouped, ["a"]).scene;
  assert.ok(copied.groups!.every((group) => group.name.length <= maxGroupName));
});

test("hiding toggles every object together", () => {
  const start = scene([object("a"), { ...object("b"), hidden: true }]);
  const hidden = setObjectsHidden(start, ["a", "b"]);
  assert.ok(hidden.objects.every((item) => item.hidden === true));
  const shown = setObjectsHidden(hidden, ["a", "b"]);
  assert.ok(shown.objects.every((item) => !("hidden" in item)));
  assert.equal(setObjectsHidden(start, ["b"], true).objects[1]!.hidden, true);
});

test("objects move, turn and scale as one piece about their centre", () => {
  const objects = [object("a", [1, 0, 0]), object("b", [3, 0, 0])];
  const center = selectionCenter(objects);
  assert.deepEqual(center, [2, 0, 0]);
  const turned = transformObjects(objects, center, { rotate: [0, Math.PI / 2, 0] });
  close(turned[0]!.position, [2, 0, 1]);
  close(turned[1]!.position, [2, 0, -1]);
  close(turned[0]!.rotation, [0, Math.PI / 2, 0]);
  const scaled = transformObjects(objects, center, { scale: 2, move: [0, 1, 0] });
  close(scaled[0]!.position, [0, 1, 0]);
  close(scaled[1]!.position, [4, 1, 0]);
  assert.equal(scaled[0]!.scale, 2);
  // Without a turn, rotations keep their exact values.
  const odd = [{ ...object("c"), rotation: [Math.PI, 0, Math.PI] as Vector }];
  assert.deepEqual(transformObjects(odd, [0, 0, 0], { move: [1, 0, 0] })[0]!.rotation, [
    Math.PI,
    0,
    Math.PI,
  ]);
});

test("list clicks: plain selects, Ctrl toggles, Shift selects a run from the last click", () => {
  const order = ["a", "b", "c", "d", "e"];
  assert.deepEqual(clickSelection(["a"], order, ["c"]), ["c"]);
  assert.deepEqual(clickSelection(["a"], order, ["c"], { toggle: true }), ["a", "c"]);
  assert.deepEqual(clickSelection(["a", "c"], order, ["c"], { toggle: true }), ["a"]);
  // The anchor stays last, so the next Shift-click runs from the same place.
  assert.deepEqual(clickSelection(["b"], order, ["d"], { range: true }), ["c", "d", "b"]);
  assert.deepEqual(clickSelection(["c", "d", "b"], order, ["a"], { range: true }), ["a", "b"]);
  // A group's row clicks all its members.
  assert.deepEqual(clickSelection(["a"], order, ["d", "e"], { toggle: true }), ["a", "d", "e"]);
});

test("viewport clicks pick a group first, then the object inside it", () => {
  const { scene: grouped } = groupObjects(scene([object("a"), object("b"), object("c")]), [
    "a",
    "b",
  ]);
  assert.deepEqual(pickObject(grouped, [], "a", false), ["a", "b"]);
  assert.deepEqual(pickObject(grouped, ["a", "b"], "a", false), ["a"]);
  assert.deepEqual(pickObject(grouped, ["c"], "a", true), ["c", "a", "b"]);
  assert.deepEqual(pickObject(grouped, ["c", "a", "b"], "b", true), ["c"]);
  assert.deepEqual(pickObject(grouped, ["c"], null, true), ["c"]);
  assert.deepEqual(pickObject(grouped, ["c"], null, false), []);
});

test("group edits are single undo steps", async () => {
  let saved = scene([object("a"), object("b")]);
  const history = createSceneHistory(
    async () => structuredClone(saved),
    async (_expected, next) => {
      saved = structuredClone(next);
    },
    () => {},
  );
  await history.edit((current) => groupObjects(current, ["a", "b"], "Pair").scene);
  await history.edit((current) => duplicateObjects(current, ["a", "b"]).scene);
  assert.equal(saved.objects.length, 4);
  assert.equal(saved.groups?.length, 2);
  await history.undo();
  assert.equal(saved.objects.length, 2);
  await history.undo();
  const groupNames = () => saved.groups?.map((group) => group.name);
  assert.equal(groupNames(), undefined);
  await history.redo();
  assert.deepEqual(groupNames(), ["Pair"]);
});

let directory: string;
let previous: string | undefined;
beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-scene-groups-"));
  process.env.CATKIT_DATA_DIR = directory;
});
afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const pack = createPack("Groups");
  const model = addModel(pack.id, "Lantern");
  addRevision(
    pack.id,
    model.id,
    fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url)),
    "sample",
    "Fixture",
  );
  const first = getPack(pack.id).scenes[0]!;
  const objects = [0, 2, 4].map((x) => ({
    ...object(crypto.randomUUID(), [x, 0, 0]),
    modelId: model.id,
  }));
  setScene(pack.id, { ...first, objects });
  return { pack, scene: getPack(pack.id).scenes[0]!, objects };
}

test("the store saves groups, drops empty ones and keeps them through a backup", async () => {
  const { pack, scene: saved, objects } = fixture();
  const ids = objects.map((item) => item.id);
  const { scene: grouped, groupId } = groupObjects(saved, ids.slice(0, 2), "Pair");
  setScene(pack.id, grouped);
  assert.deepEqual(getPack(pack.id).scenes[0]!.groups, [{ id: groupId, name: "Pair" }]);
  assert.throws(
    () => setScene(pack.id, { ...grouped, groups: [{ id: groupId, name: "" }] }),
    /too_small|at least/i,
  );

  const backup = path.join(directory, "groups.zip");
  await exportBackup(pack.id, backup);
  const restored = (await restoreBackup(backup)).scenes[0]!;
  assert.deepEqual(restored.groups, [{ id: groupId, name: "Pair" }]);
  assert.equal(restored.objects.filter((item) => item.groupId === groupId).length, 2);

  // Removing the members outside the group helpers still leaves no empty group.
  setScene(pack.id, { ...grouped, objects: grouped.objects.slice(2) });
  assert.equal(getPack(pack.id).scenes[0]!.groups, undefined);
});

test("deleting a model drops groups only its copies were in", () => {
  const { pack, scene: saved, objects } = fixture();
  const other = addModel(pack.id, "Crate");
  addRevision(
    pack.id,
    other.id,
    fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url)),
    "sample",
    "Fixture",
  );
  const crate = { ...object(crypto.randomUUID()), modelId: other.id };
  let next = { ...saved, objects: [...saved.objects, crate] };
  next = groupObjects(next, [objects[0]!.id, objects[1]!.id], "Lanterns").scene;
  const { scene: withCrate, groupId: crateGroup } = groupObjects(next, [crate.id], "Crates");
  setScene(pack.id, withCrate);
  deleteModel(pack.id, other.id);
  const after = getPack(pack.id).scenes[0]!;
  assert.deepEqual(
    after.groups?.map((group) => group.name),
    ["Lanterns"],
  );
  assert.ok(!after.objects.some((item) => item.groupId === crateGroup));
});

test("the agent groups, renames, moves, turns, scales, hides and ungroups", async () => {
  const { pack, objects } = fixture();
  const ids = objects.map((item) => item.id);
  const run = (input: unknown) =>
    arrange.execute!(
      arrangementSchema.parse({ packId: pack.id, ...(input as object) }),
      {} as never,
    );
  const created = await run({ groups: [{ objectIds: ids.slice(0, 2), name: "Market stall" }] });
  assert.ok("createdGroupIds" in created);
  const groupId = created.createdGroupIds[0]!;
  const output = arrange.toModelOutput!(created) as { value: { groups: unknown[] } };
  assert.deepEqual(output.value.groups, [{ id: groupId, name: "Market stall", count: 2 }]);

  await run({
    groups: [
      {
        groupId,
        name: "Stall",
        objectIds: [ids[2]],
        move: [0, 0, 1],
        rotate: [0, Math.PI, 0],
        scale: 2,
        hidden: true,
      },
    ],
  });
  let current = getPack(pack.id).scenes[0]!;
  assert.equal(current.groups![0]!.name, "Stall");
  // Centre (2, 0, 0): turned half way round and doubled, then moved 1 along Z.
  const positions = ids.map((id) => current.objects.find((item) => item.id === id)!.position);
  close(positions[0]!, [6, 0, 1]);
  close(positions[2]!, [-2, 0, 1]);
  assert.ok(current.objects.every((item) => item.hidden === true && item.scale === 2));

  // Copying a whole group makes a new group; copying part of one stays in it.
  const whole = await run({ duplicates: ids.map((objectId) => ({ objectId })) });
  assert.ok("createdGroupIds" in whole);
  const copyGroup = whole.createdGroupIds[0]!;
  let copies = getPack(pack.id).scenes[0]!.objects.filter((item) =>
    whole.createdObjectIds.includes(item.id),
  );
  assert.ok(copies.every((item) => item.groupId === copyGroup));
  const listed = (arrange.toModelOutput!(whole) as { value: { groups: { name: string }[] } }).value
    .groups;
  // Only the groups this call made or changed; the copied group is untouched.
  assert.deepEqual(
    listed.map((group) => group.name),
    ["Stall copy"],
  );
  const part = await run({ duplicates: [{ objectId: ids[0] }] });
  assert.ok("createdObjectIds" in part);
  assert.deepEqual(
    (arrange.toModelOutput!(part) as { value: { groups: unknown[] } }).value.groups,
    [{ id: groupId, name: "Stall", count: 4 }],
  );
  copies = getPack(pack.id).scenes[0]!.objects.filter((item) =>
    part.createdObjectIds.includes(item.id),
  );
  assert.equal(copies[0]!.groupId, groupId);
  assert.equal(getPack(pack.id).scenes[0]!.groups!.length, 2);
  await run({
    removals: [...whole.createdObjectIds, ...part.createdObjectIds],
  });

  await run({ groups: [{ groupId, ungroup: true }] });
  current = getPack(pack.id).scenes[0]!;
  assert.equal(current.groups, undefined);
  assert.ok(current.objects.every((item) => item.groupId === undefined));

  assert.throws(() => arrangementSchema.parse({ packId: pack.id, groups: [{ name: "Empty" }] }));
  await assert.rejects(async () =>
    run({ groups: [{ groupId: crypto.randomUUID(), name: "Nothing" }] }),
  );
});
