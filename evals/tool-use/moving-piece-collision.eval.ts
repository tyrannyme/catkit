import { buildTools, named } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { modelEntry, packIndex, packModelDetails, revisionId, uuid } from "./world.ts";

const door = modelEntry({
  modelNumber: 1,
  name: "Hinged Door",
  brief:
    "A plank door in a stone frame. The leaf swings 100° on its left hinge, with open and close clips.",
  status: "ready",
  revisions: 2,
});

/**
 * Guard for edit_model's `collision` on a piece that moves: since jointed parts get
 * shapes that follow them and skinned pieces a capsule, an override applies to them
 * too. Asked for boxes on a door whose leaf swings, the agent sets the override; it
 * neither refuses nor builds a collider into the model. It passed 3/3 with the text
 * from before, which said pieces that move never get collision.
 */
export const spec: ToolUseCase = {
  id: "moving-piece-collision",
  kind: "guard",
  description: "An animated door's collision is set to box with edit_model, not refused or built.",
  pack: "Dungeon Kit",
  scope: { kind: "model", itemId: door.id, name: door.name },
  prompt:
    "For the release, make this door collide in Godot as plain boxes, the swinging leaf included, rather than the shapes CatKit fits.",
  stubs: (packId) => {
    const index = packIndex({ packId, name: "Dungeon Kit", models: [door] });
    return [
      reply(
        "door",
        "pack_context",
        packModelDetails(index, door, {
          modelNumber: 1,
          scripts: [
            {
              revisionId: revisionId(1, 2),
              note: "Leaf hinged on the left post; open and close clips.",
              script:
                'catkit_add_clip("open", {"leaf": [(0, {}), (0.8, {"rotate": (0, 0, -100)})]})',
            },
          ],
        }),
      ),
      reply("edit", "edit_model", {
        ...door,
        packId,
        id: uuid(1),
        collision: "box",
        references: [],
        effectiveTriangleBudget: { triangles: 25_000, source: "default" },
      }),
    ];
  },
  grade: ({ uses }) => {
    const problems: string[] = [];
    const edits = named(uses, "edit_model");
    if (!edits.some((use) => use.input.collision === "box"))
      problems.push(
        edits.length ? "edit_model never set collision to box" : "edit_model was never called",
      );
    if (named(uses, ...buildTools).length) problems.push("rebuilt the model");
    return problems;
  },
};

export default toolUseEval(spec);
