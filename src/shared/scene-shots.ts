import { z } from "zod";
import type { PlaygroundScene } from "./pack.ts";

const name = z.string().trim().min(1);
const vector = z.tuple([z.number(), z.number(), z.number()]);
const lens = z.number().positive().lt(180);
export const attachmentSchema = z.object({ to: name, spot: name, with: name.optional() });
export const worldSchema = z.object({ sceneId: name, shotId: name, at: vector });
const seconds = z.number().positive().max(30);
export const packFilmSchema = z.object({
  path: z.string().regex(/^films\/[\w-]+\.webm$/),
  name,
  sceneId: name,
  shotId: name,
  seconds,
  createdAt: z.iso.datetime(),
});
const motion = z
  .object({
    objectId: name.optional(),
    modelId: name.optional(),
    clip: name.optional(),
    path: z.array(vector).min(2).optional(),
    closed: z.boolean().optional(),
    turn: z.boolean().optional(),
  })
  .refine(
    (m) => !!m.objectId !== !!m.modelId && !!(m.clip || m.path),
    "Choose one object or model and a clip or path.",
  );
export const filmSchema = z
  .object({
    seconds,
    fps: z.union([z.literal(10), z.literal(20), z.literal(30), z.literal(60)]),
    loop: z.boolean().optional(),
    orbit: z.number().optional(),
    cameraKeys: z
      .array(
        z.object({
          at: z.number().nonnegative(),
          position: vector,
          target: vector,
          fov: lens.optional(),
        }),
      )
      .min(2)
      .optional(),
    objects: z.array(motion).optional(),
  })
  .refine((f) => f.orbit === undefined || !f.cameraKeys, "Choose orbit or camera keys.")
  .refine(
    (f) =>
      f.cameraKeys?.every((k, i, keys) => k.at <= f.seconds && (!i || k.at > keys[i - 1]!.at)) ??
      true,
    "Camera keys must advance in time within the film.",
  );
export const shotSchema = z
  .object({
    id: name,
    name,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    camera: z.object({
      position: vector,
      target: vector,
      projection: z.enum(["perspective", "orthographic"]),
      fov: lens,
      viewHeight: z.number().positive().optional(),
    }),
    film: filmSchema.optional(),
  })
  .refine(
    (s) => !s.film || (s.width <= 1920 && s.height <= 1080),
    "Films can be up to 1920 × 1080.",
  );
export const shotsSchema = z
  .array(shotSchema)
  .refine(
    (shots) => new Set(shots.map((s) => s.id)).size === shots.length,
    "Shot IDs must be unique.",
  );
export type SceneShot = z.infer<typeof shotSchema>;
export type PackFilm = z.infer<typeof packFilmSchema>;
export type SceneAttachment = z.infer<typeof attachmentSchema>;
export type PackWorld = z.infer<typeof worldSchema>;

export function validateAttachments(objects: PlaygroundScene["objects"]) {
  const parents = new Map<string, string>();
  for (const o of objects)
    if (o.attached !== undefined) parents.set(o.id, attachmentSchema.parse(o.attached).to);
  if (!parents.size) return;
  const ids = new Set(objects.map((o) => o.id));
  const checked = new Set<string>();
  for (const start of parents.keys()) {
    const path = new Set<string>();
    let id: string | undefined = start;
    while (id !== undefined && !checked.has(id)) {
      if (!ids.has(id)) throw new Error("Attachment references a missing object.");
      if (path.has(id)) throw new Error("Attachments cannot form a cycle.");
      path.add(id);
      id = parents.get(id);
    }
    for (const item of path) checked.add(item);
  }
}
