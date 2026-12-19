import fs from "node:fs";
import path from "node:path";
import { toolOutput, toolOutputPart } from "eve/tools";
import { runBlenderJob, type BlenderGeometryReport, type BlenderPaintView } from "./blender-job.ts";

import { getPack, matchingTiles } from "../../src/main/store.ts";
import { inspectGlbComplexity } from "../../src/shared/glb-complexity.ts";
import { effectiveTriangleBudget } from "../../src/shared/triangle-budget.ts";
import { glbCutouts } from "./glb-cutouts.ts";
import { buildInWorld, type WorldPicture } from "./world-picture.ts";
import { inspectGlbValidation } from "./glb-validation.ts";
import {
  checksNext,
  evaluateChecks,
  rememberCheckFacts,
  unavailableChecks,
  type CheckFacts,
  type Finding,
  type ModelChecks,
} from "./model-checks.ts";

export type BlenderView =
  | "perspective"
  | "front"
  | "side"
  | "back"
  | "left"
  | "top"
  | "bottom"
  | "low"
  | "review"
  | "contacts"
  | "portrait"
  | "expressions"
  | "wireframe";

export type BlenderContactLayout = {
  coordinateOrigin: "top-left";
  imageSize: { width: number; height: number };
  panels: Array<
    {
      x: number;
      y: number;
      width: number;
      height: number;
      parts: string[];
    } & (
      | { kind: "atlas" }
      | {
          location: [number, number, number];
          camera: [number, number, number];
          kind:
            | "opening"
            | "crossing"
            | "gap"
            | "overlap"
            | "seam"
            | "junction"
            | "expression"
            | "portrait"
            | Finding["kind"];
          /** What an automatic check says of this place. */
          finding?: string;
          /** Widest measured gap in meters, for gap panels. */
          gap?: number;
        }
    )
  >;
};

export const blenderReviewLayout = {
  coordinateOrigin: "top-left",
  imageSize: { width: 1536, height: 1024 },
  panels: [
    { view: "perspective", x: 0, y: 0, width: 512, height: 512 },
    { view: "front", x: 512, y: 0, width: 512, height: 512 },
    { view: "side", x: 1024, y: 0, width: 512, height: 512 },
    { view: "back", x: 0, y: 512, width: 512, height: 512 },
    {
      view: "low",
      x: 512,
      y: 512,
      width: 512,
      height: 512,
      purpose: "Front three-quarter from below: under hems, inside cuffs and under the chin.",
    },
  ],
  thumbnail: {
    sourceView: "perspective",
    x: 1216,
    y: 704,
    width: 128,
    height: 128,
    purpose: "Check whether the silhouette remains readable at a smaller display size.",
  },
  groundPlane: "none; compare bounds.min[2] with Z=0 for ground clearance",
} as const;
export const blenderVerification =
  "Saved GLB reimported and rendered in Blender (Z-up); target engine not checked. Read the image before deciding whether the revision is ready.";

const inspectScript = () =>
  fs.readFileSync(
    path.join(process.env.CATKIT_APP_ROOT ?? process.cwd(), "scripts/blender_inspect.py"),
    "utf8",
  );

export async function renderBlenderPreview(options: {
  model: Buffer;
  userPrompt: string;
  view?: BlenderView;
  inspectAt?: number | undefined;
  /** Also measure the automatic checks' facts in the same job. */
  checks?: boolean;
  /** Close-ups of painted places to render after the view, as a second image. */
  paintViews?: BlenderPaintView[] | undefined;
  /** Places the checks named, which the contacts view shows first. */
  findings?: Finding[] | undefined;
  abortSignal?: AbortSignal | undefined;
}) {
  // Close-ups follow the ordinary views; contacts and checks jobs end before them.
  const paintViews =
    options.paintViews?.length &&
    !["contacts", "expressions", "portrait", "checks"].includes(options.view ?? "perspective")
      ? options.paintViews
      : undefined;
  const result = await runBlenderJob({
    input: options.model,
    inspectAt: options.inspectAt,
    code: `catkit_view = ${JSON.stringify(options.view ?? "perspective")}\ncatkit_checks = ${options.checks ? "True" : "False"}\n${paintViews ? `import json\ncatkit_paint_views = json.loads(${JSON.stringify(JSON.stringify(paintViews))})\n` : ""}${options.findings?.length ? `import json\ncatkit_findings = json.loads(${JSON.stringify(JSON.stringify(options.findings))})\n` : ""}${inspectScript()}`,
    userPrompt: options.userPrompt,
    exportModel: false,
    artifacts: [
      "preview.png",
      ...(options.view === "contacts" ||
      options.view === "expressions" ||
      options.view === "portrait"
        ? ["contacts.json"]
        : []),
      ...(options.checks ? ["checks.json"] : []),
    ],
    // A failed close-up render must not cost the preview itself.
    ...(paintViews ? { optionalArtifacts: ["paint.png"] } : {}),
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  });
  const facts =
    result.artifacts["checks.json"] && withCutouts(result.artifacts["checks.json"], options.model);
  if (facts) rememberCheckFacts(options.model, facts);
  const preview = result.artifacts["preview.png"];
  if (!preview) throw new Error("Blender did not produce the inspection image.");
  const previewDevice = result.blenderResult.match(
    /\[CatKit preview\] renderer=(OPTIX|METAL|HIP|ONEAPI|CUDA|CPU)/,
  )?.[1];
  return {
    report: result.report,
    previewBase64: preview.toString("base64"),
    ...(result.artifacts["paint.png"]
      ? {
          paintBase64: result.artifacts["paint.png"].toString("base64"),
          paintPanels: paintViews!.map((view) => view.label),
        }
      : {}),
    ...(previewDevice ? { previewDevice } : {}),
    ...(options.view === "review" ? { reviewLayout: blenderReviewLayout } : {}),
    ...(facts ? { checkFacts: facts } : {}),
    ...(result.artifacts["contacts.json"]
      ? {
          contactLayout: JSON.parse(
            result.artifacts["contacts.json"].toString("utf8"),
          ) as BlenderContactLayout,
        }
      : {}),
  };
}

/** The automatic checks' facts alone: no render, well under a second for most models. */
export async function measureBlenderChecks(
  model: Buffer,
  abortSignal?: AbortSignal,
): Promise<CheckFacts> {
  const result = await runBlenderJob({
    input: model,
    code: `catkit_view = "checks"\n${inspectScript()}`,
    userPrompt: "Measure the automatic checks",
    exportModel: false,
    artifacts: ["checks.json"],
    ...(abortSignal ? { abortSignal } : {}),
  });
  const facts = withCutouts(result.artifacts["checks.json"]!, model);
  rememberCheckFacts(model, facts);
  return facts;
}

/** Blender's measurements, with the cutout materials read from the GLB beside them. */
function withCutouts(json: Buffer, model: Buffer): CheckFacts {
  const facts = JSON.parse(json.toString("utf8")) as CheckFacts;
  const cutouts = glbCutouts(model);
  return cutouts.length ? { ...facts, cutouts } : facts;
}

/** The acceptance criteria the builder declared for a model, if any. */
export function modelAcceptance(packId?: string, modelId?: string) {
  if (!packId || !modelId) return undefined;
  try {
    return getPack(packId).models.find((model) => model.id === modelId)?.acceptance;
  } catch {
    return undefined;
  }
}

function modelName(packId?: string, modelId?: string) {
  if (!packId || !modelId) return undefined;
  try {
    return getPack(packId).models.find((model) => model.id === modelId)?.name;
  } catch {
    return undefined;
  }
}

/** The triangle limit a saved model is held to: its own, else the pack's, else the default. */
export function modelTriangleBudget(packId?: string, modelId?: string) {
  if (!packId || !modelId) return undefined;
  try {
    const pack = getPack(packId);
    return effectiveTriangleBudget(
      pack,
      pack.models.find((model) => model.id === modelId),
    );
  } catch {
    return undefined;
  }
}

export function compactBlenderReport(report: BlenderGeometryReport) {
  return {
    coordinateSystem: report.coordinateSystem,
    meshCount: report.meshCount,
    vertices: report.vertices,
    triangles: report.triangles,
    bounds: report.bounds,
    materialCount: report.materials.length,
    imageCount: new Set(report.materials.flatMap((material) => material.images)).size,
    meshesWithoutUV: report.objects.filter((object) => !object.uvLayers.length).length,
    warnings: report.warnings.slice(0, 8),
    warningCount: report.warnings.length,
    ...(report.clips?.length ? { clips: report.clips } : {}),
    ...(report.rigClips?.length ? { rigClips: report.rigClips } : {}),
    ...(report.clips?.length || report.rigClips?.length
      ? {
          clipsNext:
            "Play the clips in CatKit's viewport with play_model_clips and review the frames.",
        }
      : {}),
    ...(report.expressions?.length
      ? {
          expressions: report.expressions,
          expressionsNext:
            'Look at each expression beside the rest pose with blender_inspect_model view: "expressions".',
        }
      : {}),
    ...(report.printed ? { printed: report.printed } : {}),
  };
}

export function exportedGlbSummary(model: Buffer) {
  try {
    const { parts, warnings, ...summary } = inspectGlbComplexity(model);
    return {
      ...summary,
      coordinateSystem: "glTF Y-up; dimensions are X/Y/Z meters",
      totalParts: parts.length,
      warnings: warnings.slice(0, 8),
      warningCount: warnings.length,
    };
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** Called after persistence: preview failure must not hide or duplicate the saved revision. */
export async function previewSavedBlenderRevision({
  world,
  ...options
}: SavedRevision & {
  /** Also draw it in the pack's world, if the pack has one. */
  world?: boolean;
}): Promise<
  Awaited<ReturnType<typeof previewRevision>> & Partial<WorldPicture> & { worldError?: string }
> {
  const { packId, modelId, model, abortSignal } = options;
  // Side by side: Blender and the playground's renderer don't wait for each other.
  const [preview, inWorld] = await Promise.all([
    previewRevision(options),
    world && packId && modelId ? buildInWorld(packId, modelId, model, abortSignal) : undefined,
  ]);
  if (!inWorld) return preview;
  return {
    ...preview,
    ...inWorld.picture,
    timingMs: { ...preview.timingMs, world: inWorld.ms },
  };
}

interface SavedRevision {
  model: Buffer;
  report: BlenderGeometryReport;
  userPrompt: string;
  enabled: boolean;
  /** The saved model, so its declared acceptance criteria run with the automatic checks. */
  packId?: string;
  modelId?: string;
  /** Painted places the build asked to see up close (catkit_paint_surface). */
  paintViews?: BlenderPaintView[] | undefined;
  abortSignal?: AbortSignal | undefined;
}

async function previewRevision(options: SavedRevision): Promise<{
  geometry: ReturnType<typeof compactBlenderReport>;
  validation: Awaited<ReturnType<typeof inspectGlbValidation>>;
  exported: ReturnType<typeof exportedGlbSummary>;
  checks: ModelChecks & { next?: string };
  previewBase64?: string;
  paintBase64?: string;
  paintPanels?: string[];
  previewError?: string;
  previewDevice?: string;
  verification: string;
  timingMs?: { render?: number; checks?: number; world?: number };
}> {
  const geometry = compactBlenderReport(options.report);
  const validation = await inspectGlbValidation(options.model);
  const exported = exportedGlbSummary(options.model);
  const acceptance = modelAcceptance(options.packId, options.modelId);
  const triangleBudget = modelTriangleBudget(options.packId, options.modelId);
  const name = modelName(options.packId, options.modelId);
  const checked = (facts: CheckFacts) => {
    const places: Finding[] = [];
    const checks = evaluateChecks(
      facts,
      validation,
      acceptance,
      triangleBudget,
      name,
      options.model,
      places,
      acceptance?.edges && options.packId && options.modelId
        ? matchingTiles(getPack(options.packId), options.modelId)
        : undefined,
    );
    const next = checksNext(checks, places);
    return { ...checks, ...(next && { next }) };
  };
  if (!options.enabled) {
    const started = performance.now();
    // Checks need no render, so they still run when the preview is skipped.
    const checks = await measureBlenderChecks(options.model, options.abortSignal).then(
      checked,
      (cause: unknown) => unavailableChecks(cause instanceof Error ? cause.message : String(cause)),
    );
    return {
      geometry,
      validation,
      exported,
      checks,
      verification: "Preview skipped; revision is not visually verified.",
      timingMs: { checks: Math.round(performance.now() - started) },
    };
  }
  const started = performance.now();
  try {
    const preview = await renderBlenderPreview({ ...options, checks: true });
    return {
      // What the asset code printed belongs to the build, not to the preview job.
      geometry: compactBlenderReport({ ...preview.report, printed: options.report.printed ?? "" }),
      validation,
      exported,
      checks: preview.checkFacts
        ? checked(preview.checkFacts)
        : unavailableChecks("Blender returned no check measurements."),
      previewBase64: preview.previewBase64,
      ...(preview.paintBase64
        ? { paintBase64: preview.paintBase64, paintPanels: preview.paintPanels }
        : {}),
      ...(preview.previewDevice ? { previewDevice: preview.previewDevice } : {}),
      verification: blenderVerification,
      timingMs: { render: Math.round(performance.now() - started) },
    };
  } catch (error) {
    return {
      geometry,
      validation,
      exported,
      checks: unavailableChecks("The preview job failed."),
      previewError: (error instanceof Error ? error.message : String(error)).replace(
        " No revision was saved.",
        "",
      ),
      verification:
        "Revision saved, but preview failed. Keep it in-progress and inspect this revision before retrying creation or marking ready.",
    };
  }
}

export function blenderRevisionOutput<
  T extends {
    previewBase64?: string;
    worldBase64?: string;
    fitCheckBase64?: string;
    paintBase64?: string;
  },
>(result: T) {
  const { previewBase64, worldBase64, fitCheckBase64, paintBase64, ...metadata } = result;
  return toolOutput.content([
    toolOutputPart.text(
      JSON.stringify({
        ...metadata,
        ...(worldBase64
          ? {
              worldPicture: `The ${previewBase64 ? "second" : "first"} image is the pack's world with this model in it, at the size and through the camera the game shows. Judge there whether it reads, and its defects in the preview.`,
            }
          : {}),
        ...(paintBase64
          ? {
              paintCloseUps: `The image after the ${worldBase64 ? "world" : "preview"} shows close-ups of the painted places, left to right and top to bottom in paintPanels order.`,
            }
          : {}),
        ...(fitCheckBase64
          ? {
              fitCheck:
                "The last image is catkit_fit_check's overlay: green where model and drawing agree, red where the model sticks out, blue where it is missing.",
            }
          : {}),
      }),
    ),
    ...(previewBase64 ? [toolOutputPart.file(previewBase64, { mediaType: "image/png" })] : []),
    ...(worldBase64 ? [toolOutputPart.file(worldBase64, { mediaType: "image/png" })] : []),
    ...(paintBase64 ? [toolOutputPart.file(paintBase64, { mediaType: "image/png" })] : []),
    ...(fitCheckBase64 ? [toolOutputPart.file(fitCheckBase64, { mediaType: "image/png" })] : []),
  ]);
}
