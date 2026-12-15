import { z } from "zod";
import { itemId, vector3 } from "./schema-json.ts";

const position = vector3(z.number().finite().min(-100).max(100));
const common = {
  id: itemId(),
  name: z.string().trim().min(1).max(80),
  position,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a six-digit hex color."),
  intensity: z
    .number()
    .finite()
    .min(0)
    .max(500)
    .describe(
      "Light strength in candela. A warm lantern usually needs 8–25 within a few world units.",
    ),
  distance: z.number().finite().min(0.25).max(100).describe("Reach in world units."),
  decay: z.number().finite().min(1).max(2).describe("Falloff; 2 is inverse square."),
  castShadow: z.boolean(),
  enabled: z.boolean().optional(),
};
export const sceneLightSchema = z
  .discriminatedUnion("type", [
    z.object({ ...common, type: z.literal("point") }).strict(),
    z
      .object({
        ...common,
        type: z.literal("spot"),
        target: position,
        angle: z
          .number()
          .finite()
          .min(0.05)
          .max(Math.PI / 2)
          .describe("Spot cone half-angle in radians."),
        penumbra: z.number().finite().min(0).max(1),
      })
      .strict(),
  ])
  .superRefine((light, context) => {
    if (
      light.type === "spot" &&
      light.target.every((value, index) => value === light.position[index])
    )
      context.addIssue({
        code: "custom",
        message: "Aim the spotlight at a target distinct from its position.",
      });
  });
export type SceneLight = z.infer<typeof sceneLightSchema>;
export const lightShadowViews = (light: SceneLight): number =>
  light.castShadow && light.enabled !== false ? (light.type === "point" ? 6 : 1) : 0;
export const sceneLightsSchema = z
  .array(sceneLightSchema)
  .max(12)
  .superRefine((lights, context) => {
    const ids = new Set<string>();
    let shadowViews = 0,
      shadowLights = 0;
    for (const light of lights) {
      if (ids.has(light.id))
        context.addIssue({ code: "custom", message: `Duplicate light ID: ${light.id}` });
      ids.add(light.id);
      const views = lightShadowViews(light);
      shadowViews += views;
      if (views) shadowLights++;
    }
    if (shadowLights > 4 || shadowViews > 12)
      context.addIssue({
        code: "custom",
        message:
          "Use at most 4 shadow-casting local lights and 12 shadow views (a point light uses 6, a spotlight uses 1).",
      });
  });

export function defaultSceneLight(type: SceneLight["type"], id: string): SceneLight {
  const base = {
    id,
    name: type === "point" ? "Warm lantern" : "Warm spotlight",
    position: [0, 1.6, 0] as [number, number, number],
    color: "#ffba70",
    intensity: type === "point" ? 12 : 35,
    distance: type === "point" ? 6 : 10,
    decay: 2,
    castShadow: false,
  };
  return type === "point"
    ? { ...base, type }
    : { ...base, type, position: [0, 4, 2], target: [0, 0, 0], angle: Math.PI / 5, penumbra: 0.6 };
}
