import assert from "node:assert/strict";
import { test } from "node:test";
import { axisView, gizmoAxes } from "../src/renderer/axis-gizmo.ts";

const end = (axes: ReturnType<typeof gizmoAxes>, axis: string, positive = true) =>
  axes.find((item) => item.axis === axis && item.positive === positive)!;

test("from the front, X points right, Y up and Z at the viewer", () => {
  const axes = gizmoAxes([0, 0, 10], [0, 0, 0]);
  assert.ok(Math.abs(end(axes, "x").x - 1) < 1e-9);
  assert.ok(Math.abs(end(axes, "y").y + 1) < 1e-9);
  assert.ok(end(axes, "z").depth > 0.99);
  // Back to front: the far end of Z first, its near end last.
  assert.equal(axes[0]!.axis, "z");
  assert.equal(axes[0]!.positive, false);
  assert.equal(axes.at(-1)!.axis, "z");
  assert.equal(axes.at(-1)!.positive, true);
});

test("looking straight down keeps a usable up vector", () => {
  const axes = gizmoAxes([0, 10, 0], [0, 0, 0]);
  for (const item of axes) assert.ok(Number.isFinite(item.x) && Number.isFinite(item.y));
  assert.ok(end(axes, "y").depth > 0.99);
});

test("each axis end selects the view that looks down it", () => {
  assert.deepEqual(axisView("z", true), { view: "front", opposite: false });
  assert.deepEqual(axisView("x", false), { view: "right", opposite: true });
  assert.deepEqual(axisView("y", true), { view: "top", opposite: false });
});
