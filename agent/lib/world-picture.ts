import { getPack } from "../../src/main/store.ts";
import { CatkitError, errorInfo } from "../../src/shared/errors.ts";
import { inspectGlbComplexity } from "../../src/shared/glb-complexity.ts";
import type { PlaygroundScene } from "../../src/shared/pack.ts";
import type { ShotSubject } from "../../src/shared/playground-agent.ts";
import { groundSurfaceHeightAt } from "../../src/shared/scene-environment.ts";
import { packWorld } from "../../src/shared/scene-shots.ts";
import { callShot } from "./playground.ts";

/** Below this many pixels on its longer side, a model is a spot of colour. */
const smallest = 16;

/** Where a model the scene doesn't hold has its origin, so that its lowest point stands at `at`. */
function standing(
  scene: PlaygroundScene,
  [x, y, z]: [number, number, number],
  glb: Uint8Array,
): [number, number, number] {
  const ground = Math.max(y, groundSurfaceHeightAt(scene.terrain, x, z));
  return [x, ground - (inspectGlbComplexity(glb).bounds?.min[1] ?? 0), z];
}

/** What the numbers say that a glance at the picture may miss. None of it fails a build. */
function notes(shot: string, { onScreen }: ShotSubject): string[] {
  if (!onScreen) return [`Out of the ${shot} shot: no copy of it is in the picture.`];
  const { width, height, cut } = onScreen;
  return [
    ...(Math.max(width, height) < smallest
      ? [`Only ${width} × ${height} pixels in the ${shot} shot: shape and colour must carry it.`]
      : []),
    ...(cut ? [`The edge of the ${shot} shot cuts it off.`] : []),
  ];
}

export interface WorldPicture {
  world: {
    scene: string;
    shot: string;
    /** Width and height of its largest copy, in pixels. */
    onScreen?: [number, number];
    /** The middle of that copy, in pixels from the top left. */
    center?: [number, number];
    /** Copies the scene holds; with 0, it stood in the scene for this picture only. */
    copies: number;
    notes?: string[];
  };
  worldBase64: string;
}

const worldMissing = () =>
  new CatkitError(
    "missing",
    "This pack has no world to show models in.",
    'Save a camera of a scene with set_playground_camera { shot: {"name":"Game","width":1280,"height":720,"worldAt":[0,0,0]} }, then ask again.',
  );

/** Fails before any work when a picture in the pack's world is asked for and it has none. */
export function requireWorld(packId: string): void {
  if (!packWorld(getPack(packId))) throw worldMissing();
}

/** The pack's scene in its light, through its game camera, with the model's selected version in it. */
export async function worldPicture(
  packId: string,
  modelId: string,
  glb: Uint8Array,
  signal?: AbortSignal,
): Promise<WorldPicture> {
  const world = packWorld(getPack(packId));
  if (!world) throw worldMissing();
  const { scene, shot, at } = world;
  const { subject, base64 } = await callShot(
    packId,
    scene.id,
    {
      width: shot.width,
      height: shot.height,
      camera: shot.camera,
      subject: { modelId, position: standing(scene, at, glb) },
    },
    signal,
  );
  const found: ShotSubject = subject ?? { copies: 0 };
  const said = notes(shot.name, found);
  const { onScreen } = found;
  return {
    world: {
      scene: scene.name,
      shot: shot.name,
      ...(onScreen && { onScreen: [onScreen.width, onScreen.height], center: onScreen.center }),
      copies: found.copies,
      ...(said.length && { notes: said }),
    },
    worldBase64: base64,
  };
}

/** The same beside a build that is already saved: a picture that can't be drawn says why instead. */
export async function buildInWorld(
  packId: string,
  modelId: string,
  glb: Uint8Array,
  signal?: AbortSignal,
): Promise<{ picture: WorldPicture | { worldError: string }; ms: number } | undefined> {
  if (!packWorld(getPack(packId))) return undefined;
  const started = performance.now();
  const picture = await worldPicture(packId, modelId, glb, signal).catch((cause: unknown) => {
    const { message, next } = errorInfo(cause);
    return { worldError: `The model is saved. ${message}${next ? ` ${next}` : ""}` };
  });
  return { picture, ms: Math.round(performance.now() - started) };
}
