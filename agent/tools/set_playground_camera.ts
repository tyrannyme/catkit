import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, updateScene } from "../../src/main/store.ts";
import { playgroundCameraSchema } from "../../src/shared/playground-agent.ts";
import { findNamed } from "../../src/engine/names.ts";
import type { Pack, PlaygroundScene } from "../../src/shared/pack.ts";
import {
  filmSchema,
  putShot,
  removeShot,
  sceneCamera,
  shotNamed,
} from "../../src/shared/scene-shots.ts";
import {
  callFilm,
  callPlayground,
  callShot,
  filmView,
  playgroundView,
  quickLook,
} from "../lib/playground.ts";
import { cameraFocusDistance } from "../../src/shared/camera-focus.ts";
import { writablePack } from "../lib/pack-access.ts";

const side = z.number().int().min(64).max(4096);
const shotInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    width: side.optional(),
    height: side.optional(),
    worldAt: z
      .tuple([z.number().finite(), z.number().finite(), z.number().finite()])
      .optional()
      .describe(
        "Also make this shot the pack's world, which every build is then shown in. A model the scene doesn't hold stands at this Y-up point for its picture.",
      ),
    film: filmSchema
      .nullable()
      .optional()
      .describe(
        "What moves while the shot is filmed; the scene itself stays still. Returns eight frames of it as the preview. Null removes it.",
      ),
    remove: z.boolean().optional(),
  })
  .describe(
    "Save the camera as this named shot, at this picture size in pixels, instead of as the scene's own camera; a shot of that name is changed. New ones start from the scene's camera and are 1280 by 720 unless given. Use it for the view and resolution a game shows.",
  );

export const cameraInputSchema = playgroundCameraSchema
  .omit({ type: true })
  .extend({
    shot: shotInputSchema.optional(),
    packId: z.string().uuid(),
    sceneId: z.string().uuid().optional(),
    focusObjectId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "Focus depth of field on this scene object's loaded bounds after positioning the camera. Enables cinematic focus and returns the focused preview.",
      ),
  })
  .superRefine((input, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (
      !Object.entries(input).some(
        ([key, value]) =>
          key !== "packId" && key !== "sceneId" && value !== undefined && value !== false,
      )
    ) {
      issue("Provide a camera change or framing operation.");
    }
    if (input.shot && input.focusObjectId)
      issue("Depth of field belongs to the scene's own camera; shots are drawn without it.");
    if (
      input.shot?.remove &&
      Object.entries(input).some(
        ([key, value]) => !["packId", "sceneId", "shot"].includes(key) && value !== undefined,
      )
    )
      issue("Remove a shot on its own, without a camera change.");
    if (input.frameAll && input.frameObjectIds)
      issue("Choose frameAll or frameObjectIds, not both.");
    if (input.frameObjectIds && new Set(input.frameObjectIds).size !== input.frameObjectIds.length)
      issue("Frame object IDs must be unique.");
    if ((input.frameAll || input.frameObjectIds || input.view) && input.position)
      issue("Position cannot be combined with framing or a standard view.");
    if (
      input.position &&
      input.target &&
      input.position.every((value, axis) => value === input.target![axis])
    )
      issue("Camera position must differ from its target.");
  });

type ShotInput = z.infer<typeof shotInputSchema>;
type Framing = Omit<
  z.infer<typeof cameraInputSchema>,
  "packId" | "sceneId" | "focusObjectId" | "shot"
>;

const sceneOf = (scene: PlaygroundScene | undefined): PlaygroundScene => {
  if (!scene) throw new Error("Playground scene was removed while setting the camera.");
  return scene;
};

/** Draws the shot out of sight and saves it. The scene's own camera stays where it is. */
async function saveShot(
  pack: Pack,
  scene: PlaygroundScene,
  wanted: ShotInput,
  { frameAll, frameObjectIds, view, ...camera }: Framing,
  signal: AbortSignal | undefined,
) {
  const { name, worldAt } = wanted;
  if (wanted.remove) {
    const { id } = findNamed(name, scene.shots ?? [], "shot");
    updateScene(pack.id, scene.id, (latest) => ({
      scene: removeShot(sceneOf(latest), id),
      result: undefined,
    }));
    const wasWorld = pack.world?.sceneId === scene.id && pack.world.shotId === id;
    return {
      sceneId: scene.id,
      removed: name,
      ...(wasWorld && { note: "It was the pack's world, so builds no longer show one." }),
      base64: undefined,
    };
  }
  const found = shotNamed(scene, name);
  const given = Object.fromEntries(
    Object.entries(camera).filter(([, value]) => value !== undefined),
  );
  const drawn = await callShot(
    pack.id,
    scene.id,
    {
      width: wanted.width ?? found?.width ?? 1280,
      height: wanted.height ?? found?.height ?? 720,
      camera: { ...(found?.camera ?? sceneCamera(scene)), ...given },
      ...(frameAll !== undefined && { frameAll }),
      ...(frameObjectIds && { frameObjectIds }),
      ...(view && { view }),
    },
    signal,
  );
  signal?.throwIfAborted();
  const { base64, width, height } = drawn;
  const film = wanted.film === undefined ? found?.film : wanted.film;
  if (film && (width > 1920 || height > 1080))
    throw new Error("A shot with a film can be up to 1920 × 1080.");
  // Drawn before it is saved, so that a film that can't be made isn't kept.
  const filmed = film
    ? await callFilm(
        {
          packId: pack.id,
          sceneId: scene.id,
          shot: { name, width, height, camera: drawn.camera, film },
          format: "sheet",
        },
        signal,
      )
    : undefined;
  const { pack: saved, result: shot } = updateScene(pack.id, scene.id, (latest, current) => {
    const put = putShot(sceneOf(latest), {
      name,
      width,
      height,
      camera: drawn.camera,
      ...(wanted.film !== undefined && { film: wanted.film }),
    });
    if (worldAt) current.world = { sceneId: scene.id, shotId: put.shot.id, at: worldAt };
    return { scene: put.scene, result: put.shot };
  });
  const isWorld = saved.world?.sceneId === scene.id && saved.world.shotId === shot.id;
  return {
    sceneId: scene.id,
    shot: { name: shot.name, width, height, camera: shot.camera },
    ...(isWorld && { world: { at: saved.world!.at } }),
    ...(filmed && { film: filmView(filmed) }),
    ...(!saved.world &&
      !filmed && {
        next: "To see every build through this shot, make it the pack's world: send it again with shot.worldAt.",
      }),
    base64: filmed?.sheet ?? base64,
  };
}

export default defineTool({
  description:
    "Position and aim the playground camera, choose perspective/orthographic projection, or frame visible objects using actual loaded bounds. Hidden objects cannot be framed or focused. focusObjectId enables depth of field focused on that instance after the move; adjust lens opening/blur via arrange_playground postprocessing. Re-focus after changing the camera distance. Standard Y-up views: front from +Z, back -Z, right +X, left -X, top +Y, bottom -Y. fov is vertical degrees; viewHeight is orthographic world height. Changes are applied live and saved. shot saves a named camera with its picture size instead, such as the view a game shows, and leaves the scene's own camera and the person's view alone; shot.film makes it a short film, which capture_playground then saves as WebM or GIF. Returns the resulting clean preview as vision input together with camera and scene bounds; review this image directly, and use playground_context for per-object bounds. capture_playground saves a deliverable. Omitted sceneId uses the first scene.",
  inputSchema: cameraInputSchema,
  async execute({ packId, sceneId, focusObjectId, shot, ...camera }, ctx) {
    writablePack(packId);
    const pack = getPack(packId);
    const scene = sceneId ? pack.scenes.find((scene) => scene.id === sceneId) : pack.scenes[0];
    if (!scene) throw new Error("Playground scene not found in this pack.");
    if (focusObjectId && !scene.objects.some((object) => object.id === focusObjectId))
      throw new Error(`Unknown focus object: ${focusObjectId}`);
    if (
      focusObjectId &&
      scene.objects.find((object) => object.id === focusObjectId)?.hidden === true
    )
      throw new Error(`Focus object ${focusObjectId} is hidden.`);
    for (const id of camera.frameObjectIds ?? []) {
      const object = scene.objects.find((object) => object.id === id);
      if (!object) throw new Error(`Unknown scene object: ${id}`);
      if (object.hidden === true)
        throw new Error(`Scene object ${id} is hidden and cannot be framed.`);
    }
    if (shot) return saveShot(pack, scene, shot, camera, ctx.abortSignal);
    const result = await callPlayground(
      packId,
      scene.id,
      { type: "camera", ...camera },
      ctx.abortSignal,
    );
    ctx.abortSignal?.throwIfAborted();
    // Saved from the scene as it is now, inside the pack's lock, so a change another
    // conversation made while the viewport moved is kept.
    updateScene(packId, scene.id, (latest) => {
      if (!latest) throw new Error("Playground scene was removed while setting the camera.");
      if (focusObjectId) {
        if (JSON.stringify(latest) !== JSON.stringify(scene))
          throw new Error("The playground changed while focusing. Inspect it again.");
        const subject = result.objects.find((object) => object.id === focusObjectId);
        if (!subject?.bounds) throw new Error("The focus object has no loaded bounds.");
        latest.postprocessing = {
          ...latest.postprocessing,
          enabled: true,
          depthOfField: true,
          focusDistance: cameraFocusDistance(result.camera, subject.bounds),
        };
      }
      latest.camera = result.camera.position;
      latest.cameraTarget = result.camera.target;
      latest.cameraProjection = result.camera.projection;
      latest.cameraFov = result.camera.fov;
      if (result.camera.viewHeight !== undefined)
        latest.cameraViewHeight = result.camera.viewHeight;
      else delete latest.cameraViewHeight;
      return { scene: latest, result: undefined };
    });
    if (focusObjectId)
      return callPlayground(packId, scene.id, { type: "inspect" }, ctx.abortSignal);
    return result;
  },
  toModelOutput({ base64, ...preview }) {
    return toolOutput.content([
      toolOutputPart.text(
        JSON.stringify(
          "scene" in preview
            ? { ...playgroundView(preview), ...quickLook(preview) }
            : {
                ...preview,
                ...("shot" in preview && !("film" in preview) && quickLook(preview.shot)),
              },
        ),
      ),
      ...(base64 ? [toolOutputPart.file(base64, { mediaType: "image/png" })] : []),
    ]);
  },
});
