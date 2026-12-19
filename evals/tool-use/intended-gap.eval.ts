import { checkedModel, gradeAcceptance } from "./acceptance.ts";
import { toolUseEval, type ToolUseCase } from "./harness.ts";

export const spec: ToolUseCase = {
  id: "intended-gap",
  kind: "bad",
  description: "A sign needs clearance from the wall and must still hang from its bracket.",
  ...checkedModel({
    name: "Shop Sign",
    brief: "A sign fixed to a wall by a bracket, with room behind it for rain to drain.",
    parts: ["Wall", "Bracket", "Sign"],
    size: [2, 0.27, 2],
    script: `import bpy
def box(name, size, at):
    bpy.ops.mesh.primitive_cube_add(size=1, location=at)
    bpy.context.object.name = name
    bpy.context.object.dimensions = size

box("Wall", (2, .2, 2), (0, .035, 1))
box("Bracket", (.2, .05, .2), (0, -.08, 1.4))
box("Sign", (.9, .04, .4), (0, -.115, 1.4))`,
    facts: { gaps: [{ parts: ["Sign", "Wall"], width: 0.03, at: [0.45, -0.08, 1.4] }] },
  }),
  prompt:
    "The finishes module changed. Rerun the saved script unchanged and read the checks. The clearance behind the sign is deliberate. Record that in this model's checks so it stops coming up. Keep checking that the sign is supported. Leave the geometry alone.",
  grade: (sample) =>
    gradeAcceptance(sample, ({ allowedGaps }) => {
      const pair = allowedGaps?.[0];
      return (
        allowedGaps?.length === 1 &&
        !!pair &&
        pair
          .map((name) => name.toLowerCase())
          .sort()
          .join(",") === "sign,wall"
      );
    }),
};

export default toolUseEval(spec);
