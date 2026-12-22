import { toolOutput, toolOutputPart } from "eve/tools";
import { z } from "zod";
import { getPack } from "../../src/main/store.ts";
import { selectedRevision } from "../../src/shared/pack.ts";
import { gameCameraSchema } from "../../src/shared/playground-agent.ts";
import { uuid } from "../../src/shared/schema-json.ts";
import { defineTool } from "../lib/define-tool.ts";
import { readablePack } from "../lib/pack-access.ts";
import { gameCameraSheet } from "../lib/playground.ts";

export default defineTool({
  deferred: true,
  description:
    "Inspect models through a game camera at low resolution, with nearest texture sampling and no anti-aliasing. One PNG, models in rows and distances in columns. Each panel looks straight at the model's centre from the front. Give vertical fov in degrees, distances in metres and panel width and height in pixels (default 640 by 360). Up to 4096 pixels per side and 4 megapixels for the sheet.",
  inputSchema: gameCameraSchema.extend({
    packId: uuid(),
    modelIds: z.array(uuid()).min(1).max(8),
  }),
  async execute({ packId, modelIds, ...camera }, ctx) {
    readablePack(packId);
    const { models } = getPack(packId);
    const paths: string[] = [];
    const rows = modelIds.map((modelId) => {
      const model = models.find((item) => item.id === modelId);
      const revision = model && selectedRevision(model);
      if (!model || !revision)
        throw new Error(`${model?.name ?? modelId} needs a selected GLB to inspect.`);
      paths.push(revision.path);
      return { modelId, name: model.name, revisionId: revision.id };
    });
    const base64 = await gameCameraSheet(
      { packId, paths, command: { type: "game-camera", ...camera } },
      ctx.abortSignal,
    );
    return { ...camera, rows, base64 };
  },
  toModelOutput({ base64, ...layout }) {
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify(layout)),
      toolOutputPart.file(base64, { mediaType: "image/png" }),
    ]);
  },
});
