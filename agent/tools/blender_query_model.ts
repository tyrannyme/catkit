import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import {
  getPack,
  readModelBytes,
  readPackModules,
  readRevisionBlendBytes,
  readRevisionVoxBytes,
} from "../../src/main/store.ts";
import { selectedRevision } from "../../src/shared/pack.ts";
import { compactBlenderReport } from "../lib/blender-preview.ts";
import { runBlenderJob } from "../lib/blender-job.ts";
import { readablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Read the selected model in an isolated Blender scene without saving anything: run Python that prints what you need (object names, dimensions, vertex positions, materials) and get the printed text back. catkit_scene holds the same objects blender_refine_model would edit, and the code can import the pack's modules. Use this instead of saving a revision or raising an exception just to read data.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    modelId: z.string().uuid(),
    userPrompt: z.string().min(1).describe("The user's request, verbatim."),
    code: z
      .string()
      .min(1)
      .max(20_000)
      .describe("Blender Python (Z-up) that prints; changes are discarded."),
  }),
  async execute({ packId, modelId, userPrompt, code }, ctx) {
    readablePack(packId);
    const model = getPack(packId).models.find((item) => item.id === modelId);
    const revision = model && selectedRevision(model);
    if (!revision) throw new Error("This model needs a selected revision to read.");
    const sourceVox = readRevisionVoxBytes(packId, modelId, revision.id);
    const started = performance.now();
    const result = await runBlenderJob({
      ...(revision.blendPath
        ? { sourceBlend: readRevisionBlendBytes(packId, modelId, revision.id) }
        : { input: readModelBytes(packId, modelId) }),
      ...(sourceVox && { sourceVox }),
      code,
      // The pack's modules, as create and refine serve them, so a query can import them.
      modules: Object.fromEntries(
        Object.entries(readPackModules(packId)).map(([name, { code }]) => [name, code]),
      ),
      userPrompt,
      exportModel: false,
      abortSignal: ctx.abortSignal,
    });
    const { printed, ...geometry } = compactBlenderReport(result.report);
    return {
      modelId,
      revisionId: revision.id,
      printed: printed ?? "(nothing printed)",
      geometry,
      timingMs: { blender: Math.round(performance.now() - started) },
    };
  },
});
