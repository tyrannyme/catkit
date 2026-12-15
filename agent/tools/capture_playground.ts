import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, saveCapture } from "../../src/main/store.ts";
import { callPlayground, playgroundView } from "../lib/playground.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Render the live playground as a clean PNG without editor helpers and save it to this pack's capture gallery/export. Returns the actual image as vision input plus its saved path, camera, and scene bounds. Waits for assets and transforms to settle; fails instead of saving an incomplete scene. Frame and inspect the composition first.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    sceneId: z.string().uuid().optional(),
    width: z.number().int().min(64).max(4096).default(1280),
    height: z.number().int().min(64).max(4096).default(960),
  }),
  async execute({ packId, sceneId, width, height }, ctx) {
    writablePack(packId);
    const pack = getPack(packId);
    const scene = sceneId ? pack.scenes.find((scene) => scene.id === sceneId) : pack.scenes[0];
    if (!scene) throw new Error("Playground scene not found in this pack.");
    const result = await callPlayground(
      packId,
      scene.id,
      { type: "capture", width, height },
      ctx.abortSignal,
    );
    ctx.abortSignal?.throwIfAborted();
    const saved = saveCapture(packId, result.base64, scene.id);
    return { ...result, path: saved.captures.at(-1)! };
  },
  toModelOutput({ base64, ...capture }) {
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify(playgroundView(capture))),
      toolOutputPart.file(base64, { mediaType: "image/png" }),
    ]);
  },
});
