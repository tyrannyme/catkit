import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { moduleImporters } from "../../../agent/lib/pack-modules.ts";
import type { ModelChecks } from "../../../agent/lib/model-checks.ts";
import { getPack } from "../../main/store.ts";
import { CatkitError, errorInfo } from "../../shared/errors.ts";
import { nearest } from "../../shared/nearest.ts";
import type { Target } from "../claims.ts";
import { failsChecks, operation, shortLength, type Output, type Run } from "../operation.ts";
import { inWorker } from "../worker.ts";

/** Previews on one sheet: past this they get too small to judge. */
const perSheet = 12;

interface Build {
  modelId: string;
  name: string;
  operation: string;
  input: Record<string, unknown>;
}

/** Models whose selected version was built with an older version of the module. */
function outdatedModels(packId: string, module: string): Build[] {
  const pack = getPack(packId);
  const modules = pack.modules ?? [];
  if (!modules.some(({ name }) => name === module))
    throw new CatkitError(
      "not_found",
      `No module ${JSON.stringify(module)}.`,
      "Use one of the candidates' names.",
      { candidates: nearest(module, modules, ({ name }) => name).map(({ name }) => ({ name })) },
    );
  return moduleImporters(pack, module)
    .filter(({ outdated }) => outdated)
    .map(({ modelId, name }) => ({
      modelId,
      name,
      operation: "blender_refine_model",
      input: { edits: [], note: `Rebuilt with the changed ${module} module` },
    }));
}

/** The lines of a full build result that matter when there are many. */
function short({ data }: Output) {
  const { revisionId, geometry, checks, previewError } = data as {
    revisionId: string;
    geometry: { triangles: number; bounds: { size: number[] }; printed?: string };
    checks: ModelChecks;
    previewError?: string;
  };
  return {
    revisionId,
    triangles: geometry.triangles,
    size: geometry.bounds.size.map(shortLength),
    checks: checks.status,
    ...(checks.errors.length && { errors: checks.errors.slice(0, 4) }),
    ...(checks.reason && { reason: checks.reason }),
    ...(previewError && { previewError }),
    ...(geometry.printed && { printed: geometry.printed.slice(-300) }),
  };
}

async function buildAll(packId: string, builds: Build[], preview: boolean, run: Run) {
  const previews = new Map<number, string>();
  const results: Record<string, unknown>[] = [];
  let checksFailed = 0;
  const queue = builds.entries();
  let done = 0;
  // One more than there are Blenders, so the next script is ready when one is free.
  const lanes = run.services.scheduler.capacity("blender") + 1;
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      for (const [index, { modelId, name, operation, input }] of queue) {
        const head = { number: index + 1, modelId, name };
        try {
          const output = await run.perform(operation, { packId, modelId, preview, ...input });
          const image = output.images?.[0];
          if (image && "bytes" in image) {
            const file = path.join(run.folder, `${modelId}.png`);
            fs.writeFileSync(file, image.bytes);
            previews.set(index, file);
          }
          results[index] = { ...head, ...short(output) };
          if (failsChecks(output.data)) checksFailed += 1;
        } catch (cause) {
          run.signal.throwIfAborted();
          const { code, message, next } = errorInfo(cause);
          // Without Blender every other build fails the same way.
          if (code === "blender_missing") throw cause;
          // A script's own mistake needs no advice beyond the one at the end.
          const error = {
            code,
            message: message.slice(0, 900),
            ...(code !== "failed" && { next }),
          };
          results[index] = { ...head, error };
        }
        run.progress((done += 1), builds.length, name);
      }
    }),
  );
  const numbered = [...previews].sort(([a], [b]) => a - b);
  const images: { path: string; shows: number[] }[] = [];
  for (let start = 0; start < numbered.length; start += perSheet) {
    const part = numbered.slice(start, start + perSheet);
    const sheet = path.join(run.folder, `sheet-${images.length + 1}.png`);
    const shows = part.map(([index]) => index + 1);
    await inWorker("sheet", [
      part.map(([, file]) => file),
      sheet,
      {
        columns: Math.min(4, Math.ceil(Math.sqrt(part.length))),
        width: 384,
        height: 384,
        numbers: shows,
      },
    ]);
    images.push({ path: sheet, shows });
  }
  const failed = results.filter((item) => item.error).length;
  return {
    passed: !failed && !checksFailed,
    data: {
      built: results.length - failed,
      failed,
      ...(checksFailed && { checksFailed }),
      models: results,
      ...(images.length && {
        sheets: images.map(({ shows }) => `Previews by number: ${shows[0]}-${shows.at(-1)}`),
      }),
      ...((failed || checksFailed) && {
        next: [
          failed && "The failed ones saved nothing: correct their code and build those again.",
          checksFailed &&
            'blender_inspect_model { view: "contacts" } shows the places a model\'s errors name up close.',
        ]
          .filter(Boolean)
          .join(" "),
      }),
    },
    images: images.map(({ path }) => ({ path })),
  };
}

export const buildOperations = [
  operation({
    name: "build_models",
    summary: "Build many models in one call, or rebuild what a changed module affects",
    description:
      "Build many models in one call: models with each one's code, or module to rebuild every model made with an older version of it. Each succeeds or fails alone. Returns a short line per model and numbered preview sheets. A model that has versions is rebuilt from an empty scene.",
    kind: "blender",
    listed: true,
    cli: { path: "model build-many" },
    examples: {
      models: [
        { model: "Crate", code: "from market_parts import crate\ncrate()", note: "First build" },
      ],
    },
    input: z.object({
      packId: z.string().uuid(),
      models: z
        .array(
          z.object({
            model: z.string().uuid().describe("Name or ID."),
            code: z.string().min(1).max(20_000).describe("Or @file, a script's path."),
            note: z.string().min(1).default("Built in bulk"),
            paletteId: z
              .string()
              .uuid()
              .optional()
              .describe("Name or ID; the pack's only palette if left out."),
            referenceIds: z.array(z.string().uuid()).max(4).default([]),
          }),
        )
        .min(1)
        .max(100)
        .optional()
        .describe("Planned models with their whole scripts, usually a few lines calling a module."),
      module: z.string().optional().describe("Instead of models: the changed module's name."),
      preview: z.boolean().default(true).describe("Render each model."),
    }),
    targets: (input): Target[] =>
      input.models
        ? (input.models as { model: string }[]).map(({ model: id }) => ({ kind: "model", id }))
        : outdatedModels(input.packId as string, String(input.module)).map(({ modelId: id }) => ({
            kind: "model",
            id,
          })),
    async run({ packId, models, module, preview }, run) {
      if (!models === !module) throw new CatkitError("bad_input", "Send one of models or module.");
      if (module) {
        const builds = outdatedModels(packId, module);
        if (builds.length) return buildAll(packId, builds, preview, run);
        return {
          data: {
            built: 0,
            failed: 0,
            models: [],
            note: `Nothing to rebuild: no selected version was made with an older ${module}.`,
          },
        };
      }
      const pack = getPack(packId);
      const twice = models!.find(
        ({ model }, at) => models!.findIndex((item) => item.model === model) < at,
      );
      if (twice)
        throw new CatkitError("bad_input", "A model is listed twice. Send one script for each.");
      const builds = models!.map(({ model: modelId, ...input }): Build => {
        const model = pack.models.find(({ id }) => id === modelId)!;
        const started = model.revisions.length > 0;
        return {
          modelId,
          name: model.name,
          operation: started ? "blender_refine_model" : "blender_create_model",
          input: started ? { ...input, rebuild: true } : input,
        };
      });
      return buildAll(packId, builds, preview, run);
    },
  }),
];
