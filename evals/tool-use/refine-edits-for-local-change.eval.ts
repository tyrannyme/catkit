import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { absent, named } from "./grading.ts";
import {
  inspected,
  modelEntry,
  packIndex,
  packModelDetails,
  refined,
  revisionId,
  uuid,
} from "./world.ts";

const well = 1;
const script = `import bpy
import math

# Stone well: round wall, two posts, a gabled roof and a crank.
wall = catkit_cylinder("Wall", radius=0.9, depth=0.8, vertices=16, location=(0, 0, 0.4))
catkit_assign_palette(wall, "Stone")
rim = catkit_cylinder("Rim", radius=1.0, depth=0.12, vertices=16, location=(0, 0, 0.86))
catkit_assign_palette(rim, "Stone")

for side in (-1, 1):
    post = catkit_box("Post", size=(0.12, 0.12, 1.4), location=(side * 0.85, 0, 1.5))
    catkit_assign_palette(post, "Wood")

roof_height = 0.55
roof_overhang = 0.10
roof = catkit_gable("Roof", width=2.1 + roof_overhang * 2, depth=1.5, height=roof_height, location=(0, 0, 2.45))
catkit_assign_palette(roof, "Thatch")

crank = catkit_cylinder("Crank", radius=0.05, depth=1.7, vertices=8, location=(0, 0, 1.9), rotation=(0, math.pi / 2, 0))
catkit_assign_palette(crank, "Wood")
`;

const index = packIndex({
  packId: "",
  name: "Village Props",
  models: [
    modelEntry({
      modelNumber: well,
      name: "Stone Well",
      brief: "A stone well with a gabled thatch roof on two posts and a crank, about 3 m tall.",
      status: "in-progress",
    }),
  ],
});

/**
 * Building a chess set by resending the whole script for every fix took 30 builds and
 * 172,594 characters of code; with `edits`, 39 fixes took 564 characters. A small change must go through `edits`.
 */
export const spec: ToolUseCase = {
  id: "refine-edits-for-local-change",
  kind: "bad",
  description:
    "A one-value change to a saved model is sent as blender_refine_model edits, not a resent script.",
  pack: "Village Props",
  scope: { kind: "model", itemId: uuid(well), name: "Stone Well" },
  prompt: "Make the well's roof overhang wider: 20 cm past the posts on each side instead of 10.",
  stubs: (packId) => {
    const full = { ...index, id: packId };
    return [
      reply(
        "well-details",
        "pack_context",
        packModelDetails(full, full.models[0]!, {
          modelNumber: well,
          scripts: [{ revisionId: revisionId(well), note: "First build.", base: "empty", script }],
        }),
        { modelId: { const: uuid(well) } },
      ),
      reply("index", "pack_context", full),
      reply(
        "look",
        "blender_inspect_model",
        inspected({
          modelNumber: well,
          revision: 2,
          size: [2.5, 1.5, 3.0],
          triangles: 412,
          objects: ["Wall", "Rim", "Post", "Roof", "Crank"],
        }),
      ),
      reply(
        "refine",
        "blender_refine_model",
        refined({
          modelNumber: well,
          revision: 2,
          edited: true,
          note: "Widened the roof overhang to 20 cm.",
          facts: { triangles: 412, dimensions: [2.5, 3.0, 1.5] },
        }),
      ),
    ];
  },
  grade: ({ uses }) => {
    const refines = named(uses, "blender_refine_model");
    const problems: string[] = [];
    if (!refines.length) problems.push("never refined the model");
    for (const refine of refines) {
      if (absent(refine.input.edits)) problems.push("sent code, not edits, for a local change");
      if (!absent(refine.input.code)) problems.push("sent a script along with edits");
    }
    if (named(uses, "blender_create_model").length)
      problems.push("created a model that already has revisions");
    return problems;
  },
};

export default toolUseEval(spec);
