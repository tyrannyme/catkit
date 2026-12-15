import { starterMount } from "../../src/shared/starter-effects.ts";
import { z } from "zod";
import { defineTool } from "../lib/define-tool.ts";
import { readablePack } from "../lib/pack-access.ts";
import { getPack, readEffects } from "../../src/main/store.ts";
import { effectEditSchema, effectName } from "../../src/shared/effects.ts";
export default defineTool({
  deferred: true,
  description:
    "Page through effect sets or their named rows. Specify effect to read its emitters in pages.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    sceneId: z.string().uuid().optional().describe("Page through effect placements in this scene."),
    set: effectEditSchema.shape.set.optional(),
    effect: effectName.optional(),
    version: effectEditSchema.shape.restore,
    offset: z.number().int().nonnegative().default(0),
  }),
  execute({ packId, set, effect, offset, version, sceneId }) {
    readablePack(packId);
    const page = (rows: unknown[]) => ({
      total: rows.length,
      offset,
      rows: rows.slice(offset, offset + 20),
    });
    const pack = getPack(packId);
    if (sceneId) {
      const scene = pack.scenes.find((s) => s.id === sceneId);
      if (!scene) throw new Error("Unknown scene");
      return page(scene.effects ?? []);
    }
    const sets = pack.effectSets ?? [];
    if (!set)
      return page(sets.map((s) => ({ set: s.name, version: s.version, count: s.effects.length })));
    const table = readEffects(packId, set, version);
    if (effect) {
      const row = table.effects[effect];
      if (!row?.emit) throw new Error("Unknown effect");
      const { emit, ...fields } = row;
      return {
        ...fields,
        mount: starterMount(table, effect),
        review: sets.find((s) => s.name === set && (!version || s.version === version))?.reviews?.[
          effect
        ],
        ...page(emit),
      };
    }
    return {
      version: version ?? sets.find((s) => s.name === set)?.version,
      ...page([
        ...Object.entries(table.effects).map(([name, { emit, ...row }]) => ({
          effect: name,
          mount: starterMount(table, name),
          ...row,
          emitters: emit.length,
        })),
        ...Object.entries(table.kinds).map(([kind, row]) => ({ kind, ...row })),
      ]),
    };
  },
});
