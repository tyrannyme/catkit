import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  createViewportTransform,
  moveSnap,
  type TransformChange,
} from "../src/renderer/viewport-transform.ts";

// TransformControls needs only listeners and a style on its canvas; the editor also
// listens for the window losing focus.
const listeners = { addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { window: (globalThis as { window?: unknown }).window ?? listeners });
const canvas = { ...listeners, style: {} } as unknown as HTMLCanvasElement;

function setup() {
  const committed: TransformChange[][] = [];
  const editor = createViewportTransform({
    camera: new THREE.PerspectiveCamera(),
    canvas,
    world: new THREE.Scene(),
    onStart() {},
    onBusy() {},
    async onCommit(changes) {
      committed.push(changes);
    },
    onError(error) {
      throw error;
    },
  });
  const root = (id: string, x: number, visible = true) => {
    const object = new THREE.Group();
    object.userData.instanceId = id;
    object.position.x = x;
    object.visible = visible;
    return object;
  };
  /** One drag of the gizmo's object by `dx`, through the controls' own events. */
  const drag = (dx: number) => {
    const target = editor.controls.object!;
    editor.controls.dispatchEvent({ type: "mouseDown", mode: "translate" });
    target.position.x += dx;
    editor.controls.dispatchEvent({ type: "objectChange" });
    editor.controls.dispatchEvent({ type: "mouseUp", mode: "translate" });
  };
  return { editor, committed, root, drag };
}

test("several objects move together through a pivot, hidden ones too", () => {
  const { editor, committed, root, drag } = setup();
  const shown = root("shown", 0);
  const hidden = root("hidden", 2, false);
  editor.attach([shown, hidden]);
  assert.equal(editor.controls.object, editor.pivot);
  assert.equal(editor.pivot.position.x, 1);
  drag(3);
  assert.equal(shown.position.x, 3);
  assert.equal(hidden.position.x, 5);
  assert.deepEqual(
    committed[0]!.map((change) => [change.id, change.transform.position[0]]),
    [
      ["shown", 3],
      ["hidden", 5],
    ],
  );
  editor.dispose();
});

test("a snapped move of several objects keeps them on the grid", () => {
  const { editor, root, drag } = setup();
  editor.setSnap(true);
  const one = root("one", 0);
  const two = root("two", 0.25);
  // The controls' own snap would put the pivot, at 0.125, on the grid instead.
  editor.attach([one, two]);
  assert.equal(editor.controls.translationSnap, null);
  drag(0.3);
  assert.equal(one.position.x, moveSnap);
  assert.equal(two.position.x, 2 * moveSnap);
  // One object snaps its own position, as before.
  editor.attach([one]);
  assert.equal(editor.controls.translationSnap, moveSnap);
  editor.setSnap(false);
  assert.equal(editor.controls.translationSnap, null);
  editor.dispose();
});
