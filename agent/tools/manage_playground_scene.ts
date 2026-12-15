import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { updateScene } from "../../src/main/store.ts";
import { createEmptyScene, duplicateScene } from "../../src/shared/scene-management.ts";
import { writablePack } from "../lib/pack-access.ts";

const name = z.string().trim().min(1).max(80);
export const manageSceneSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), packId: z.string().uuid(), name }),
  z.object({
    action: z.literal("duplicate"),
    packId: z.string().uuid(),
    sceneId: z.string().uuid(),
    name,
  }),
  z.object({
    action: z.literal("rename"),
    packId: z.string().uuid(),
    sceneId: z.string().uuid(),
    name,
  }),
]);

export default defineTool({
  description:
    "Create an empty playground scene, duplicate an existing scene with all its objects and settings, or rename a scene. Use this to make separate previews in one pack. sceneId is required for duplicate and rename. Returns the saved scene ID and scene list; pass the ID to subsequent playground tools.",
  inputSchema: manageSceneSchema,
  execute(input) {
    writablePack(input.packId);
    // Names are checked and the scene saved inside the pack's lock, so two
    // conversations can't both create a scene of the same name.
    const { pack: saved, result: scene } = updateScene(
      input.packId,
      input.action === "create" ? undefined : input.sceneId,
      (found, pack) => {
        const source = input.action === "create" ? undefined : found;
        if (input.action !== "create" && (!source || source.id !== input.sceneId))
          throw new Error("Playground scene not found in this pack.");
        if (
          pack.scenes.some(
            (scene) =>
              scene.name.toLocaleLowerCase() === input.name.toLocaleLowerCase() &&
              !(input.action === "rename" && scene.id === input.sceneId),
          )
        )
          throw new Error("A scene with this name already exists in the pack.");
        const scene =
          input.action === "create"
            ? createEmptyScene(input.name)
            : input.action === "duplicate"
              ? duplicateScene(source!, input.name)
              : { ...source!, name: input.name };
        return { scene, result: scene };
      },
    );
    return {
      sceneId: scene.id,
      sceneName: scene.name,
      scenes: saved.scenes.map((item) => ({ id: item.id, name: item.name })),
    };
  },
});
