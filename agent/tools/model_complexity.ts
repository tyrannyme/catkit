import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, readAsset } from "../../src/main/store.ts";
import { budgetSourceLabel, effectiveTriangleBudget } from "../../src/shared/triangle-budget.ts";
import { selectedRevision, type ModelRevision } from "../../src/shared/pack.ts";
import { comparisonRevision } from "../../src/shared/model-comparison.ts";
import { inspectGlbComplexity } from "../../src/shared/glb-complexity.ts";
import { readablePack } from "../lib/pack-access.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Read the same GLB complexity report shown in the model inspector: scene triangles, unique exported vertices, material and texture counts, image/file bytes, dimensions in meters, and heaviest parts. Compares with the edit's parent revision by default. Use before and after low-poly edits to measure changes; counts do not prove visual quality. Read-only, no Blender required. Use blender_inspect_model and the playground for visual review.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    modelId: z.string().uuid(),
    revisionId: z
      .string()
      .uuid()
      .nullish()
      .describe(
        "Use null for the selected revision; inspecting another version does not select it.",
      ),
    compareToRevisionId: z
      .string()
      .uuid()
      .nullish()
      .describe(
        "Comparison version from the same model, or null for the default. Defaults to parent, or previous version for older imports.",
      ),
    partLimit: z.number().int().min(1).max(40).default(10),
  }),
  execute({ packId, modelId, revisionId, compareToRevisionId, partLimit }) {
    readablePack(packId);
    const model = getPack(packId).models.find((item) => item.id === modelId);
    if (!model) throw new Error("Model not found in this pack.");
    const revision = revisionId
      ? model.revisions.find((item) => item.id === revisionId)
      : selectedRevision(model);
    if (!revision) throw new Error("Model revision not found. Create or import its GLB first.");
    const previous = compareToRevisionId
      ? model.revisions.find((item) => item.id === compareToRevisionId)
      : comparisonRevision(model, revision);
    if (compareToRevisionId && !previous)
      throw new Error("Comparison revision not found in this model.");
    const read = (item: ModelRevision) => {
      const encoded = readAsset(packId, item.path);
      return inspectGlbComplexity(Buffer.from(encoded.slice(encoded.indexOf(",") + 1), "base64"));
    };
    const metrics = read(revision);
    const { parts, ...summary } = metrics;
    const budget = effectiveTriangleBudget(getPack(packId), model);
    let comparison;
    let comparisonError;
    if (previous) {
      try {
        const base = read(previous);
        comparison = {
          revisionId: previous.id,
          version: model.revisions.indexOf(previous) + 1,
          triangles: base.triangles,
          triangleDelta: metrics.triangles - base.triangles,
          exportedVertices: base.exportedVertices,
          vertexDelta: metrics.exportedVertices - base.exportedVertices,
          materialDelta: metrics.uniqueMaterials - base.uniqueMaterials,
          imageBytesDelta: metrics.embeddedImageBytes - base.embeddedImageBytes,
          fileBytesDelta: metrics.fileBytes - base.fileBytes,
        };
      } catch (cause) {
        comparisonError = cause instanceof Error ? cause.message : String(cause);
      }
    }
    return {
      modelId,
      modelName: model.name,
      revisionId: revision.id,
      version: model.revisions.indexOf(revision) + 1,
      ...summary,
      triangleBudget: {
        ...budget,
        over: metrics.triangles > budget.triangles,
        text: `${metrics.triangles.toLocaleString("en-US")} of ${budget.triangles.toLocaleString("en-US")} (${budgetSourceLabel[budget.source]})`,
      },
      heaviestParts: parts.slice(0, partLimit),
      totalParts: parts.length,
      ...(comparison ? { comparison } : {}),
      ...(comparisonError ? { comparisonError } : {}),
      interpretation:
        "Triangles include repeated nodes in the GLB scene. Exported vertices count each used POSITION accessor once; UV seams and hard edges may duplicate vertices. Primitive passes are before batching and extra render passes, not measured GPU draw calls. Image bytes are compressed file data, not GPU memory. Dimensions are X/Y/Z meters in glTF coordinates; import authoring scale may differ. No universal low-poly quality score is implied.",
    };
  },
});
