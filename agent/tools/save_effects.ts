import { starterTable } from "../../src/shared/starter-effects.ts";
import { z } from "zod";
import { defineTool } from "../lib/define-tool.ts";
import { writablePack } from "../lib/pack-access.ts";
import { saveEffects } from "../../src/main/store.ts";
import { effectEditSchema } from "../../src/shared/effects.ts";
import { sentAs } from "../../src/shared/schema-json.ts";

export default defineTool({
  deferred: true,
  // A search shows this whole, but cuts each field's description at 120 characters.
  description: `Save or restore a versioned set of particles, trails, fire or smoke. Named rows replace whole rows. Times are ticks at 60 Hz, lengths mm, speeds mm/s, fractions thousandths.
kinds: name to {shape: ball|glow|shard|streak|ribbon, colors: 2-4 hex without # or "tint", life: [min,max], radius: [birth,death], grow?: linear|early|late, vary?, fade?, drag?, wind?, rise?: mm/s² up, stretch?: a streak's length in ticks, motion?: world|own, becomes?: kind, leaves?: {kind,every}}. A streak points along its motion in the world. For sparks on something fast give motion own, or they all point the way it goes.
effects: name to {emit: [{kind, at?, for?, every?, count?, offset?, area?, dir?, spread?: degrees, speed?: [min,max], inherit?: share of the mount's velocity, space?: world|local}], loop?, seed?}. Without for it bursts once. A trail is a ribbon in space world, with loop set and for equal to it.`,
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
