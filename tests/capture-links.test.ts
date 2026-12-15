import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pack } from "../src/shared/pack.ts";
import { splitArtifactLinks } from "../src/renderer/capture-links.ts";

const pack: Pack = {
  schemaVersion: 1,
  id: "pack",
  name: "Market",
  sample: false,
  createdAt: "",
  updatedAt: "",
  styleNotes: "",
  captures: ["captures/scene.png"],
  annotations: ["annotations/marked.png"],
  references: [
    { id: "image", name: "Concept", note: "", path: "references/concept.png", createdAt: "" },
  ],
  models: [
    {
      id: "stall",
      name: "Stall",
      brief: "",
      tags: [],
      status: "ready",
      references: [],
      revisions: [
        { id: "revision", path: "models/stall.glb", source: "blender", note: "", createdAt: "" },
      ],
      selectedRevisionId: "revision",
    },
  ],
  scenes: [],
};

test("chat links preview only paths owned by this pack", () => {
  assert.deepEqual(
    splitArtifactLinks(
      "See [scene](captures/scene.png), [stall](models/stall.glb) and [concept](references/concept.png).",
      pack,
    ),
    [
      { type: "text", text: "See " },
      { type: "image", label: "scene", path: "captures/scene.png" },
      { type: "text", text: ", " },
      { type: "model", label: "stall", modelId: "stall" },
      { type: "text", text: " and " },
      { type: "image", label: "concept", path: "references/concept.png" },
      { type: "text", text: "." },
    ],
  );
  assert.deepEqual(splitArtifactLinks("[other](captures/other.png) [local](/etc/passwd)", pack), [
    { type: "text", text: "[other](captures/other.png) [local](/etc/passwd)" },
  ]);
  assert.deepEqual(splitArtifactLinks("Saved capture: captures/scene.png.", pack), [
    { type: "text", text: "Saved capture: " },
    { type: "image", label: "View capture", path: "captures/scene.png" },
    { type: "text", text: "." },
  ]);
  assert.deepEqual(
    splitArtifactLinks("Saved `captures/scene.png`; keep `not-an-asset` as code.", pack),
    [
      { type: "text", text: "Saved " },
      { type: "image", label: "View capture", path: "captures/scene.png" },
      { type: "text", text: "; keep `not-an-asset` as code." },
    ],
  );
  assert.deepEqual(
    splitArtifactLinks("Fix this.\n\n[Annotated view](annotations/marked.png)", pack),
    [
      { type: "text", text: "Fix this.\n\n" },
      { type: "image", label: "Annotated view", path: "annotations/marked.png" },
    ],
  );
  assert.deepEqual(splitArtifactLinks("annotations/other.png", pack), [
    { type: "text", text: "annotations/other.png" },
  ]);
});

test("a film's path opens the pack's own film", () => {
  const film = { name: "Fly past", sceneId: "yard", shotId: "pass", seconds: 4, createdAt: "" };
  const filmed = { ...pack, films: [{ path: "films/a.webm", ...film }] };
  assert.deepEqual(splitArtifactLinks("[The film](films/a.webm), films/b.gif", filmed), [
    { type: "film", label: "The film", path: "films/a.webm" },
    { type: "text", text: ", films/b.gif" },
  ]);
  assert.deepEqual(splitArtifactLinks("`films/a.webm`", filmed), [
    { type: "film", label: "Fly past", path: "films/a.webm" },
  ]);
});

test("a Markdown image of a pack file becomes its preview link, not a broken image", () => {
  assert.deepEqual(
    splitArtifactLinks("Before\n\n![Approved Stall](captures/scene.png)\n\nAfter", pack),
    [
      { type: "text", text: "Before\n\n" },
      { type: "image", label: "Approved Stall", path: "captures/scene.png" },
      { type: "text", text: "\n\nAfter" },
    ],
  );
  // Images of files outside the pack stay as written.
  assert.deepEqual(splitArtifactLinks("![Elsewhere](https://example.com/a.png)", pack), [
    { type: "text", text: "![Elsewhere](https://example.com/a.png)" },
  ]);
});
