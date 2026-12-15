import * as THREE from "three";
import { gifPalette, recordGif, recordVideo } from "./clip-video.ts";
import { createClipPlayer, type ClipChange, type ClipTimeline } from "./viewport-clips.ts";
import type { SceneObject } from "../shared/pack.ts";
import type { PlaygroundCamera } from "../shared/playground-agent.ts";
import {
  sheetFrames,
  type FilmRequest,
  type FilmResult,
  type ShotFilm,
} from "../shared/scene-shots.ts";

/** A clip played further than this from its own speed looks wrong, and the film says so. */
const speedTolerance = 0.1;
/** Seconds over which a loop's particles and effects fade into the ones that came before its start. */
const fadeSeconds = 0.5;
/** A GIF holds whole hundredths of a second for each frame, and browsers slow down below 2. */
const gifRate = 20;
/** A channel that changes by less than this, of 255, is not a change anyone sees. */
const seenChange = 12;
/** The share of changed pixels a loop may have; a small object that jumps changes more. */
const seamTolerance = 0.0005;

type Asset = { root: THREE.Object3D; content: THREE.Object3D };
type Shot = FilmRequest["shot"];

/**
 * How fast a clip plays in a film. A loop needs whole cycles of it; `better` is a length near
 * the film's that would have them at the clip's own speed.
 */
export function clipFit(
  clip: { duration: number; loop: boolean },
  film: Pick<ShotFilm, "seconds" | "loop">,
): { rate: number; better?: number } {
  if (!film.loop || !clip.loop || !(clip.duration > 0)) return { rate: 1 };
  const cycles = Math.max(1, Math.round(film.seconds / clip.duration));
  const rate = (cycles * clip.duration) / film.seconds;
  if (Math.abs(rate - 1) <= speedTolerance) return { rate };
  return { rate, better: Number((cycles * clip.duration).toFixed(2)) };
}

/** Where the camera is at a time of the film. */
export function filmCamera(shot: Shot, seconds: number): PlaygroundCamera {
  const { film, camera } = shot;
  const { cameraKeys: keys, orbit } = film;
  if (keys) {
    const at = THREE.MathUtils.clamp(seconds, keys[0]!.at, keys.at(-1)!.at);
    const index = Math.max(
      0,
      Math.min(
        keys.findLastIndex((key) => key.at <= at),
        keys.length - 2,
      ),
    );
    const [from, to] = [keys[index]!, keys[index + 1]!];
    const span = to.at - from.at;
    const smooth = (read: (key: NonNullable<ShotFilm["cameraKeys"]>[number]) => number) => {
      // Three keys give a speed to pass through one at; a pair of them is a straight line.
      const slope = (i: number) => {
        const [before, after] = [
          keys[Math.max(i - 1, 0)]!,
          keys[Math.min(i + 1, keys.length - 1)]!,
        ];
        return (read(after) - read(before)) / (after.at - before.at);
      };
      const t = (at - from.at) / span;
      const [t2, t3] = [t * t, t * t * t];
      return (
        (2 * t3 - 3 * t2 + 1) * read(from) +
        (t3 - 2 * t2 + t) * span * slope(index) +
        (3 * t2 - 2 * t3) * read(to) +
        (t3 - t2) * span * slope(index + 1)
      );
    };
    const point = (name: "position" | "target"): [number, number, number] => [
      smooth((key) => key[name][0]),
      smooth((key) => key[name][1]),
      smooth((key) => key[name][2]),
    ];
    return {
      ...camera,
      position: point("position"),
      target: point("target"),
      fov: smooth((key) => key.fov ?? camera.fov),
    };
  }
  if (!orbit) return camera;
  const part = seconds / film.seconds;
  const swings = film.loop && orbit % 360 !== 0;
  const turned = orbit * (swings ? (1 - Math.cos(2 * Math.PI * part)) / 2 : part);
  const target = new THREE.Vector3(...camera.target);
  const position = new THREE.Vector3(...camera.position)
    .sub(target)
    .applyAxisAngle(THREE.Object3D.DEFAULT_UP, THREE.MathUtils.degToRad(turned))
    .add(target);
  return { ...camera, position: position.toArray() };
}

type Mover = {
  id: string;
  label: string;
  root: THREE.Object3D;
  rest: { position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3 };
  path?: { curve: THREE.CatmullRomCurve3; turn: boolean };
  clip?: {
    name: string;
    duration: number;
    rate: number;
    player: ReturnType<typeof createClipPlayer>;
    content: THREE.Object3D;
  };
  /** The spot it sits on, or the whole object when the spot is gone, and where it sits from there. */
  seat?: { on: THREE.Object3D; parent: THREE.Object3D; offset: THREE.Matrix4 };
};

/**
 * A shot's film on the objects as the viewport placed them. Only what the film moves is
 * touched: objects on a path or playing a clip, and the pieces attached to them.
 */
export function createFilm({
  shot,
  objects,
  placed,
  nameOf,
  aim,
}: {
  shot: Shot;
  objects: readonly SceneObject[];
  placed(id: string): Asset | undefined;
  nameOf(modelId: string): string;
  /** Points the viewport's camera, and returns it. */
  aim(camera: PlaygroundCamera): THREE.Camera;
}) {
  const { film } = shot;
  const notes = new Set<string>();
  const asked = new Map<string, { clip?: string; path?: Mover["path"] }>();
  const shown = new Map(objects.map((object) => [object.id, object]));
  // A model's entries first, so that what one copy does of its own replaces them.
  for (const motion of (film.objects ?? []).toSorted(
    (a, b) => Number(!!a.objectId) - Number(!!b.objectId),
  )) {
    const copies = motion.objectId
      ? [motion.objectId]
      : objects.filter(({ modelId }) => modelId === motion.modelId).map(({ id }) => id);
    if (!copies.length) throw new Error(`The scene has no ${nameOf(motion.modelId!)} to film.`);
    const points = motion.path?.map((point) => new THREE.Vector3(...point));
    if (points) {
      const length = points.reduce((sum, p, i) => sum + (i ? p.distanceTo(points[i - 1]!) : 0), 0);
      if (!(length > 0)) throw new Error("A film's path must lead somewhere: its points are one.");
    }
    for (const id of copies) {
      if (!shown.has(id)) throw new Error(`The scene has no object ${id} to film.`);
      let path: Mover["path"];
      if (points) {
        const curve = new THREE.CatmullRomCurve3(points, motion.closed === true, "centripetal");
        curve.arcLengthDivisions = Math.max(400, points.length * 50);
        path = { curve, turn: motion.turn === true };
      }
      asked.set(id, {
        ...asked.get(id),
        ...(motion.clip && { clip: motion.clip }),
        ...(path && { path }),
      });
    }
  }

  // Parents come before the pieces attached to them, and a still parent's pieces stay out.
  const movers: Mover[] = [];
  const visited = new Map<string, Mover | null>();
  const visit = (id: string): Mover | null => {
    const known = visited.get(id);
    if (known !== undefined) return known;
    visited.set(id, null);
    const object = shown.get(id);
    const asset = placed(id);
    const wanted = asked.get(id);
    const link = object?.attached;
    const parent = link ? visit(link.to) : null;
    if (!object || !asset || (!wanted && !parent)) return null;
    const { root, content } = asset;
    const mover: Mover = {
      id,
      label: nameOf(object.modelId),
      root,
      rest: {
        position: root.position.clone(),
        quaternion: root.quaternion.clone(),
        scale: root.scale.clone(),
      },
      ...(wanted?.path && { path: wanted.path }),
    };
    if (wanted?.clip) {
      const clips = content.animations;
      const name = wanted.clip.toLocaleLowerCase();
      const clip = clips.find((item) => item.name.toLocaleLowerCase() === name);
      if (!clip)
        throw new Error(
          `${mover.label} has no ${wanted.clip} clip${clips.length ? `; it has ${clips.map((item) => item.name).join(", ")}` : ", nor any other"}.`,
        );
      const { duration } = clip;
      const { rate, better } = clipFit({ duration, loop: clip.userData.loop === true }, film);
      if (better !== undefined)
        notes.add(
          `${mover.label}'s ${clip.name} plays at ${rate.toFixed(2)} times its speed to loop with the film. A film of ${better} seconds keeps its speed.`,
        );
      mover.clip = { name: clip.name, duration, rate, player: createClipPlayer(content), content };
    }
    if (parent && link && !mover.path) {
      const { root: on, content: parts } = placed(link.to)!;
      on.updateWorldMatrix(true, true);
      root.updateWorldMatrix(true, false);
      const spot = parts.getObjectByName(link.spot) ?? on;
      mover.seat = {
        on: spot,
        parent: on,
        offset: spot.matrixWorld.clone().invert().multiply(root.matrixWorld),
      };
    }
    movers.push(mover);
    visited.set(id, mover);
    return mover;
  };
  for (const id of shown.keys()) visit(id);

  const matrix = new THREE.Matrix4();
  const tangent = new THREE.Vector3();
  const still = new THREE.Vector3();
  /**
   * Moves the objects to a time. The last moment is where each motion ends, not where a loop restarts.
   * Before the film's start everything comes the way it goes on, for the trails it has by then.
   */
  const moveAt = (seconds: number) => {
    const at = THREE.MathUtils.clamp(seconds, 0, film.seconds);
    const early = Math.min(seconds, 0);
    for (const { root, rest, path, clip, seat } of movers) {
      if (path) {
        const part = at / film.seconds;
        path.curve.getPointAt(part, root.position);
        path.curve.getTangentAt(part, tangent);
        if (early)
          root.position.addScaledVector(tangent, (early / film.seconds) * path.curve.getLength());
        if (path.turn)
          root.quaternion.setFromRotationMatrix(
            matrix.lookAt(tangent, still, THREE.Object3D.DEFAULT_UP),
          );
      }
      if (clip) {
        const looping = clip.player.loops(clip.name);
        const ahead = early * clip.rate;
        const played = looping
          ? at * clip.rate + ahead + Math.ceil(-ahead / clip.duration) * clip.duration
          : at * clip.rate;
        const within = played % clip.duration;
        // A cycle that has just ended shows its end, so that a loop's seam is seen there too.
        const ended = within < 1e-6 && at > 0;
        clip.player.pose(clip.name, looping ? (ended ? clip.duration : within) : played);
      }
      if (seat) {
        seat.parent.updateMatrixWorld(true);
        matrix.copy(seat.on.matrixWorld).multiply(seat.offset);
        matrix.decompose(root.position, root.quaternion, root.scale);
      } else root.scale.copy(rest.scale);
    }
  };
  /** Shows the film at a time: its objects and its camera. */
  const poseAt = (seconds: number): THREE.Camera => {
    moveAt(seconds);
    return aim(filmCamera(shot, THREE.MathUtils.clamp(seconds, 0, film.seconds)));
  };

  /** What stands elsewhere at the end than at the start, and is in the picture at either. */
  const jumps = (): string[] => {
    const found: string[] = [];
    const seen = (camera: THREE.Camera) => {
      camera.updateMatrixWorld();
      const view = new THREE.Frustum().setFromProjectionMatrix(
        new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      );
      return movers.map(({ root }) => {
        root.updateMatrixWorld(true);
        return view.intersectsBox(new THREE.Box3().setFromObject(root));
      });
    };
    const parts = ({ clip }: Mover) => {
      const matrices: number[] = [];
      const inverse = clip?.content.matrixWorld.clone().invert();
      clip?.content.traverse((part) => {
        matrices.push(...matrix.multiplyMatrices(inverse!, part.matrixWorld).elements);
      });
      return matrices;
    };
    const apart = (a: number[], b: number[]) =>
      a.some((value, index) => Math.abs(value - b[index]!) > 1e-3);
    // Where each stands from the camera, so that one that moves along with it hasn't jumped.
    const stands = (camera: THREE.Camera) =>
      movers.map(({ root }) =>
        root.position.clone().applyMatrix4(camera.matrixWorldInverse).toArray(),
      );
    const first = poseAt(0);
    const start = seen(first);
    const startPlaces = stands(first);
    const startPoses = movers.map(parts);
    const last = poseAt(film.seconds);
    const end = seen(last);
    const endPlaces = stands(last);
    const [from, to] = [filmCamera(shot, 0), filmCamera(shot, film.seconds)];
    if (
      film.cameraKeys &&
      (apart(from.position, to.position) || apart(from.target, to.target) || from.fov !== to.fov)
    )
      found.push("The last camera key shows another view than the first");
    const point = new THREE.Vector3();
    movers.forEach((mover, index) => {
      if (!start[index] && !end[index]) return;
      const { label, path, clip } = mover;
      if (path) {
        const gap = path.curve.getPointAt(0, point).distanceTo(path.curve.getPointAt(1));
        const turn = path.curve.getTangentAt(0, point).angleTo(path.curve.getTangentAt(1));
        if (gap > 1e-3 && apart(startPlaces[index]!, endPlaces[index]!))
          found.push(
            `${label}'s path is open: it ends ${gap.toFixed(2)} m from its start, in the picture`,
          );
        else if (path.turn && turn > 0.01)
          found.push(`${label}'s path ends facing another way than it starts`);
      }
      if (clip && apart(startPoses[index]!, parts(mover)))
        found.push(
          clip.player.loops(clip.name)
            ? `${label}'s ${clip.name} clip ends in another pose than it starts`
            : `${label}'s ${clip.name} clip plays once and holds its last pose`,
        );
    });
    return found;
  };

  return {
    shot,
    notes,
    moveAt,
    poseAt,
    jumps,
    /** Puts every object back where the scene has it. */
    restore() {
      for (const { root, rest, clip } of movers) {
        root.position.copy(rest.position);
        root.quaternion.copy(rest.quaternion);
        root.scale.copy(rest.scale);
        clip?.player.dispose();
      }
    },
  };
}
export type Film = ReturnType<typeof createFilm>;

/**
 * The frames of a film: how many, and for a loop whose particles or effects don't join by
 * themselves how many are drawn before its start for the last ones to fade into.
 */
export function filmFrames(
  film: Pick<ShotFilm, "seconds" | "fps" | "loop">,
  format: FilmRequest["format"],
  fades: boolean,
) {
  const fps = format === "gif" ? Math.min(film.fps, gifRate) : film.fps;
  const count = Math.max(1, Math.round(film.seconds * fps));
  const lead =
    film.loop && fades && format !== "sheet"
      ? Math.min(Math.round(fadeSeconds * fps), Math.floor(count / 2))
      : 0;
  const shown = Array.from({ length: sheetFrames }, (_, index) =>
    Math.min(count - 1, Math.floor((index * count) / sheetFrames)),
  );
  return { fps, count, lead, shown };
}

/**
 * The share of pixels that differ between two pictures of one size. A colour that only moved to
 * the next pixel doesn't count: edges and shadows shimmer that much from any frame to the next.
 */
export function changedPixels(a: Uint8ClampedArray, b: Uint8ClampedArray, width: number): number {
  const height = a.length / 4 / width;
  const same = (from: Uint8ClampedArray, i: number, to: Uint8ClampedArray, j: number) =>
    Math.abs(from[i]! - to[j]!) <= seenChange &&
    Math.abs(from[i + 1]! - to[j + 1]!) <= seenChange &&
    Math.abs(from[i + 2]! - to[j + 2]!) <= seenChange;
  const near = (from: Uint8ClampedArray, to: Uint8ClampedArray, x: number, y: number) => {
    const at = (y * width + x) * 4;
    for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row += 1)
      for (let column = Math.max(0, x - 1); column <= Math.min(width - 1, x + 1); column += 1)
        if (same(from, at, to, (row * width + column) * 4)) return true;
    return false;
  };
  let changed = 0;
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      if (!same(a, at, b, at) && !(near(a, b, x, y) && near(b, a, x, y))) changed += 1;
    }
  return changed / (width * height);
}

function picture(width: number, height: number, read = false) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: read });
  if (!context) throw new Error("Could not draw the film's frames.");
  return { canvas, context };
}

/** What a film's effects need: seconds to run before it, and each frame's time as it comes. */
export interface FilmEffects {
  warm: number;
  /** `again` when a loop has just gone back to its start. */
  play(seconds: number, again: boolean): void;
}

/**
 * Takes a film's effects through its frames. They depend on all that came before, so `reach` moves
 * the objects and plays them for every frame up to the wanted one, from `ahead` frames before the
 * film; an earlier frame than the last starts them again.
 */
export function filmRun(
  film: Pick<Film, "shot" | "moveAt">,
  effects: FilmEffects | undefined,
  { fps, count, ahead }: { fps: number; count: number; ahead: number },
) {
  const loop = film.shot.film.loop === true;
  /** A frame's time in the film. Those before a loop's start are the ones at its end. */
  const timeOf = (index: number) => (loop ? ((index % count) + count) % count : index) / fps;
  let played = -Infinity;
  return {
    timeOf,
    reach(index: number) {
      if (!effects) return;
      if (index < played) played = -Infinity;
      while (played < index) {
        played = Math.max(played + 1, -ahead);
        film.moveAt(timeOf(played));
        effects.play(played / fps, loop && played % count === 0);
      }
    },
  };
}

/**
 * Draws a film frame by frame and encodes each as it comes, so a long one takes no more memory
 * than a short one. `draw` renders the scene as it is posed onto a canvas, with its particles at
 * `clock` seconds: a clock that only runs forward, and back to 0 when the film is drawn again.
 */
export async function shootFilm({
  film,
  format,
  fades,
  effects,
  draw,
  signal,
  onFrame,
}: {
  film: Film;
  format: FilmRequest["format"];
  fades: boolean;
  effects?: FilmEffects | undefined;
  draw(clock: number, onto: CanvasRenderingContext2D): Promise<void>;
  signal?: AbortSignal | undefined;
  onFrame?: ((done: number, total: number) => void) | undefined;
}): Promise<FilmResult & { file?: Blob }> {
  const { width, height, film: motion } = film.shot;
  const { fps, count, lead, shown } = filmFrames(motion, format, fades);
  // One frame more than the effects need, so that even their first tick knows how fast it moves.
  const ahead = Math.max(lead, effects ? Math.ceil(effects.warm * fps) + 1 : 0);
  const { canvas, context } = picture(width, height, format === "gif");
  const { timeOf, reach } = filmRun(film, effects, { fps, count, ahead });
  const show = async (index: number, seconds = timeOf(index)) => {
    signal?.throwIfAborted();
    reach(index);
    film.poseAt(seconds);
    await draw((index + ahead) / fps, context);
  };

  let palette: number[][] | undefined;
  if (format === "gif") {
    // One palette for the whole film, so its colours don't flicker.
    const scale = Math.min(1, 320 / width);
    const small = picture(Math.ceil(width * scale), Math.ceil(height * scale) * shown.length, true);
    const rows = small.canvas.height / shown.length;
    for (const [row, index] of shown.entries()) {
      await show(index);
      small.context.drawImage(canvas, 0, row * rows, small.canvas.width, rows);
    }
    palette = gifPalette(
      small.context.getImageData(0, 0, small.canvas.width, small.canvas.height).data,
    );
  }

  const before: ImageBitmap[] = [];
  for (let index = 0; index < lead; index += 1) {
    await show(index - lead);
    before.push(await createImageBitmap(canvas));
  }
  const read = motion.loop && picture(width, height, true).context;
  const pixels = () => {
    if (!read) return new Uint8ClampedArray();
    read.drawImage(canvas, 0, 0);
    return read.getImageData(0, 0, width, height).data;
  };
  let start: Uint8ClampedArray | undefined;
  /** How the film's end differs from its start, with the effects as they are at a frame. */
  const seamAt = async (index: number): Promise<FilmResult["seam"]> => {
    if (!start) return undefined;
    await show(index, motion.seconds);
    const changed = Number(changedPixels(pixels(), start, width).toFixed(4));
    const faded = fades && { fades };
    if (changed <= seamTolerance) return { changed, ...faded };
    const causes = film.jumps();
    if (!causes.length)
      causes.push(
        effects && !fades
          ? "The scene's effects don't run into their start"
          : "Nothing that the film moves",
      );
    return { changed, ...faded, cause: `${causes.slice(0, 3).join("; ")}.` };
  };
  if (read) {
    await show(0);
    start = pixels();
  }
  // What fades into the start is there as it is at the start; the rest has to get there by itself.
  let seam = fades ? await seamAt(0) : undefined;

  const cell = Math.min(480, width);
  const row = Math.round((cell * height) / width);
  const sheet = picture(cell * 4, row * Math.ceil(sheetFrames / 4));
  sheet.context.font = "600 15px system-ui, sans-serif";
  const note = (index: number) => {
    const at = shown.indexOf(index);
    if (at < 0) return;
    const { context: paper } = sheet;
    const [x, y] = [(at % 4) * cell, Math.floor(at / 4) * row];
    paper.drawImage(canvas, x, y, cell, row);
    const text = `${(index / fps).toFixed(2)} s`;
    paper.fillStyle = "rgba(0, 0, 0, 0.55)";
    paper.fillRect(x + 6, y + 6, paper.measureText(text).width + 12, 22);
    paper.fillStyle = "#fff";
    paper.fillText(text, x + 12, y + 22);
  };
  let done = 0;
  const frame = async (index: number) => {
    await show(index);
    const faded = index - (count - lead);
    if (faded > 0) {
      context.globalAlpha = faded / lead;
      context.drawImage(before[faded]!, 0, 0);
      context.globalAlpha = 1;
    }
    note(index);
    done += 1;
    onFrame?.(done, format === "sheet" ? new Set(shown).size : count);
    return canvas;
  };
  const size = { width, height, fps, count, draw: frame, signal };
  let file: Blob | undefined;
  try {
    if (format === "sheet") for (const index of new Set(shown)) await frame(index);
    else if (palette) file = await recordGif({ ...size, palette });
    else
      file = await recordVideo({
        width,
        height,
        fps,
        times: Array.from({ length: count }, (_, index) => index),
        draw: frame,
        bitrate: filmBitrate(width, height, fps),
        ...(signal && { signal }),
      });
    if (!fades) seam = await seamAt(count);
  } finally {
    for (const image of before) image.close();
  }
  return {
    seconds: count / fps,
    fps,
    frames: count,
    width,
    height,
    ...(seam && { seam }),
    notes: [...film.notes],
    sheet: sheet.canvas.toDataURL("image/png").split(",")[1] ?? "",
    ...(file && { file }),
  };
}

/** Enough for clean flat colours and edges, and no more than a page or a post takes: 4 Mbit/s at 720p. */
export const filmBitrate = (width: number, height: number, fps: number) =>
  Math.round(THREE.MathUtils.clamp(width * height * fps * 0.145, 1_500_000, 12_000_000));

/** A film playing in the viewport, on the timeline that a model's clips have. */
export function createFilmPreview(film: Film, publish: (timeline: ClipTimeline | null) => void) {
  const { seconds, fps, loop: loops } = film.shot.film;
  const frames = Math.max(1, Math.round(seconds * fps));
  let time = 0;
  /** How often a film that loops has run into its start since it was last taken elsewhere. */
  let pass = 0;
  let playing = true;
  let loop = loops === true;
  let speed = 1;
  let clock = 0;
  let following = true;
  const show = (aim = true) => {
    if (aim) film.poseAt(time);
    following = aim;
    publish({
      clip: film.shot.name,
      next: null,
      fade: 0,
      time,
      length: seconds,
      fps,
      keys: [],
      fadeStart: null,
      blendStart: null,
      playing,
      loop,
      speed,
      ghosts: false,
      travel: null,
    });
  };
  show();
  return {
    film,
    playing: () => playing,
    at: () => ({ time, pass }),
    /** Whether the view is the film's, and nobody has turned it since. */
    following: () => following,
    /** Shows the film where the display's frame at `now` finds it. */
    advance(now: number) {
      if (!playing) return;
      time += (clock ? Math.min((now - clock) / 1000, 0.1) : 0) * speed;
      clock = now;
      if (time >= seconds) {
        if (loop) {
          time %= seconds;
          if (loops) pass += 1;
        } else {
          time = seconds;
          playing = false;
        }
      }
      show();
    },
    /** Holds the film where it is and leaves the camera to whoever took it. */
    pause() {
      playing = false;
      show(false);
    },
    change({ time: at, step, playing: play, loop: again, speed: rate }: ClipChange) {
      if (again !== undefined) loop = again;
      if (rate !== undefined) speed = rate;
      if (at !== undefined || step !== undefined) pass = 0;
      if (at !== undefined) time = THREE.MathUtils.clamp(at, 0, seconds);
      if (step !== undefined) {
        playing = false;
        const next = Math.round(time * fps) + step;
        time = (loop ? (next + frames) % frames : THREE.MathUtils.clamp(next, 0, frames)) / fps;
      }
      if (play !== undefined) {
        if (play && time >= seconds) time = pass = 0;
        playing = play;
        clock = 0;
      }
      show();
    },
    show,
  };
}
export type FilmPreview = ReturnType<typeof createFilmPreview>;

/**
 * Plays a scene's effects along with a film in the viewport, tick by tick as in the finished one.
 * Call what it returns for each frame that is drawn. Going back runs them again from before the
 * film's start.
 */
export function previewEffects(
  { film, at }: Pick<FilmPreview, "film" | "at">,
  effects: FilmEffects,
): () => void {
  const own = filmFrames(film.shot.film, "webm", false);
  const fps = 60;
  const count = (own.count * fps) / own.fps;
  const { reach } = filmRun(film, effects, {
    fps,
    count,
    ahead: Math.ceil(effects.warm * fps) + 1,
  });
  let shown = -1;
  return () => {
    const { time, pass } = at();
    const index = pass * count + Math.min(Math.floor(time * fps + 1e-6), count);
    if (index === shown) return;
    shown = index;
    reach(index);
    film.moveAt(time);
  };
}
