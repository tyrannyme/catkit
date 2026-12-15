import { starterTable } from "../../src/shared/starter-effects.ts";
import { z } from "zod";
import { defineTool } from "../lib/define-tool.ts";
import { writablePack } from "../lib/pack-access.ts";
import { saveEffects } from "../../src/main/store.ts";
import { effectEditSchema } from "../../src/shared/effects.ts";
import { sentAs } from "../../src/shared/schema-json.ts";

export default defineTool({
  deferred: true,
  description:
    "Save or restore a versioned set of particles, trails, fire or smoke. Named rows replace whole rows. Use the effects guide for the table format.",
  inputSchema: effectEditSchema.extend({
    starter: z
      .boolean()
      .optional()
      .describe("Copy the eight starter effects before applying these rows."),
    packId: z.string().uuid(),
    kinds: sentAs(effectEditSchema.shape.kinds.clone(), {
      type: "object",
      description: "Name to {shape,colors,life,radius,...}",
    }),
    effects: sentAs(effectEditSchema.shape.effects.clone(), {
      type: "object",
      description: "Name to {emit:[{kind,...}],loop?,seed?}",
    }),
  }),
  execute({ packId, starter, ...edit }) {
    writablePack(packId);
    if (starter) {
      edit.kinds = { ...starterTable.kinds, ...edit.kinds };
      edit.effects = { ...starterTable.effects, ...edit.effects };
    }
    return saveEffects(packId, edit);
  },
});
