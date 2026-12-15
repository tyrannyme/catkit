import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { moduleImporters } from "../../../agent/lib/pack-modules.ts";
import type { ModelChecks } from "../../../agent/lib/model-checks.ts";
import { requireWorld, type WorldPicture } from "../../../agent/lib/world-picture.ts";
import { getPack } from "../../main/store.ts";
import { CatkitError, errorInfo } from "../../shared/errors.ts";
import { nearest } from "../../shared/nearest.ts";
import { packWorld } from "../../shared/scene-shots.ts";
import type { Target } from "../claims.ts";
import { failsChecks, operation, shortLength, type Output, type Run } from "../operation.ts";
import { inWorker } from "../worker.ts";

/** How a sheet of previews is laid out: past 12 they get too small to judge. */
const previewSheet = { perSheet: 12, columns: 4, width: 384, height: 384 };

/** World pictures stay at their own size, as far as six fit on a sheet a model can read. */
function worldSheet(packId: string): typeof previewSheet {
  const { width, height } = packWorld(getPack(packId))!.shot;
  const scale = Math.min(1, 640 / width, 480 / height);
  return {
    perSheet: 6,
    columns: 2,
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}

interface Build {
  modelId: string;
  name: string;
  operation: string;
  input: Record<string, unknown>;
}

/** Models whose selected version was built with an older version of the module. */
function outdatedModels(packId: string, module: string, only?: string[]): Build[] {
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
    .filter(({ outdated, modelId }) => outdated && (!only || only.includes(modelId)))
    .map(({ modelId, name }) => ({
      modelId,
      name,
      operation: "blender_refine_model",
      input: { edits: [], note: `Rebuilt with the changed ${module} module` },
    }));
}

/** The lines of a full build result that matter when there are many. */
function short({ data }: Output) {
  const { revisionId, geometry, checks, previewError, world, worldError } = data as {
    revisionId: string;
    geometry: { triangles: number; bounds: { size: number[] }; printed?: string };
    checks: ModelChecks;
    previewError?: string;
    world?: WorldPicture["world"];
    worldError?: string;
  };
  return {
    revisionId,
    triangles: geometry.triangles,
    size: geometry.bounds.size.map(shortLength),
    checks: checks.status,
    ...(checks.errors.length && { errors: checks.errors.slice(0, 4) }),
    ...(checks.reason && { reason: checks.reason }),
    ...(previewError && { previewError }),
    ...(world && {
      onScreen: world.onScreen ?? null,
      ...(world.notes && { worldNotes: world.notes }),
    }),
    ...(worldError && { worldError }),
    ...(geometry.printed && { printed: geometry.printed.slice(-300) }),
  };
}

async function buildAll(
  packId: string,
  builds: Build[],
  pictures: { preview: boolean; world: boolean },
  run: Run,
) {
  // One picture each: the world's takes the preview's place.
  const { world } = pictures;
  const preview = pictures.preview && !world;
  const { perSheet, ...cell } = world ? worldSheet(packId) : previewSheet;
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
          const output = await run.perform(operation, {
            packId,
            modelId,
            preview,
            world,
            ...input,
          });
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
        ...cell,
        columns: Math.min(cell.columns, Math.ceil(Math.sqrt(part.length))),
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
        sheets: images.map(
          ({ shows }) =>
            `${world ? "World pictures" : "Previews"} by number: ${shows[0]}-${shows.at(-1)}`,
        ),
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
      "Build many models in one call: models with each one's code, or module to rebuild every model made with an older version of it, or only some of them. Each succeeds or fails alone. Returns a short line per model and numbered preview sheets. A model that has versions is rebuilt from an empty scene.",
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
      only: z
        .array(z.string().uuid())
        .min(1)
        .optional()
        .describe("With module: rebuild just these models."),
      preview: z.boolean().default(true).describe("Render each model."),
      world: z
        .boolean()
        .default(false)
        .describe("Show each in the pack's world instead, at the game's size."),
    }),
    targets: (input): Target[] =>
      input.models
        ? (input.models as { model: string }[]).map(({ model: id }) => ({ kind: "model", id }))
        : outdatedModels(
            input.packId as string,
            String(input.module),
            input.only as string[] | undefined,
          ).map(({ modelId: id }) => ({ kind: "model", id })),
    async run({ packId, models, module, only, ...pictures }, run) {
      if (!models === !module) throw new CatkitError("bad_input", "Send one of models or module.");
      if (only && !module)
        throw new CatkitError("bad_input", "only goes with module, to rebuild some of its models.");
      if (pictures.world) requireWorld(packId);
      if (module) {
        const builds = outdatedModels(packId, module, only);
        if (builds.length) return buildAll(packId, builds, pictures, run);
        return {
          data: {
            built: 0,
            failed: 0,
            models: [],
            note: `Nothing to rebuild: ${only ? "none of these" : "no"} selected version${only ? "s" : ""} was made with an older ${module}.`,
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
      return buildAll(packId, builds, pictures, run);
    },
  }),
];
