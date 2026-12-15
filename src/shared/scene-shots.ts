import { z } from "zod";
import type { PlaygroundScene } from "./pack.ts";
import type { PlaygroundCamera } from "./playground-agent.ts";
import { sentAs, vector3 } from "./schema-json.ts";

const name = z.string().trim().min(1);
const vector = vector3(z.number());
const lens = z.number().positive().lt(180);
export const attachmentSchema = z.object({ to: name, spot: name, with: name.optional() });
export const worldSchema = z.object({ sceneId: name, shotId: name, at: vector });
const seconds = z.number().positive().max(30);
export const packFilmSchema = z.object({
  path: z.string().regex(/^films\/[\w-]+\.(?:webm|gif)$/),
  name,
  sceneId: name,
  shotId: name,
  seconds,
  createdAt: z.iso.datetime(),
});
const motion = z
  .object({
    objectId: name.optional(),
    modelId: name.optional().describe("Every copy of it, instead of objectId."),
    clip: name.optional().describe("One of the model's clips."),
    path: z
      .array(vector)
      .min(2)
      .max(200)
      .optional()
      .describe("Y-up points objectId moves through, on a smooth curve."),
    closed: z.boolean().optional().describe("Join the path's ends."),
    turn: z.boolean().optional().describe("Face along the path."),
  })
  .refine(
    (m) => !!m.objectId !== !!m.modelId && !!(m.clip || m.path),
    "Choose one object or model and a clip or path.",
  )
  .refine((m) => !m.path || !!m.objectId, "A path moves one object: give its objectId.")
  .refine((m) => !m.closed || (m.path?.length ?? 0) > 2, "A closed path needs three points.");
export const filmSchema = z
  .object({
    seconds,
    fps: sentAs(z.union([z.literal(10), z.literal(20), z.literal(30), z.literal(60)]).default(30), {
      enum: [10, 20, 30, 60],
      default: 30,
    }),
    loop: z.boolean().optional(),
    orbit: z
      .number()
      .min(-3600)
      .max(3600)
      .optional()
      .describe("Degrees around the target; less than a whole turn swings back in a loop."),
    cameraKeys: z
      .array(
        z.object({
          at: z.number().nonnegative().describe("Seconds."),
          position: vector,
          target: vector,
          fov: lens.optional(),
        }),
      )
      .min(2)
      .max(100)
      .optional()
      .describe("Camera moves, instead of orbit."),
    objects: z.array(motion).max(200).optional(),
  })
  .refine((f) => f.orbit === undefined || !f.cameraKeys, "Choose orbit or camera keys.")
  .refine(
    (f) =>
      f.cameraKeys?.every((k, i, keys) => k.at <= f.seconds && (!i || k.at > keys[i - 1]!.at)) ??
      true,
    "Camera keys must advance in time within the film.",
  );
export type ShotFilm = z.infer<typeof filmSchema>;
/** `sheet` is only the eight frames that show an agent the film, without encoding it. */
export type FilmFormat = "webm" | "gif" | "sheet";
/** How many frames the sheet has, left to right and top to bottom. */
export const sheetFrames = 8;
export interface FilmRequest {
  packId: string;
  sceneId: string;
  /** Saved or not; its film is drawn at its size. */
  shot: Omit<SceneShot, "id" | "film"> & { film: ShotFilm };
  format: FilmFormat;
}
export interface FilmResult {
  seconds: number;
  fps: number;
  frames: number;
  width: number;
  height: number;
  /**
   * For a loop: the share of pixels that change where the end meets the start, and what moves them.
   * `fades` says that its particles or effects don't get there by themselves, and fade into it.
   */
  seam?: { changed: number; fades?: boolean; cause?: string };
  notes: string[];
  /** The sheet, as a base64 PNG. */
  sheet: string;
}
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

/** The scene's own camera, which shots leave alone. */
export const sceneCamera = (scene: PlaygroundScene): PlaygroundCamera => ({
  position: scene.camera,
  target: scene.cameraTarget ?? [0, 0.7, 0],
  projection: scene.cameraProjection ?? "perspective",
  fov: scene.cameraFov ?? 36,
  ...(scene.cameraViewHeight === undefined ? {} : { viewHeight: scene.cameraViewHeight }),
});

const rounded = ([x, y, z]: [number, number, number]): [number, number, number] => {
  const round = (value: number) => Math.round(value * 10_000) / 10_000;
  return [round(x), round(y), round(z)];
};

/** A viewport's camera as a shot keeps it: to a tenth of a millimetre, and only with what it uses. */
export const shotCamera = (camera: PlaygroundCamera): SceneShot["camera"] => ({
  position: rounded(camera.position),
  target: rounded(camera.target),
  projection: camera.projection,
  fov: camera.fov,
  ...(camera.projection === "orthographic" && camera.viewHeight !== undefined
    ? { viewHeight: camera.viewHeight }
    : {}),
});

const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
export const shotNamed = (scene: PlaygroundScene, wanted: string): SceneShot | undefined =>
  scene.shots?.find((shot) => sameName(shot.name, wanted.trim()));

/**
 * Saves a shot in the scene: over the one of its name, whose ID stays, or as a new one. The film
 * stays too unless one is given, or null to take it away.
 */
export function putShot(
  scene: PlaygroundScene,
  {
    name,
    width,
    height,
    camera,
    film,
  }: Pick<SceneShot, "name" | "width" | "height" | "camera"> & { film?: ShotFilm | null },
): { scene: PlaygroundScene; shot: SceneShot } {
  const shots = scene.shots ?? [];
  const found = shotNamed(scene, name);
  const { film: kept, ...named } = found ?? { id: crypto.randomUUID(), name: name.trim() };
  const filmed = film === undefined ? kept : film;
  const shot: SceneShot = {
    ...named,
    width,
    height,
    camera: shotCamera(camera),
    ...(filmed && { film: filmed }),
  };
  return {
    scene: {
      ...scene,
      shots: found ? shots.map((item) => (item === found ? shot : item)) : [...shots, shot],
    },
    shot,
  };
}

export function removeShot({ shots, ...scene }: PlaygroundScene, id: string): PlaygroundScene {
  const kept = shots?.filter((shot) => shot.id !== id) ?? [];
  return { ...scene, ...(kept.length ? { shots: kept } : {}) };
}

const shotsShown = 30;

/** A scene's shots for the agent's context, where a film's keys and paths would only take room. */
export function listShots(shots: SceneShot[] | undefined): {
  shots?: (Omit<SceneShot, "film"> & { filmSeconds?: number })[];
  shotsOmitted?: number;
} {
  if (!shots?.length) return {};
  return {
    shots: shots.slice(0, shotsShown).map(({ film, ...shot }) => ({
      ...shot,
      name: shot.name.slice(0, 120),
      ...(film && { filmSeconds: film.seconds }),
    })),
    ...(shots.length > shotsShown && { shotsOmitted: shots.length - shotsShown }),
  };
}

/** The scene and shot builds are shown in, if the pack has chosen them. */
export function packWorld({ world, scenes }: { world?: PackWorld; scenes: PlaygroundScene[] }) {
  const scene = world && scenes.find((item) => item.id === world.sceneId);
  const shot = scene?.shots?.find((item) => item.id === world!.shotId);
  return scene && shot ? { scene, shot, at: world!.at } : undefined;
}
