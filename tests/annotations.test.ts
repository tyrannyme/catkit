import assert from "node:assert/strict";
import { test } from "node:test";
import {
  annotationContext,
  annotationProbePoints,
  annotationTargets,
  type AnnotationMark,
} from "../src/shared/annotations.ts";

const mark = (
  tool: AnnotationMark["tool"],
  extra: Partial<AnnotationMark> = {},
): AnnotationMark => ({
  id: tool,
  tool,
  color: "red",
  from: [0.6, 0.8],
  to: [0.2, 0.4],
  ...extra,
});

test("boxes sample their inside, circles skip the corners and notes point at nothing", () => {
  const box = annotationProbePoints(mark("rect"));
  assert.equal(box.length, 25);
  assert.ok(box.every(([x, y]) => x > 0.2 && x < 0.6 && y > 0.4 && y < 0.8));
  const circle = annotationProbePoints(mark("ellipse"));
  assert.ok(circle.length > 0 && circle.length < 25);
  assert.ok(!circle.some(([x, y]) => Math.abs(x - 0.24) < 1e-9 && Math.abs(y - 0.44) < 1e-9));
  assert.deepEqual(annotationProbePoints(mark("arrow"))[0], [0.2, 0.4]);
  assert.deepEqual(annotationProbePoints(mark("text", { text: "Taller" })), []);
});

test("targets group hits by instance, most covered first, with their parts", () => {
  assert.deepEqual(
    annotationTargets([
      { instanceId: "a", name: "Stall", part: "Roof" },
      { instanceId: "b", name: "Stall", part: "Awning" },
      null,
      { instanceId: "b", name: "Stall", part: "Awning" },
      { instanceId: "b", name: "Stall", part: "Post" },
      { name: "Lantern", part: "" },
    ]),
    [
      { instanceId: "b", name: "Stall", parts: ["Awning", "Post"] },
      { instanceId: "a", name: "Stall", parts: ["Roof"] },
      { name: "Lantern", parts: [] },
    ],
  );
});

test("the agent reads marks as numbered percentages with what they point at", () => {
  const view = { kind: "model", modelId: "m", modelName: "Stall", revisionId: "r" } as const;
  const context = annotationContext("annotations/a.png", view, [
    mark("rect", { text: "Steeper roof", targets: [{ name: "Stall", parts: ["Roof"] }] }),
    mark("arrow"),
    mark("text", { text: "Make the roof steeper", from: [0.125, 0.5], to: [0.125, 0.5] }),
  ]);
  assert.equal(context.image, "annotations/a.png");
  assert.deepEqual(context.marks, [
    {
      mark: 1,
      kind: "box",
      color: "red",
      text: "Steeper roof",
      box: [20, 40, 60, 80],
      pointsAt: [{ name: "Stall", parts: ["Roof"] }],
    },
    { mark: 2, kind: "arrow", color: "red", from: [60, 80], to: [20, 40] },
    { mark: 3, kind: "note", color: "red", text: "Make the roof steeper", at: [12.5, 50] },
  ]);
});
