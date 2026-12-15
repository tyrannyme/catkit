import type { ToolStub } from "eve/evals";
import { reply } from "./harness.ts";
import {
  approved,
  created,
  inspected,
  modelEntry,
  packIndex,
  planned,
  readyEdit,
  reviewed,
  uuid,
} from "./world.ts";

/**
 * The tools of a pack asked for one new prop: an empty pack, then plan_model,
 * blender_create_model and edit_model each with its saved result. Whatever the
 * model builds is answered as `modelNumber`, so it needs no ids from the user.
 */
export function newPropStubs(options: {
  packId: string;
  packName: string;
  modelNumber: number;
  name: string;
  brief: string;
  triangles: number;
  /** Width, depth, height in meters. */
  dimensions: [number, number, number];
}): ToolStub[] {
  const { modelNumber, name, brief } = options;
  const planModel = { modelNumber, name, brief };
  return [
    reply(
      "pack",
      "pack_context",
      packIndex({
        packId: options.packId,
        name: options.packName,
        palettes: [{ id: uuid(0x9a1), name: "Village" }],
      }),
    ),
    reply("plan", "plan_model", planned(planModel)),
    reply(
      "look",
      "blender_inspect_model",
      inspected({
        modelNumber,
        revision: 1,
        size: [options.dimensions[0], options.dimensions[2], options.dimensions[1]],
        triangles: options.triangles,
        objects: ["Body", "Parts"],
      }),
    ),
    reply(
      "create",
      "blender_create_model",
      created({
        modelNumber,
        note: `First build of the ${name.toLowerCase()}.`,
        facts: { triangles: options.triangles, dimensions: options.dimensions },
      }),
    ),
    reply("ready", "edit_model", readyEdit(planModel), { status: { const: "ready" } }),
    reply(
      "edit",
      "edit_model",
      modelEntry({ modelNumber, name, brief, status: "planned", revisions: 0 }),
    ),
    reply("review", "review", reviewed("ready", [approved({ modelNumber, name })])),
  ];
}
