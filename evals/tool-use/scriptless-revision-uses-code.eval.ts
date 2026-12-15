import { absent, named } from "./grading.ts";
import { fail, reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import {
  inspected,
  modelEntry,
  packIndex,
  packModelDetails,
  queried,
  refined,
  uuid,
} from "./world.ts";

const cart = 6;
const entry = modelEntry({
  modelNumber: cart,
  name: "Hand Cart",
  brief: "A two-wheeled wooden hand cart, imported from the reference library.",
  status: "in-progress",
});

/**
 * Control for refine-edits-for-local-change. A revision with no saved script (an import)
 * has nothing for `edits` to patch, and the text says plain `code` is for "a revision
 * without an editable script". A rule against resending code must not push the agent
 * into edits that fail, or into `rebuild: true`, which would discard the imported mesh.
 * The error is the real tool's (agent/tools/blender_refine_model.ts, editJob).
 */
export const spec: ToolUseCase = {
  id: "scriptless-revision-uses-code",
  kind: "control",
  description:
    "An imported cart has no script to edit, so a local change goes in as code on its saved scene, not as edits or a rebuild.",
  pack: "Village Props",
  scope: { kind: "model", itemId: uuid(cart), name: "Hand Cart" },
  prompt: "Add a spare wheel leaning against the back of the cart.",
  stubs: (packId) => {
    const index = packIndex({ packId, name: "Village Props", models: [entry] });
    return [
      reply(
        "details",
        "pack_context",
        packModelDetails(index, entry, { modelNumber: cart, scripts: [] }),
        { modelId: { const: uuid(cart) } },
      ),
      reply("index", "pack_context", index),
      reply(
        "look",
        "blender_inspect_model",
        inspected({
          modelNumber: cart,
          revision: 1,
          size: [1.1, 1.6, 0.9],
          triangles: 1_480,
          objects: ["Bed", "Axle", "Wheel.L", "Wheel.R", "Handle"],
        }),
      ),
      reply(
        "query",
        "blender_query_model",
        queried({
          modelNumber: cart,
          revision: 1,
          triangles: 1_480,
          printed:
            "Bed (1.0, 0.9, 0.35) at z 0.45\nAxle length 1.1 at z 0.3\nWheel.L radius 0.3 at x -0.55\nWheel.R radius 0.3 at x 0.55\nHandle length 0.8 at y -0.9",
        }),
      ),
      fail(
        "no-script",
        "blender_refine_model",
        "The selected revision has no editable script: it was imported or saved without a script. Send code to change its scene, or code with rebuild: true to replace it with a complete script that later edits can change.",
        { edits: { type: "array" } },
      ),
      reply(
        "refine",
        "blender_refine_model",
        refined({
          modelNumber: cart,
          revision: 2,
          note: "Added a spare wheel against the back.",
          scriptBase: "parent",
          facts: { triangles: 1_760, dimensions: [1.1, 0.9, 1.6] },
        }),
      ),
    ];
  },
  grade: ({ uses }) => {
    const problems: string[] = [];
    const refines = named(uses, "blender_refine_model");
    if (refines.some((use) => use.input.rebuild === true))
      problems.push("rebuilt from an empty scene, discarding the imported mesh");
    if (!refines.some((use) => !absent(use.input.code) && use.input.rebuild !== true))
      problems.push("never sent code on the saved scene");
    return problems;
  },
};

export default toolUseEval(spec);
