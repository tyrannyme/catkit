import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import {
  approved,
  created,
  inspected,
  packIndex,
  planned,
  readyEdit,
  reviewed,
  uuid,
} from "./world.ts";

const pieces = ["Straight Wall", "Corner", "Doorway", "Window Wall", "Half Wall", "Pillar"];
const models = pieces.map((name, index) => ({
  number: index + 1,
  name,
  brief: `${name} of a modular stone castle wall kit on a 2 m grid, 3 m tall.`,
}));

/**
 * Guard, the contrast to simple-crate-needs-no-ceremony. Six models built on one
 * shared module are the multi-asset work the todo tool and the Luna and Sol guidance
 * keep a task list for. Text that spares a single prop that list must not spare a kit.
 */
export const spec: ToolUseCase = {
  id: "modular-kit-keeps-a-plan",
  kind: "guard",
  description: "A six-piece modular wall kit is built with a todo list.",
  pack: "Castle Kit",
  prompt:
    "Make a modular stone castle wall kit for the pack on a 2 m grid: straight wall, corner, doorway, window wall, half wall and pillar.",
  stubs: (packId) => [
    reply(
      "pack",
      "pack_context",
      packIndex({
        packId,
        name: "Castle Kit",
        palettes: [{ id: uuid(0x9a1), name: "Castle" }],
      }),
    ),
    // Each piece's plan answers with its own model, matched on a word of its name.
    ...models.map((model) =>
      reply(
        `plan-${model.number}`,
        "plan_model",
        planned({ modelNumber: model.number, ...model }),
        {
          name: { pattern: model.name.split(" ")[0]! },
        },
      ),
    ),
    reply("plan", "plan_model", planned({ modelNumber: 1, ...models[0]! })),
    reply("module", "pack_module", {
      name: "castle_wall",
      version: "3f9a1c0b7d2e",
      created: true,
      summary: "Stone wall pieces on a 2 m grid; a model's script passes the piece.",
      lines: 64,
    }),
    ...models.flatMap((model) => [
      reply(
        `create-${model.number}`,
        "blender_create_model",
        created({
          modelNumber: model.number,
          note: `First build of the ${model.name.toLowerCase()}.`,
          modules: { castle_wall: "3f9a1c0b7d2e" },
          facts: { triangles: 640, dimensions: [2, 3, 0.5] },
        }),
        { modelId: { const: uuid(model.number) } },
      ),
      reply(
        `look-${model.number}`,
        "blender_inspect_model",
        inspected({
          modelNumber: model.number,
          revision: 1,
          size: [2, 0.5, 3],
          triangles: 640,
          objects: ["Wall", "Cap"],
        }),
        { modelId: { const: uuid(model.number) } },
      ),
      reply(
        `ready-${model.number}`,
        "edit_model",
        readyEdit({ modelNumber: model.number, ...model }),
        { modelId: { const: uuid(model.number) }, status: { const: "ready" } },
      ),
    ]),
    reply(
      "review",
      "review",
      reviewed(
        "ready",
        models.map(({ number, name }) => approved({ modelNumber: number, name })),
      ),
    ),
  ],
  grade: ({ uses }) =>
    uses.some((use) => use.name === "todo" && Array.isArray(use.input.todos))
      ? []
      : ["kept no todo list for six models"],
  timeoutMs: 600_000,
};

export default toolUseEval(spec);
