import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, saveCapture, saveFilm } from "../../src/main/store.ts";
import { findNamed } from "../../src/engine/names.ts";
import { callFilm, callPlayground, callShot, filmView, playgroundView } from "../lib/playground.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Render the live playground as a clean PNG without editor helpers and save it to this pack's capture gallery/export. Returns the actual image as vision input plus its saved path, camera, and scene bounds. Waits for assets and transforms to settle; fails instead of saving an incomplete scene. Frame and inspect the composition first. shot takes one of the scene's saved shots instead of its own camera. format webm or gif films a shot that has a film and saves it in the pack instead: you get the file and a sheet of eight frames, left to right, top to bottom.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    sceneId: z.string().uuid().optional(),
    shot: z.string().min(1).optional().describe("A saved shot's name or ID."),
    width: z.number().int().min(64).max(4096).optional().describe("Default 1280, or the shot's."),
    format: z
      .enum(["png", "webm", "gif"])
      .optional()
      .describe("Default png. A GIF is several times larger than a WebM: film it smaller."),
    height: z.number().int().min(64).max(4096).optional().describe("Default 960, or the shot's."),
  }),
  async execute({ packId, sceneId, shot: wanted, format = "png", ...size }, ctx) {
    writablePack(packId);
    const pack = getPack(packId);
    const scene = sceneId ? pack.scenes.find((scene) => scene.id === sceneId) : pack.scenes[0];
    if (!scene) throw new Error("Playground scene not found in this pack.");
    const shot = wanted === undefined ? undefined : findNamed(wanted, scene.shots ?? [], "shot");
    const width = size.width ?? shot?.width ?? 1280;
    const height = size.height ?? shot?.height ?? 960;
    if (format !== "png") {
      if (!shot?.film)
        throw new Error(
          `${shot ? `${shot.name} has no film` : "Name the shot to film"}: set one with set_playground_camera's shot.film.`,
        );
      if (width > 1920 || height > 1080) throw new Error("Films can be up to 1920 × 1080.");
      const { bytes, ...film } = await callFilm(
        { packId, sceneId: scene.id, shot: { ...shot, width, height, film: shot.film }, format },
        ctx.abortSignal,
      );
      const saved = saveFilm(packId, bytes!, format, {
        name: shot.name,
        sceneId: scene.id,
        shotId: shot.id,
        seconds: film.seconds,
      });
      return {
        film: { shot: shot.name, ...saved, megabytes: +(bytes!.length / 1e6).toFixed(2) },
        ...filmView(film),
        base64: film.sheet,
      };
    }
    const result = shot
      ? {
          ...(await callShot(
            packId,
            scene.id,
            { width, height, camera: shot.camera, trace: true },
            ctx.abortSignal,
          )),
          shot: shot.name,
        }
      : await callPlayground(packId, scene.id, { type: "capture", width, height }, ctx.abortSignal);
    ctx.abortSignal?.throwIfAborted();
    const saved = saveCapture(packId, result.base64, scene.id);
    return { ...result, path: saved.captures.at(-1)! };
  },
  toModelOutput({ base64, ...capture }) {
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify("scene" in capture ? playgroundView(capture) : capture)),
      toolOutputPart.file(base64, { mediaType: "image/png" }),
    ]);
  },
});
