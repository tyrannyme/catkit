import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, updateScene } from "../../src/main/store.ts";
import { playgroundCameraSchema } from "../../src/shared/playground-agent.ts";
import { callPlayground, playgroundView, quickLook } from "../lib/playground.ts";
import { cameraFocusDistance } from "../../src/shared/camera-focus.ts";
import { writablePack } from "../lib/pack-access.ts";

export const cameraInputSchema = playgroundCameraSchema
  .omit({ type: true })
  .extend({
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

export default defineTool({
  description:
    "Position and aim the playground camera, choose perspective/orthographic projection, or frame visible objects using actual loaded bounds. Hidden objects cannot be framed or focused. focusObjectId enables depth of field focused on that instance after the move; adjust lens opening/blur via arrange_playground postprocessing. Re-focus after changing the camera distance. Standard Y-up views: front from +Z, back -Z, right +X, left -X, top +Y, bottom -Y. fov is vertical degrees; viewHeight is orthographic world height. Changes are applied live and saved. Returns the resulting clean preview as vision input together with camera and scene bounds; review this image directly, and use playground_context for per-object bounds. capture_playground saves a deliverable. Omitted sceneId uses the first scene.",
  inputSchema: cameraInputSchema,
  async execute({ packId, sceneId, focusObjectId, ...camera }, ctx) {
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
      toolOutputPart.text(JSON.stringify({ ...playgroundView(preview), ...quickLook(preview) })),
      toolOutputPart.file(base64, { mediaType: "image/png" }),
    ]);
  },
});
