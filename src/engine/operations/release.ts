import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { callPlayground } from "../../../agent/lib/playground.ts";
import {
  checkPack,
  findTurnaround,
  getPack,
  keepFbxCopy,
  releaseCheck,
  releaseSummary,
  saveTurnaround,
} from "../../main/store.ts";
import { CatkitError } from "../../shared/errors.ts";
import {
  nextReleaseVersion,
  planStorePack,
  showcasePicture,
  storePackFileName,
  validReleaseVersion,
  type StoreIssue,
} from "../../shared/store-pack.ts";
import { operation, refuseExisting } from "../operation.ts";
import { plainPictures } from "../renderer.ts";
import { inWorker, releaseContents } from "../worker.ts";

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
  if (text.startsWith("No Blend"))
    return 'import_models with its .blend, or blender_refine_model { modelId, code: "pass", note: "Blend file" } to make one from its GLB';
  return "edit_model { modelId, name, folder }";
}

/** The call that answers a warning, where one does. */
const ruleFixes: Partial<Record<NonNullable<StoreIssue["rule"]>, string>> = {
  triangles: "blender_refine_model to simplify it, or edit_model { modelId, triangleBudget }",
  pivot:
    'edit_model { modelId, acceptance: {"pivot":{"z":"any","reason":"…"}} } if it mounts or turns elsewhere, or blender_refine_model to move its origin',
  grid: "blender_refine_model to fit whole cells, or edit_model { modelId, acceptance } without the grid",
  name: "edit_model { modelId, name }",
};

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
    async run({ packId, godot }) {
      if (godot) await checkPack(packId);
      const { version, pieces, issues, godot: checked } = releaseCheck(packId);
      const last = getPack(packId).releaseHistory?.at(-1);
      const blockers = grouped(
        packId,
        issues.filter(({ warning }) => !warning),
        true,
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
          warnings: grouped(
            packId,
            issues.filter(({ warning }) => warning),
            false,
          ).slice(0, 20),
          ...(await releaseSummary(packId)),
          godot: checked
            ? {
                checkedAt: checked.checkedAt,
                failing: checked.failing.slice(0, shown),
                ...(checked.failing.length > shown && {
                  moreFailing: checked.failing.length - shown,
                }),
                changedSince: checked.changed.length,
              }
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
      "Build the release ZIP: every deliverable as GLB, FBX and Blender file with its preview, the showcase scene and the licence. wip: true builds a draft despite unfinished models and records no release.",
    kind: "build",
    listed: true,
    cli: { path: "pack release", positional: ["packId"] },
    input: z.object({
      packId,
      to: z.string().default(".").describe("Folder, or the ZIP file to write."),
      version: z.string().optional().describe("Such as 1.2; the next one if left out."),
      wip: z.boolean().default(false),
      overwrite: z.boolean().default(false).describe("Replace the ZIP if it exists."),
    }),
    targets: () => [],
    async run({ packId, to, wip, overwrite, ...given }, run) {
      const pack = getPack(packId);
      const version = given.version ?? nextReleaseVersion(pack.releaseHistory);
      if (!validReleaseVersion(version))
        throw new CatkitError(
          "bad_input",
          "Use a version of dotted numbers, such as 1.0 or 1.2.1.",
        );
      const { pieces, scene, errors } = planStorePack(pack, { wip });
      if (errors.length || !scene)
        throw new CatkitError(
          "checks_failed",
          `${errors.length} problem${errors.length === 1 ? "" : "s"} block this release. ${errors.slice(0, 5).join(" ")}`,
          "prepare_release lists each with the call that fixes it.",
        );
      const zip = /\.zip$/i.test(to)
        ? run.path(to)
        : path.join(run.path(to), storePackFileName(pack.name, version, wip));
      refuseExisting(zip, overwrite);
      const { scheduler, renderer } = run.services;
      const draw = (work: () => Promise<Uint8Array>) => scheduler.use("renderer", run.turn, work);
      const glb = await draw(() => renderer.showcase(packId, scene.sceneId, run.signal));
      const { base64 } = await callPlayground(
        packId,
        scene.sceneId,
        { type: "capture", ...showcasePicture },
        run.signal,
      );
      const showcase = { glb, picture: Buffer.from(base64, "base64") };
      let { plain } = renderer;
      for (const [index, { modelId, revisionId, files }] of pieces.entries()) {
        run.signal.throwIfAborted();
        if (!findTurnaround(packId, modelId, revisionId)) {
          const image = await draw(() =>
            renderer.turnaround(packId, modelId, revisionId, run.signal),
          );
          plain ||= renderer.plain;
          saveTurnaround(packId, modelId, revisionId, Buffer.from(image).toString("base64"));
        }
        // Blender's turn can't be taken from the worker thread that packs the ZIP.
        await keepFbxCopy(packId, files.find(({ kind }) => kind === "glb")!.sourcePath);
        run.progress(index + 1, pieces.length, pack.models.find(({ id }) => id === modelId)!.name);
      }
      fs.mkdirSync(path.dirname(zip), { recursive: true });
      const contents = releaseContents(pack, wip);
      const built = await inWorker(
        "release",
        [{ packId, showcase, version, wip, zip, overwrite, contents }],
        {
          signal: run.signal,
          onProgress: (done, total) => run.progress(done, total, "files packed"),
        },
      );
      return {
        data: {
          file: zip,
          version,
          wip,
          models: pieces.length,
          files: built.files,
          bytes: built.bytes,
          ...(plain && { pictures: plainPictures }),
        },
      };
    },
  }),
];
