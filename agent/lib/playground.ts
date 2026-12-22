import {
  attachmentSchema,
  shotsSchema,
  type FilmRequest,
  type FilmResult,
} from "../../src/shared/scene-shots.ts";
import { sceneLightsSchema } from "../../src/shared/scene-lights.ts";
import { postprocessingSchema } from "../../src/shared/scene-postprocessing.ts";
import { sceneEffectSchema } from "../../src/shared/effects.ts";
import { sceneParticlesSchema } from "../../src/shared/scene-particles.ts";
import { instanceColorsSchema } from "../../src/shared/instance-colors.ts";
import { sceneGroupsSchema } from "../../src/shared/scene-groups.ts";
import { z } from "zod";
import {
  environmentSchema,
  terrainSchema,
  waterSchema,
} from "../../src/shared/scene-environment.ts";
import {
  playgroundMaxResponseBytes,
  playgroundQueueMs,
  playgroundTimeoutMs,
  gameSheetSize,
  type GameCameraInput,
  type ModelClipsResult,
  type PlaygroundCapture,
  type PlaygroundCommand,
  type PlaygroundInput,
  type PlaygroundShot,
  type PlaygroundShotCommand,
} from "../../src/shared/playground-agent.ts";
import { currentInvocation } from "../../src/engine/context.ts";
import { currentThreadId } from "./pack-access.ts";

const vector = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const bounds = z
  .object({ min: vector, max: vector })
  .refine((value) => value.min.every((coordinate, index) => coordinate <= value.max[index]!));
const inspection = z.object({
  packId: z.string().uuid(),
  sceneId: z.string().uuid(),
  scene: z.object({
    id: z.string().uuid(),
    name: z.string(),
    objects: z.array(
      z.object({
        id: z.string().uuid(),
        modelId: z.string().uuid(),
        part: z.string().optional(),
        position: vector,
        rotation: vector,
        scale: z.number().positive(),
        hidden: z.boolean().optional(),
        colors: instanceColorsSchema.optional(),
        attached: attachmentSchema.optional(),
        groupId: z.string().optional(),
      }),
    ),
    shots: shotsSchema.optional(),
    groups: sceneGroupsSchema.optional(),
    background: z.enum(["cream", "sky", "slate"]),
    ground: z.enum(["plain", "grid", "none"]),
    lighting: z.enum(["studio", "warm", "dusk"]),
    environment: environmentSchema.optional(),
    terrain: terrainSchema.optional(),
    water: waterSchema.optional(),
    postprocessing: postprocessingSchema.optional(),
    effects: sceneEffectSchema.array().optional(),
    particles: sceneParticlesSchema.optional(),
    lights: sceneLightsSchema.optional(),
    camera: vector,
    cameraTarget: vector.optional(),
    cameraProjection: z.enum(["perspective", "orthographic"]).optional(),
    cameraFov: z.number().positive().lt(180).optional(),
    cameraViewHeight: z.number().positive().optional(),
  }),
  models: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
      selectedRevisionId: z.string().uuid().nullable(),
    }),
  ),
  captures: z.array(z.string()),
  camera: z.object({
    position: vector,
    target: vector,
    projection: z.enum(["perspective", "orthographic"]),
    fov: z.number().positive().lt(180),
    viewHeight: z.number().positive().optional(),
  }),
  objects: z.array(
    z.object({
      id: z.string().uuid(),
      modelId: z.string().uuid(),
      bounds: bounds.nullable(),
      groundHeight: z.number().finite().optional(),
      hidden: z.boolean().optional(),
      colors: instanceColorsSchema.optional(),
    }),
  ),
  bounds: bounds.nullable(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  selectedObjectId: z.string().uuid().nullable(),
  selectedObjectIds: z.array(z.string().uuid()).optional(),
});
const capture = inspection.extend({ base64: z.string().min(1) });
const envelope = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.string().min(1) }),
]);

function validatePng(base64: string, width: number, height: number): void {
  const bytes = Buffer.from(base64, "base64");
  if (
    bytes.toString("base64") !== base64 ||
    bytes.length < 45 ||
    !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  )
    throw new Error("The playground returned an invalid PNG image.");
  if (bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height)
    throw new Error("The playground PNG dimensions do not match its reported capture size.");
  let offset = 8;
  let hasPixels = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    offset += length + 12;
    if (offset > bytes.length) break;
    if (type === "IDAT" && length > 0) hasPixels = true;
    if (type === "IEND" && length === 0 && offset === bytes.length && hasPixels) return;
  }
  throw new Error("The playground returned an incomplete PNG image.");
}

/** Sends one request to the engine's renderer and returns its unvalidated result. */
async function post(input: PlaygroundInput, signal?: AbortSignal): Promise<unknown> {
  const invocation = currentInvocation();
  if (!invocation) throw new Error("Playground commands run in CatKit's engine.");
  return invocation.playground(input, signal);
}

export async function gameCameraSheet(input: GameCameraInput, signal?: AbortSignal) {
  const { width, height } = gameSheetSize(input);
  const { base64 } = z.object({ base64: z.string() }).parse(await post(input, signal));
  validatePng(base64, width, height);
  return base64;
}

/** Where an open studio window takes playground commands, and the token it expects. */
export interface StudioWindow {
  origin: string;
  token: string;
}

/**
 * Sends one request to the desktop app's viewport. It names the conversation asking, so
 * the app can render it out of the user's view when they are looking at another one; the
 * request may wait while others use the viewport.
 */
export async function postToWindow(
  input: PlaygroundInput,
  { origin, token }: StudioWindow,
  signal?: AbortSignal,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(playgroundQueueMs + playgroundTimeoutMs + 2000);
  const threadId = currentThreadId();
  const response = await fetch(`${origin}/playground`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(threadId ? { ...input, threadId } : input),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch((error: unknown) => {
    if (signal?.aborted) throw error;
    throw new Error("The studio window did not answer. Try again.", {
      cause: error,
    });
  });
  if (!response.body) throw new Error("Empty playground response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > playgroundMaxResponseBytes) {
      await reader.cancel();
      throw new Error("Playground response is too large. Capture at a smaller resolution.");
    }
    chunks.push(value);
  }
  signal?.throwIfAborted();
  const parsedReply = envelope.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  if (!parsedReply.success) throw new Error("Invalid playground response.");
  const reply = parsedReply.data;
  if (!reply.ok) throw new Error(reply.error);
  if (!response.ok) throw new Error(`Playground request failed (${response.status}).`);
  return reply.result;
}

/**
 * Asks an open CatKit window to reload a pack, naming the tool that changed it for the
 * undo history. CatKit may be closed, so failures are ignored.
 */
export async function notifyPackChanged(
  packId: string,
  tool: string,
  { origin, token }: StudioWindow,
): Promise<void> {
  await fetch(`${origin}/pack-changed`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ packId, tool }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => undefined);
}

export async function callPlayground(
  packId: string,
  sceneId: string,
  command: PlaygroundCommand,
  signal?: AbortSignal,
): Promise<PlaygroundCapture> {
  const parsedResult = capture.safeParse(await post({ packId, sceneId, command }, signal));
  if (!parsedResult.success)
    throw new Error(
      "Invalid playground result: camera, object bounds, or image data is missing or malformed.",
    );
  const result = parsedResult.data;
  if (result.packId !== packId || result.sceneId !== sceneId || result.scene.id !== sceneId)
    throw new Error(
      "The playground returned a different pack or scene. Refresh the intended playground and retry.",
    );
  if (
    command.type === "capture" &&
    (result.width !== command.width || result.height !== command.height)
  )
    throw new Error("The playground capture does not match the requested dimensions.");
  validatePng(result.base64, result.width, result.height);
  return result as PlaygroundCapture;
}

const shotResult = inspection
  .pick({ packId: true, sceneId: true, camera: true, width: true, height: true })
  .extend({
    subject: z
      .object({
        copies: z.number().int().nonnegative(),
        onScreen: z
          .object({
            width: z.number().int().positive(),
            height: z.number().int().positive(),
            center: z.tuple([z.number().int(), z.number().int()]),
            cut: z.boolean(),
          })
          .optional(),
      })
      .optional(),
    base64: z.string().min(1),
  });

/** Draws a scene through a camera of its own, out of sight and at an exact size. */
export async function callShot(
  packId: string,
  sceneId: string,
  shot: Omit<PlaygroundShotCommand, "type">,
  signal?: AbortSignal,
): Promise<PlaygroundShot> {
  const parsed = shotResult.safeParse(
    await post({ packId, sceneId, command: { type: "shot", ...shot } }, signal),
  );
  if (!parsed.success) throw new Error("The renderer returned an invalid picture. Try again.");
  const result = parsed.data;
  if (result.packId !== packId || result.sceneId !== sceneId)
    throw new Error("The renderer drew a different pack or scene. Try again.");
  if (result.width !== shot.width || result.height !== shot.height)
    throw new Error("The picture is not the size asked for. Try again.");
  validatePng(result.base64, result.width, result.height);
  return result as PlaygroundShot;
}

/** Films a shot of a saved scene. The shot itself needn't be saved. */
export async function callFilm(request: FilmRequest, signal?: AbortSignal) {
  const invocation = currentInvocation();
  if (!invocation) throw new Error("Films are made in CatKit's engine.");
  return invocation.film(request, signal);
}

/** What a film tells the model beside its sheet of frames. */
export function filmView({ sheet: _sheet, notes, ...film }: FilmResult) {
  return {
    ...film,
    ...(notes.length && {
      notes: notes.slice(0, 5),
      ...(notes.length > 5 && { notesOmitted: notes.length - 5 }),
    }),
  };
}

const clipPlayback = z.object({
  name: z.string(),
  seconds: z.number().finite(),
  loop: z.boolean(),
  tracks: z.number().int(),
  unboundTracks: z.array(z.string()),
  move: z.number().finite(),
  turn: z.number().finite(),
  lowest: z.number().finite(),
  expression: z.number().finite().optional(),
  loopGap: z.object({ move: z.number().finite(), turn: z.number().finite() }).optional(),
  rootTravel: z.number().finite().optional(),
  defects: z.array(z.string()),
});
const modelClips = z.object({
  packId: z.string().uuid(),
  modelId: z.string().uuid(),
  revisionId: z.string().uuid(),
  clips: z.array(clipPlayback),
  framesPerClip: z.number().int().positive(),
  views: z.array(z.string()).min(1),
  frameSize: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  base64: z.string().min(1),
});

/**
 * Plays every clip of the model's selected version in CatKit's Model view, the
 * same three.js viewport the person sees, and returns the measurements with one
 * row of frames per clip and view.
 */
export async function playModelClips(
  packId: string,
  modelId: string,
  revisionId: string,
  signal?: AbortSignal,
): Promise<ModelClipsResult> {
  const parsed = modelClips.safeParse(
    await post({ packId, modelId, command: { type: "play-clips", revisionId } }, signal),
  );
  if (!parsed.success) throw new Error("Invalid clip playback result.");
  const result = parsed.data;
  if (result.packId !== packId || result.modelId !== modelId || result.revisionId !== revisionId)
    throw new Error("The viewport played a different model or version. Retry.");
  validatePng(result.base64, result.width, result.height);
  return result as ModelClipsResult;
}

/** The most selected object IDs a result lists. */
const selectionShown = 20;

/**
 * The window's selection, cut to its first IDs and a count: with a whole scene of
 * 1,368 objects selected, every view result carried 53K characters of IDs.
 */
export function selection(ids: string[] | undefined) {
  if (!ids) return {};
  return ids.length > selectionShown
    ? { selectedObjectIds: ids.slice(0, selectionShown), selectedCount: ids.length }
    : { selectedObjectIds: ids };
}

/**
 * What a camera, capture or ground result tells the model besides its image: the
 * camera, scene bounds and view, without the scene, per-object bounds and pack
 * models that playground_context already returns. A large scene would otherwise
 * add the same 30K tokens to the context with every view.
 */
/** What a tool's live picture is, beside a capture of the same view. */
export const quickLook = ({ width, height }: { width: number; height: number }) => ({
  picture: `A quick look, ${width}×${height}. capture_playground also traces the light, which changes glow and shadows, and its width and height decide how much the sides show.`,
});

export function playgroundView<T extends Omit<PlaygroundCapture, "base64">>({
  scene: _scene,
  objects,
  models: _models,
  captures: _captures,
  ...view
}: T) {
  return {
    ...view,
    ...selection(view.selectedObjectIds),
    objectCount: objects.length,
    hiddenObjectCount: objects.filter((object) => object.hidden).length,
  };
}
