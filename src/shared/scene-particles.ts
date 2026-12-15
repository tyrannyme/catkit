import { z } from "zod";
import { itemId, vector3 } from "./schema-json.ts";

export const particlePresets = ["fireflies", "dust", "embers", "snow"] as const;

export const particleEmitterSchema = z
  .object({
    id: itemId(),
    name: z.string().trim().min(1).max(80),
    preset: z.enum(particlePresets),
    center: vector3(z.number().finite().min(-100).max(100)),
    bounds: vector3(z.number().finite().min(0.1).max(50)),
    count: z.number().int().min(1).max(1000),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a six-digit hex color."),
    size: z.number().finite().min(0.01).max(0.5),
    speed: z.number().finite().min(0).max(3),
    seed: z.number().int().min(0).max(2147483647).default(1),
  })
  .strict();

export const sceneParticlesSchema = z
  .array(particleEmitterSchema)
  .max(8)
  .superRefine((emitters, context) => {
    const ids = new Set<string>();
    let count = 0;
    for (const emitter of emitters) {
      if (ids.has(emitter.id))
        context.addIssue({
          code: "custom",
          message: `Duplicate particle emitter ID: ${emitter.id}`,
        });
      ids.add(emitter.id);
      count += emitter.count;
    }
    if (count > 4000)
      context.addIssue({ code: "custom", message: "A scene supports at most 4000 particles." });
  });

export type SceneParticleEmitter = z.infer<typeof particleEmitterSchema>;

/** A useful starting point; callers provide the persistent ID. */
export function defaultParticleEmitter(
  preset: SceneParticleEmitter["preset"],
  id: string,
): SceneParticleEmitter {
  const defaults = {
    fireflies: { name: "Fireflies", count: 100, color: "#ffdc79", size: 0.13, speed: 0.8 },
    dust: { name: "Dust motes", count: 250, color: "#fff1d2", size: 0.07, speed: 0.45 },
    embers: { name: "Embers", count: 140, color: "#ff8c45", size: 0.09, speed: 1 },
    snow: { name: "Snow", count: 500, color: "#f5f9ff", size: 0.11, speed: 0.8 },
  }[preset];
  return {
    id,
    preset,
    ...defaults,
    center: [0, 2.5, 0],
    bounds: [8, 5, 8],
    seed: 1,
  };
}
