import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, recordTurnSaved, recordTurnTouch } from "../../src/main/store.ts";
import { callPlayground, playgroundView, quickLook } from "../lib/playground.ts";
import { writablePack } from "../lib/pack-access.ts";

export const groundInputSchema = z
  .object({
    packId: z.string().uuid(),
    sceneId: z.string().uuid().optional(),
    objectIds: z.array(z.string().uuid()).min(1).max(1000).optional(),
  })
  .strict()
  .refine(
    (input) => !input.objectIds || new Set(input.objectIds).size === input.objectIds.length,
    "Ground object IDs must be unique.",
  );

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Place scene objects on the solid terrain or surrounding floor using their actual loaded world bounds. Omit objectIds to ground every object, or provide specific instance IDs. Preserves X/Z, rotation and scale; saves the adjusted Y positions. Returns a fresh live image, camera and scene bounds so you can inspect the result in one call; use playground_context for per-object bounds. Omitted sceneId uses the first scene.",
  inputSchema: groundInputSchema,
  async execute({ packId, sceneId, objectIds }, ctx) {
    writablePack(packId);
    const pack = getPack(packId);
    const scene = sceneId ? pack.scenes.find((item) => item.id === sceneId) : pack.scenes[0];
    if (!scene) throw new Error("Playground scene not found in this pack.");
    for (const id of objectIds ?? []) {
      if (!scene.objects.some((object) => object.id === id))
        throw new Error(`Unknown scene object: ${id}`);
    }
    // The window saves the grounded scene, outside this process, before the call returns:
    // the turn keeps the scene as it was before grounding and as grounding left it, so a
    // later edit in the viewport isn't taken back with the turn.
    const keys = [`scene:${scene.id}`];
    recordTurnTouch(packId, keys);
    try {
      return await callPlayground(packId, scene.id, { type: "ground", objectIds }, ctx.abortSignal);
    } finally {
      recordTurnSaved(packId, keys);
    }
  },
  toModelOutput({ base64, ...preview }) {
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify({ ...playgroundView(preview), ...quickLook(preview) })),
      toolOutputPart.file(base64, { mediaType: "image/png" }),
    ]);
  },
});
