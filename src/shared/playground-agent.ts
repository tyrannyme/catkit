import { z } from "zod";
import type { PlaygroundScene } from "./pack.ts";
import { uuid, vector3 } from "./schema-json.ts";

export const playgroundTimeoutMs = 25_000;
/** How long a request may wait for the viewport while other conversations use it. */
export const playgroundQueueMs = 4 * 60_000;
export const playgroundMaxResponseBytes = 42 * 1024 * 1024;
const vector = vector3();
export const playgroundCameraSchema = z
  .object({
    type: z.literal("camera"),
    position: vector.optional(),
    target: vector.optional(),
    projection: z.enum(["perspective", "orthographic"]).optional(),
    fov: z.number().min(5).max(120).optional(),
    viewHeight: z.number().positive().max(10_000).optional(),
    frameObjectIds: z.array(uuid()).min(1).max(1000).optional(),
    frameAll: z.boolean().optional(),
    view: z.enum(["front", "back", "right", "left", "top", "bottom"]).optional(),
  })
  .strict();
export const playgroundCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("inspect") }).strict(),
  z
    .object({
      type: z.literal("ground"),
      objectIds: z.array(z.string().uuid()).min(1).max(1000).optional(),
    })
    .strict(),
  playgroundCameraSchema,
  z
    .object({
      type: z.literal("capture"),
      width: z.number().int().min(64).max(4096),
      height: z.number().int().min(64).max(4096),
    })
    .strict(),
]);
const aim = playgroundCameraSchema.pick({ frameObjectIds: true, frameAll: true, view: true });
/**
 * Draws the scene through a camera of its own, at an exact size, and leaves the scene's
 * camera and the person's view alone. It always renders out of sight.
 */
export const playgroundShotSchema = aim
  .extend({
    type: z.literal("shot"),
    width: z.number().int().min(64).max(4096),
    height: z.number().int().min(64).max(4096),
    /** Where the camera stands; framing starts from here. */
    camera: z
      .object({
        position: vector,
        target: vector,
        projection: z.enum(["perspective", "orthographic"]),
        fov: z.number().positive().lt(180),
        viewHeight: z.number().positive().optional(),
      })
      .strict(),
    /** Measured in the picture. A model the scene shows no copy of stands at `position` for it. */
    subject: z.object({ modelId: z.string().uuid(), position: vector }).strict().optional(),
    /** Waits for the path tracer, as a final capture does. */
    trace: z.boolean().optional(),
  })
  .strict();
export type PlaygroundShotCommand = z.infer<typeof playgroundShotSchema>;
export const sceneInputSchema = z
  .object({
    packId: z.string().uuid(),
    sceneId: z.string().uuid(),
    command: playgroundCommandSchema,
    /** The conversation asking; absent from Claude Code, which has none. */
    threadId: z.string().uuid().optional(),
  })
  .strict();
export const shotInputSchema = sceneInputSchema.extend({ command: playgroundShotSchema }).strict();
/** Plays every clip of a model's version in the Model view. */
export const modelClipsInputSchema = z
  .object({
    packId: z.string().uuid(),
    modelId: z.string().uuid(),
    command: z.object({ type: z.literal("play-clips"), revisionId: z.string().uuid() }).strict(),
    threadId: z.string().uuid().optional(),
  })
  .strict();
export const gameCameraSchema = z.object({
  width: z.number().int().min(1).max(4096).default(640),
  height: z.number().int().min(1).max(4096).default(360),
  fov: z.number().positive().lt(180),
  distances: z.array(z.number().positive().max(10000)).min(1).max(6),
});
const gameInputSchema = z
  .object({
    packId: uuid(),
    paths: z.array(z.string().min(1)).min(1).max(8),
    command: gameCameraSchema.extend({ type: z.literal("game-camera") }).strict(),
    threadId: uuid().optional(),
  })
  .strict();
export type GameCameraInput = z.infer<typeof gameInputSchema>;

/** The sheet keeps every source pixel. Split large requests instead of shrinking them. */
export function gameSheetSize({ paths, command }: GameCameraInput) {
  const width = command.width * command.distances.length;
  const height = command.height * paths.length;
  if (width > 4096 || height > 4096 || width * height > 4_194_304)
    throw new Error(
      "The sheet exceeds 4096 pixels per side or 4 megapixels. Ask for fewer models or distances.",
    );
  return { width, height };
}

export interface GameCameraResult {
  base64: string;
}

export const playgroundInputSchema = z.union([
  gameInputSchema,
  sceneInputSchema,
  shotInputSchema,
  modelClipsInputSchema,
]);
export type PlaygroundCommand = z.infer<typeof playgroundCommandSchema>;
export type PlaygroundInput = z.infer<typeof playgroundInputSchema>;
export type PlaygroundRequest = PlaygroundInput & { requestId: string };
export type PlaygroundVector = [number, number, number];
export interface PlaygroundBounds {
  min: PlaygroundVector;
  max: PlaygroundVector;
}
export interface PlaygroundCamera {
  position: PlaygroundVector;
  target: PlaygroundVector;
  projection: "perspective" | "orthographic";
  fov: number;
  viewHeight?: number | undefined;
}
export interface PlaygroundInspection {
  packId: string;
  sceneId: string;
  scene: PlaygroundScene;
  models: { id: string; name: string; selectedRevisionId: string | null }[];
  captures: string[];
  camera: PlaygroundCamera;
  objects: {
    id: string;
    modelId: string;
    hidden?: boolean;
    bounds: PlaygroundBounds | null;
    groundHeight?: number;
  }[];
  bounds: PlaygroundBounds | null;
  width: number;
  height: number;
  /** The object the user selected last, when any. */
  selectedObjectId: string | null;
  /** Every object the user has selected. */
  selectedObjectIds?: string[];
}
export interface PlaygroundCapture extends PlaygroundInspection {
  base64: string;
}
/** Where a shot shows a model, in pixels from the picture's top left. */
export interface ShotSubject {
  /** Copies the scene shows; 0 when the model only stood there for the picture. */
  copies: number;
  /** The copy that takes the most room, as far as the picture shows it; absent when none is in it. */
  onScreen?: { width: number; height: number; center: [number, number]; cut: boolean };
}
/** A shot's picture. It leaves out the scene, whose every object would be measured for it. */
export interface PlaygroundShot {
  packId: string;
  sceneId: string;
  camera: PlaygroundCamera;
  width: number;
  height: number;
  subject?: ShotSubject;
  base64: string;
}
/** One clip as the viewport played it. Distances are in metres, turns in degrees. */
export interface ClipPlayback {
  name: string;
  seconds: number;
  loop: boolean;
  tracks: number;
  /** Tracks naming parts the model does not have, which play nothing. */
  unboundTracks: string[];
  /** Furthest any part moved and turned from rest. */
  move: number;
  turn: number;
  /** Lowest point reached, relative to the ground at rest. */
  lowest: number;
  /** Highest weight any expression reached, from 0 to 1. */
  expression?: number;
  /**
   * For looping clips: how far the last pose is from the first, relative to the Root bone
   * of a model with root motion.
   */
  loopGap?: { move: number; turn: number };
  /** Root motion: how far the clip carries the Root bone from its first frame to its last, in metres. */
  rootTravel?: number;
  defects: string[];
}
/** Every clip played in the Model view, with one row of frames per clip and view in `base64`. */
export interface ModelClipsResult {
  packId: string;
  modelId: string;
  revisionId: string;
  clips: ClipPlayback[];
  framesPerClip: number;
  /** The camera of each of a clip's rows, top to bottom. */
  views: string[];
  frameSize: number;
  width: number;
  height: number;
  base64: string;
}
/** Every playground operation returns pixels from the resulting live view. */
export type PlaygroundResult = PlaygroundCapture;
export type PlaygroundReply =
  | { ok: true; result: PlaygroundResult | PlaygroundShot | ModelClipsResult | GameCameraResult }
  | { ok: false; error: string };
