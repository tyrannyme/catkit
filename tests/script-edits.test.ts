import assert from "node:assert/strict";
import { test } from "node:test";
import { applyScriptEdits, maxEditedScriptLength } from "../agent/lib/script-edits.ts";

const script = `import bpy

def post(name, x):
    bpy.ops.mesh.primitive_cube_add(location=(x, 0, 0.5))
    bpy.context.object.name = name

post("Post left", -1)
post("Post right", 1)
`;

test("edits apply in order, each to the result of the ones before", () => {
  const edited = applyScriptEdits(script, [
    { oldText: 'post("Post left", -1)', newText: 'post("Post left", -1.2)' },
    {
      oldText: 'post("Post left", -1.2)\n',
      newText: 'post("Post left", -1.2)\npost("Post mid", 0)\n',
    },
    { oldText: "import bpy\n\n", newText: "" },
  ]);
  assert.equal(
    edited,
    `def post(name, x):
    bpy.ops.mesh.primitive_cube_add(location=(x, 0, 0.5))
    bpy.context.object.name = name

post("Post left", -1.2)
post("Post mid", 0)
post("Post right", 1)
`,
  );
});

test("unmatched text names the edit and quotes the nearest script lines", () => {
  assert.throws(
    () =>
      applyScriptEdits(script, [
        { oldText: 'post("Post right", 1)', newText: 'post("Post right", 2)' },
        // Wrong indentation: the line exists, but not as written.
        {
          oldText: "      bpy.ops.mesh.primitive_cube_add(location=(x, 0, 0.5))",
          newText: "  pass",
        },
      ]),
    (error: Error) => {
      assert.match(error.message, /^Edit 2 of 2: oldText was not found after the earlier edits/);
      assert.match(error.message, /near line 4 reads:\n {4}bpy\.ops\.mesh\.primitive_cube_add/);
      assert.match(error.message, /Nothing was run or saved/);
      return true;
    },
  );
  assert.throws(
    () => applyScriptEdits(script, [{ oldText: "make_roof()", newText: "" }]),
    /None of its lines appear in the script; reread it with pack_context/,
  );
});

test("ambiguous text lists where it matches", () => {
  assert.throws(
    () => applyScriptEdits(script, [{ oldText: "post(", newText: "add_post(" }]),
    /Edit 1 of 1: oldText matches 3 places, at lines 3, 7, 8\. Include more surrounding lines/,
  );
});

test("edits must change the script and keep it within the limit", () => {
  assert.throws(
    () => applyScriptEdits(script, [{ oldText: "import bpy", newText: "import bpy" }]),
    /leave the script unchanged/,
  );
  assert.throws(
    () =>
      applyScriptEdits(script, [
        { oldText: "import bpy", newText: `import bpy\n# ${"x".repeat(maxEditedScriptLength)}` },
      ]),
    /over the 40000 limit/,
  );
});
