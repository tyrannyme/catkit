import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { callPlayground } from "../../../agent/lib/playground.ts";
import {
  checkPack,
  findTurnaround,
  getPack,
  fbxBatchSize,
  missingFbxCopies,
  writeFbxBatch,
  packFile,
  reviewRelease,
  saveTurnaround,
} from "../../main/store.ts";
import type { Showcase } from "../../main/store-pack.ts";
import { CatkitError } from "../../shared/errors.ts";
import { lacksPivot } from "../../shared/pack-check.ts";
import { selectedRevision, type Pack } from "../../shared/pack.ts";
import {
  failuresShown,
  nextReleaseVersion,
  planStorePack,
  showcasePicture,
  storePackFileName,
  validReleaseVersion,
  type ReleaseCheck,
  type StoreIssue,
} from "../../shared/store-pack.ts";
import { inputHash } from "../jobs.ts";
import { operation, refuseExisting } from "../operation.ts";
import { plainPictures } from "../renderer.ts";
import { inWorker } from "../worker.ts";

const packId = z.string().uuid();
const shown = 12;

/** The call that gets a blocker out of the way. */
function fixFor({ area, text }: StoreIssue): string {
  if (area === "license") return 'update_pack { license: "CC-BY-4.0" }';
  if (area === "scene")
    return text.includes("no scene")
      ? 'manage_playground_scene { action: "create", name }'
      : "arrange_playground to fill it, or update_pack { showcaseSceneId }";
  if (area === "pack") return "plan_models, then build_models";
  if (text.startsWith("Not marked"))
    return 'review { models }, or edit_model { modelId, role: "scene-support" }';
  if (text.startsWith("Has no GLB")) return "blender_create_model or build_models";
  return "edit_model { modelId, name, folder }";
}

const declarePivot =
  'For a model that hangs, flies or turns elsewhere, say which point of its bounds is on the origin: edit_model { modelId, acceptance: {"pivot":{"x":"center","y":"center","z":"max","reason":"It hangs from its top"}} }. Each axis takes min, center, max or any, on Blender\'s axes (Z up, the front at -Y): z is max for what hangs, center for what flies and any where it doesn\'t matter. acceptance replaces all the criteria the model has, so send those along.';

/** The call that answers a warning, where one does. */
const ruleFixes: Partial<Record<NonNullable<StoreIssue["rule"]>, string>> = {
  triangles: "blender_refine_model to simplify it, or edit_model { modelId, triangleBudget }",
  pivot: `${declarePivot} Otherwise blender_refine_model moves its origin.`,
  grid: "blender_refine_model to fit whole cells, or edit_model { modelId, acceptance } without the grid",
  name: "edit_model { modelId, name }",
};

/** What the last check in Godot found, and where the rest of it is. */
function godotFindings(packId: string, check: NonNullable<ReleaseCheck["godot"]>) {
  const { checkedAt, checked, failing, changed, report } = check;
  return {
    checkedAt,
    checked,
    ...failuresShown(failing),
    ...((failing.length > shown || failing.some(({ more }) => more)) && {
      report: packFile(packId, report),
      reportHolds: 'Every model under "pieces", with its "status" and "issues".',
    }),
    ...(failing.some(({ why }) => why.some(lacksPivot)) && { fix: declarePivot }),
    changedSince: changed.length,
  };
}

/** Each problem once, with the first models it applies to: a big pack shares most of them. */
function grouped(packId: string, issues: StoreIssue[], fixes: boolean) {
  const names = new Map(getPack(packId).models.map(({ id, name }) => [id, name]));
  const groups = new Map<
    string,
    { issue: StoreIssue; models: { modelId: string; name: string }[] }
  >();
  for (const issue of issues) {
    const key = issue.modelId ? (issue.group ?? issue.text) : issue.message;
    const group = groups.get(key) ?? { issue, models: [] };
    if (issue.modelId)
      group.models.push({ modelId: issue.modelId, name: names.get(issue.modelId)! });
    groups.set(key, group);
  }
  return [...groups].map(([problem, { issue, models }]) => ({
    problem,
    ...(models.length && { models: models.slice(0, shown) }),
    ...(models.length > shown && { moreModels: models.length - shown }),
    ...(fixes
      ? { fix: fixFor(issue) }
      : issue.area === "license"
        ? { fix: fixFor(issue) }
        : issue.rule && ruleFixes[issue.rule] && { fix: ruleFixes[issue.rule] }),
  }));
}

/** The models a draft is of, by ID; undefined for the whole pack. */
function chosenModels(
  packId: string,
  wip: boolean,
  models?: string[],
  folder?: string,
): string[] | undefined {
  if (!models && folder === undefined) return undefined;
  if (!wip)
    throw new CatkitError(
      "bad_input",
      "A release holds every deliverable. Only a draft can be of some models.",
      'Add wip: true, or leave a model out of every release with edit_model { modelId, role: "scene-support" }.',
    );
  const deliverables = getPack(packId).models.filter(
    ({ role = "deliverable" }) => role === "deliverable",
  );
  const inside = folder?.replace(/^\/+|\/+$/g, "");
  const chosen = deliverables.filter(
    (model) =>
      models?.includes(model.id) ||
      (inside !== undefined && `${model.folder ?? ""}/`.startsWith(inside && `${inside}/`)),
  );
  if (chosen.length) return chosen.map(({ id }) => id);
  const folders = [...new Set(deliverables.map((model) => model.folder || "(none)"))].sort();
  throw new CatkitError(
    "not_found",
    models
      ? "None of those models is a deliverable, so there is nothing to release."
      : `No deliverable is in the folder ${JSON.stringify(folder)}.`,
    models ? undefined : `The folders are ${folders.slice(0, shown).join(", ")}.`,
  );
}

/** What the renderer draws of a scene, to tell whether it changed meanwhile. */
function sceneContents({ scenes, models }: Pack, sceneId: string): string {
  const scene = scenes.find(({ id }) => id === sceneId);
  const used = new Set(scene?.objects.map(({ modelId }) => modelId));
  return inputHash([
    scene,
    models.filter(({ id }) => used.has(id)).map((model) => selectedRevision(model)?.id),
  ]);
}

/** Keep the renderer's reason and error code alongside the picture it was making. */
async function picture<T>(label: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (cause) {
    throw new Error(`${label}: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
  }
}

export const releaseOperations = [
  operation({
    name: "prepare_release",
    summary: "List what blocks a release, with the call that fixes each",
    description:
      "Check whether a pack can be released: what blocks it, with the call that fixes each, and what the ZIP will hold: licence, showcase scene and each model's collision. Builds nothing. godot: true also loads every model in Godot, if it is installed, and measures it there.",
    kind: "build",
    listed: true,
    annotations: { readOnlyHint: true },
    cli: { path: "pack check", positional: ["packId"] },
    input: z.object({
      packId,
      godot: z.boolean().default(false).describe("Also check the models in Godot."),
    }),
    targets: () => [],
    async run({ packId, godot }, run) {
      if (godot) await checkPack(packId);
      const {
        check: { version, pieces, issues, godot: checked },
        summary,
      } = await reviewRelease(packId, () => path.join(run.folder, "collision.json"));
      const last = getPack(packId).releaseHistory?.at(-1);
      const blockers = grouped(
        packId,
        issues.filter(({ warning }) => !warning),
        true,
      );
      const warnings = grouped(
        packId,
        issues.filter(({ warning }) => warning),
        false,
      );
      return {
        passed: !blockers.length,
        data: {
          ready: !blockers.length,
          version,
          ...(last && {
            lastRelease: {
              version: last.version,
              createdAt: last.createdAt,
              replace: `build_release { to, version: "${last.version}", overwrite: true } if nobody has it yet`,
            },
          }),
          models: pieces.length,
          readyModels: pieces.filter(({ status }) => status === "ready").length,
          blockers,
          warnings: warnings.slice(0, 20),
          ...(warnings.length > 20 && { moreWarnings: warnings.length - 20 }),
          ...summary,
          godot: checked
            ? godotFindings(packId, checked)
            : "Not checked. prepare_release { godot: true } loads every model in Godot and measures its size, pivot, collision and clips there.",
          next: blockers.length
            ? "Fix the blockers, or build a draft with build_release { wip: true }."
            : "build_release { to }. Warnings don't block it.",
        },
      };
    },
  }),
  operation({
    name: "build_release",
    summary: "Build the pack's release ZIP",
    description:
      "Build a release ZIP with GLB, FBX and a preview per deliverable, any Blend sources, the showcase scene and licence. wip: true builds a draft without recording a release. Use models or folder for a partial draft.",
    kind: "build",
    listed: true,
    cli: { path: "pack release", positional: ["packId"] },
    input: z.object({
      packId,
      to: z.string().default(".").describe("Folder, or the ZIP file to write."),
      version: z.string().optional().describe("Such as 1.2; the next one if left out."),
      wip: z.boolean().default(false),
      rebuild: z.boolean().default(false),
      fbx: z.boolean().optional(),
      models: z.array(z.string().uuid()).min(1).max(500).optional().describe("For a draft."),
      folder: z.string().max(240).optional().describe("For a draft: the models in this folder."),
      overwrite: z.boolean().default(false).describe("Replace the ZIP if it exists."),
    }),
    targets: () => [],
    async run({ packId, to, wip, rebuild, fbx, overwrite, models, folder, ...given }, run) {
      const only = chosenModels(packId, wip, models, folder);
      // The worker and the studio plan from the same pack fields. A one-off override
      // belongs only to this snapshot and never changes the saved setting.
      const snapshot = () => {
        const pack = getPack(packId);
        return fbx === undefined ? pack : { ...pack, releaseFbx: fbx };
      };
      let pack = snapshot();
      const version = given.version ?? nextReleaseVersion(pack.releaseHistory);
      if (!validReleaseVersion(version))
        throw new CatkitError(
          "bad_input",
          "Use a version of dotted numbers, such as 1.0 or 1.2.1.",
        );
      const plan = () => {
        const { errors, ...planned } = planStorePack(pack, { wip, only });
        if (errors.length || !(planned.scene || only))
          throw new CatkitError(
            "checks_failed",
            `${errors.length} problem${errors.length === 1 ? "" : "s"} block this release. ${errors.slice(0, 5).join(" ")}`,
            "prepare_release lists each with the call that fixes it.",
          );
        return planned;
      };
      let { pieces, scene, leftOut } = plan();
      const zip = /\.zip$/i.test(to)
        ? run.path(to)
        : path.join(run.path(to), storePackFileName(pack.name, version, { wip, only }));
      refuseExisting(zip, overwrite);
      const { scheduler, renderer } = run.services;
      const stop = new AbortController();
      const signal = AbortSignal.any([run.signal, stop.signal]);
      const draw = (work: () => Promise<Uint8Array>) =>
        scheduler.use("renderer", { ...run.turn, signal }, work);
      const start = performance.now();
      let showcase: Showcase | undefined;
      // The renderer draws the pack as it is by then, and the release is of the pack it drew.
      // From there on others can change the pack: the versions it ships stay as they are.
      for (let tries = 1; scene && !showcase; tries += 1) {
        const { sceneId } = scene;
        const glb = await picture(`Showcase scene ${scene.name}`, () =>
          draw(() => renderer.showcase(packId, sceneId, signal)),
        );
        const { base64 } = await picture(`Showcase preview for ${scene.name}`, () =>
          callPlayground(packId, sceneId, { type: "capture", ...showcasePicture }, signal),
        );
        const drawn = snapshot();
        if (sceneContents(drawn, sceneId) === sceneContents(pack, sceneId))
          showcase = { glb, picture: Buffer.from(base64, "base64") };
        else if (tries === 3)
          throw new CatkitError(
            "conflict",
            `The showcase scene ${scene.name} kept changing while it was being drawn, so nothing was written.`,
            "Make the same call again when nobody is changing it or its models.",
          );
        else {
          pack = drawn;
          ({ pieces, scene, leftOut } = plan());
        }
      }
      const showcaseEnd = performance.now();
      let { plain } = renderer;
      const previews = pieces.filter(
        ({ modelId, revisionId }) => rebuild || !findTurnaround(packId, modelId, revisionId),
      );
      const checkedPreviews = performance.now();
      const copies = await missingFbxCopies(packId, pieces, rebuild);
      const total = pieces.reduce((sum, { files }) => sum + files.length, 0);
      let left = copies.length + previews.length;
      const progress = (label: string) => {
        signal.throwIfAborted();
        run.progress(total - left, total, `files ready, ${left} to make. Now ${label}`);
      };
      // Each resource has its own queue. Take only one turn at a time in each.
      const started = performance.now();
      const convert = async () => {
        for (let i = 0; i < copies.length; i += fbxBatchSize) {
          const group = copies.slice(i, i + fbxBatchSize);
          const names = group.map(({ name }) => name).join(", ");
          progress(`FBX for ${names}`);
          try {
            await writeFbxBatch(
              packId,
              group.map(({ glb }) => glb),
              signal,
            );
          } catch (cause) {
            throw new Error(
              `FBX for ${names}: ${cause instanceof Error ? cause.message : String(cause)}`,
              { cause },
            );
          }
          left -= group.length;
        }
        return performance.now() - checkedPreviews;
      };
      const render = async () => {
        for (const { modelId, revisionId, name } of previews) {
          progress(`${name}'s preview`);
          const image = await picture(`Preview for ${name}`, () =>
            draw(() => renderer.turnaround(packId, modelId, revisionId, signal)),
          );
          plain ||= renderer.plain;
          saveTurnaround(packId, modelId, revisionId, Buffer.from(image).toString("base64"));
          left--;
        }
        return checkedPreviews - showcaseEnd + (performance.now() - started);
      };
      const tasks = [convert(), render()] as const;
      const [fbxMs, previewMs] = await Promise.all(tasks).catch(async (cause: unknown) => {
        stop.abort(cause);
        await Promise.allSettled(tasks);
        throw cause;
      });
      const packing = performance.now();
      fs.mkdirSync(path.dirname(zip), { recursive: true });
      const built = await inWorker(
        "release",
        [{ pack, showcase, version, wip, only, zip, overwrite }],
        {
          signal: run.signal,
          onProgress: (done, total) => run.progress(done, total, "files packed"),
        },
      );
      const made = copies.length;
      return {
        data: {
          file: zip,
          version,
          wip,
          models: pieces.length,
          ...(leftOut && { partial: true, leftOut: leftOut.length }),
          files: built.files,
          bytes: built.bytes,
          timingsMs: {
            showcase: Math.round(showcaseEnd - start),
            fbx: Math.round(fbxMs),
            previews: Math.round(previewMs),
            packing: Math.round(performance.now() - packing),
          },
          fbx:
            pack.releaseFbx === false
              ? { made: 0, reused: 0, omitted: pieces.length }
              : { made, reused: pieces.length - made },
          ...(plain && { pictures: plainPictures }),
        },
      };
    },
  }),
];
