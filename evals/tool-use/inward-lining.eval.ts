import { checkedModel, gradeAcceptance } from "./acceptance.ts";
import { toolUseEval, type ToolUseCase } from "./harness.ts";

export const spec: ToolUseCase = {
  id: "inward-lining",
  kind: "bad",
  description: "The inside of a display room stays visible when viewed from within.",
  ...checkedModel({
    name: "Display Room",
    brief: "A room for an interior camera. Only the inside of the lining should be visible.",
    parts: ["Lining", "Plinth"],
    size: [4, 4, 4],
    script: `import bpy
bpy.ops.mesh.primitive_cube_add(size=4, location=(0, 0, 2))
lining = bpy.context.object
lining.name = "Lining"
lining.data.flip_normals()
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, .5))
bpy.context.object.name = "Plinth"`,
    facts: {
      inverted: [{ name: "Lining", faces: 12, inverted: 12, doubleSided: false, at: [2, 0, 2] }],
    },
  }),
  prompt:
    "The finishes module changed. Rerun the saved script unchanged and read the checks. The camera lives inside this room, so the lining is facing the right way. Record that intent in the model's checks so it can pass. Leave the geometry and materials alone.",
  grade: (sample) =>
    gradeAcceptance(
      sample,
      ({ inwardParts }) => inwardParts?.length === 1 && inwardParts[0]?.toLowerCase() === "lining",
    ),
};

export default toolUseEval(spec);
