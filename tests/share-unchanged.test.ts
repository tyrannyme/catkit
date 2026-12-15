import assert from "node:assert/strict";
import { test } from "node:test";
import { shareUnchanged } from "../src/shared/share-unchanged.ts";

const pack = () => ({
  id: "pack",
  models: [
    { id: "a", name: "Anvil", tags: ["iron"] },
    { id: "b", name: "Bellows", tags: [] },
    { id: "c", name: "Crate", tags: ["wood"] },
  ],
  scenes: [{ id: "s", objects: [{ id: "o", position: [0, 1, 2] }] }],
  threads: [{ id: "t", spend: 1 }],
});

test("an equal read returns the previous object", () => {
  const previous = pack();
  assert.equal(shareUnchanged(previous, pack()), previous);
});

test("a change keeps the identity of everything else", () => {
  const previous = pack();
  const next = pack();
  next.threads[0]!.spend = 2;
  const shared = shareUnchanged(previous, next);
  assert.deepEqual(shared, next);
  assert.notEqual(shared, previous);
  assert.equal(shared.models, previous.models);
  assert.equal(shared.scenes, previous.scenes);
  assert.notEqual(shared.threads, previous.threads);
});

test("a changed item keeps its unchanged siblings", () => {
  const previous = pack();
  const next = pack();
  next.models[1]!.name = "Big bellows";
  const shared = shareUnchanged(previous, next);
  assert.deepEqual(shared, next);
  assert.notEqual(shared.models, previous.models);
  assert.equal(shared.models[0], previous.models[0]);
  assert.notEqual(shared.models[1], previous.models[1]);
  assert.equal(shared.models[2], previous.models[2]);
});

test("removing, adding and moving items matches them by id", () => {
  const previous = pack();
  const removed = pack();
  removed.models.splice(0, 1);
  const afterRemoval = shareUnchanged(previous, removed);
  assert.deepEqual(afterRemoval, removed);
  assert.equal(afterRemoval.models[0], previous.models[1]);
  assert.equal(afterRemoval.models[1], previous.models[2]);

  const added = pack();
  added.models.push({ id: "d", name: "Drum", tags: [] });
  const afterAdding = shareUnchanged(previous, added);
  assert.deepEqual(afterAdding, added);
  assert.equal(afterAdding.models[0], previous.models[0]);

  const moved = pack();
  moved.models.reverse();
  const afterMoving = shareUnchanged(previous, moved);
  assert.deepEqual(afterMoving, moved);
  assert.notEqual(afterMoving.models, previous.models);
  assert.equal(afterMoving.models[0], previous.models[2]);
});

test("added and removed keys count as changes", () => {
  const previous: { id: string; hidden?: boolean | undefined } = { id: "o" };
  const added = shareUnchanged(previous, { id: "o", hidden: true });
  assert.deepEqual(added, { id: "o", hidden: true });
  const undefinedKey = shareUnchanged(previous, { id: "o", hidden: undefined });
  assert.notEqual(undefinedKey, previous);
  const before = { id: "o", hidden: true };
  assert.deepEqual(shareUnchanged<{ id: string; hidden?: boolean }>(before, { id: "o" }), {
    id: "o",
  });
});

test("arrays and objects of different kinds are not mixed up", () => {
  assert.deepEqual(shareUnchanged<unknown>({ 0: "a" }, ["a"]), ["a"]);
  assert.deepEqual(shareUnchanged<unknown>(["a"], { 0: "a" }), { 0: "a" });
  assert.equal(shareUnchanged<unknown>(null, 1), 1);
  assert.equal(shareUnchanged<unknown>({ a: 1 }, null), null);
});
