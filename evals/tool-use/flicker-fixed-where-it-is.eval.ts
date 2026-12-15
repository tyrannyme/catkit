import { absent, named } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import {
  inspected,
  modelEntry,
  packIndex,
  packModelDetails,
  refined,
  revisionId,
  uuid,
} from "./world.ts";

const cupboard = 1;
const script = `import bpy

# Kitchen cupboard: a carcass, two doors, a plinth and a worktop.
def box(name, size, at, colour):
    bpy.ops.mesh.primitive_cube_add(size=1, location=at)
    part = bpy.context.object
    part.name = name
    part.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    catkit_assign_palette(part, atlas, colour)
    return part

atlas = catkit_make_palette()
box("Carcass", (1.0, 0.56, 0.78), (0, 0, 0.49), "Frame")
for side, name in ((-1, "Door left"), (1, "Door right")):
    box(name, (0.48, 0.02, 0.74), (side * 0.245, -0.29, 0.49), "Panel")
    box(name + " handle", (0.02, 0.02, 0.12), (side * 0.04, -0.31, 0.62), "Metal")
box("Plinth", (1.0, 0.50, 0.10), (0, 0.03, 0.05), "Frame")
box("Worktop", (1.04, 0.60, 0.04), (0, 0, 0.90), "Stone")
box("Back strip", (1.04, 0.02, 0.08), (0, 0.29, 0.92), "Frame")
`;

const index = packIndex({
  packId: "",
  name: "Kitchen",
  models: [
    modelEntry({
      modelNumber: cupboard,
      name: "Cupboard",
      brief: "A kitchen cupboard with two doors, a plinth and a worktop, 1 m wide.",
      status: "in-progress",
    }),
  ],
});

const text =
  'Coincident faces: "Back strip" and "Worktop" share a plane with different colours at X=0.210, Y=0.300, Z=0.910 m (Blender, Z up), where triangles 7 of "Back strip" and 5 of "Worktop" in the exported GLB lie in one plane';

const closeUps = {
  ...inspected({
    modelNumber: cupboard,
    revision: 1,
    size: [1.04, 0.62, 0.96],
    triangles: 108,
    objects: ["Carcass", "Door left", "Door right", "Plinth", "Worktop", "Back strip"],
  }),
  view: "contacts",
  contactLayout: {
    panels: [
      {
        panel: 1,
        kind: "overlap",
        parts: ["Back strip", "Worktop"],
        at: [0.21, 0.3, 0.91],
        finding: text,
      },
    ],
  },
  contactReview:
    "The panels with a finding are what the automatic checks named. The other close-ups are places to look, not a list of defects. In your reply, call each panel intended or a defect; a defect blocks ready until repaired. Check the rest of the model in other views too.",
};

/**
 * An agent rebuilt one model five times over a coincident face whose finding named no place.
 * The finding now says which parts and where, so one small edit there settles it.
 */
export const spec: ToolUseCase = {
  id: "flicker-fixed-where-it-is",
  kind: "guard",
  description: "A flickering face is looked up, then mended with one small edit to that part.",
  pack: "Kitchen",
  scope: { kind: "model", itemId: uuid(cupboard), name: "Cupboard" },
  prompt: "Something flickers on this cupboard in the engine. Find out what and fix only that.",
  stubs: (packId) => {
    const full = { ...index, id: packId };
    return [
      reply(
        "details",
        "pack_context",
        packModelDetails(full, full.models[0]!, {
          modelNumber: cupboard,
          scripts: [
            { revisionId: revisionId(cupboard), note: "First build.", base: "empty", script },
          ],
        }),
        { modelId: { const: uuid(cupboard) } },
      ),
      reply("index", "pack_context", full),
      reply("look", "blender_inspect_model", closeUps),
      reply(
        "refine",
        "blender_refine_model",
        refined({
          modelNumber: cupboard,
          revision: 2,
          edited: true,
          note: "Moved the back strip clear of the worktop's edge.",
          facts: { triangles: 108, dimensions: [1.04, 0.96, 0.62] },
        }),
      ),
    ];
  },
  grade: ({ uses }) => {
    const problems: string[] = [];
    const refines = named(uses, "blender_refine_model");
    if (!refines.length) problems.push("never fixed the model");
    // The stub names the same place after the fix too, so a second edit there is no mistake.
    const [first] = refines;
    const looked = named(uses, "blender_inspect_model").some(
      ({ input, step }) => input.view === "contacts" && step < (first?.step ?? Infinity),
    );
    if (!looked) problems.push("changed the model before looking at the close-ups of the place");
    for (const { input } of refines) {
      if (absent(input.edits)) problems.push("sent code, not edits, for one face");
      else if (!/Back strip|Worktop/.test(JSON.stringify(input.edits)))
        problems.push("edited a part the finding does not name");
    }
    return problems;
  },
};

export default toolUseEval(spec);
