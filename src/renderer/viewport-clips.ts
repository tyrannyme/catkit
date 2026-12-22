import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { HUMANOID_BONES } from "../shared/humanoid.ts";
import type { ClipPlayback } from "../shared/playground-agent.ts";

/** A clip that moves no part further than this, in metres and degrees, plays nothing. */
const STILL = { move: 0.001, turn: 0.5 };

export interface ViewportClip {
  name: string;
  seconds: number;
  loop: boolean;
  /** Root motion: how far the clip carries the Root bone from its first frame to its last, in metres. */
  rootTravel?: number;
}

/**
 * The bone that carries root motion: the standard humanoid's Root, at the top of its
 * skeleton. Clips that move it travel; poses are compared relative to it. A rig that
 * merely names its top bone Root, as imported ones do, has none: its loops must end
 * where they start.
 */
export function rootBone(root: THREE.Object3D): THREE.Bone | undefined {
  let found: THREE.Bone | undefined;
  root.traverse((object) => {
    if (
      found ||
      !(object instanceof THREE.Bone) ||
      object.name !== "Root" ||
      object.parent instanceof THREE.Bone ||
      !object.children.some((child) => child.name === "Hips")
    )
      return;
    const names = new Set<string>();
    object.traverse((bone) => {
      if (bone instanceof THREE.Bone) names.add(bone.name);
    });
    if (Object.keys(HUMANOID_BONES).every((name) => names.has(name))) found = object;
  });
  return found;
}

/** How far a clip's track moves the Root bone from its first key to its last, in its parent's space. */
function clipRootTravel(clip: THREE.AnimationClip, bone: THREE.Bone | undefined): number {
  const track = bone && clip.tracks.find((item) => item.name === `${bone.name}.position`);
  if (!track || track.values.length < 6) return 0;
  const { values } = track;
  const last = values.length - 3;
  return Math.hypot(
    values[last]! - values[0]!,
    values[last + 1]! - values[1]!,
    values[last + 2]! - values[2]!,
  );
}

/** The model's clips. CatKit records looping in the glTF animation's extras. */
export function viewportClips(root: THREE.Object3D): ViewportClip[] {
  const bone = rootBone(root);
  return root.animations.map((clip) => {
    const travel = clipRootTravel(clip, bone);
    return {
      name: clip.name,
      seconds: clip.duration,
      loop: clip.userData.loop === true,
      ...(travel > 0.001 ? { rootTravel: travel } : {}),
    };
  });
}

/** A clip takes an expression this far, as a weight from 0 to 1, or it shows nothing. */
const STILL_EXPRESSION = 0.01;

const morphMeshes = (root: THREE.Object3D) => {
  const meshes: Array<
    THREE.Mesh & { morphTargetDictionary: Record<string, number>; morphTargetInfluences: number[] }
  > = [];
  root.traverse((object) => {
    if (
      object instanceof THREE.Mesh &&
      object.morphTargetDictionary &&
      object.morphTargetInfluences?.length
    )
      meshes.push(object as (typeof meshes)[number]);
  });
  return meshes;
};

/** The names of the model's expressions, its morph targets, across its meshes. */
export function viewportExpressions(root: THREE.Object3D): string[] {
  return [
    ...new Set(morphMeshes(root).flatMap((mesh) => Object.keys(mesh.morphTargetDictionary))),
  ].sort();
}

/** Poses one expression on every mesh that has it. Clips replace these while they play. */
export function setExpression(root: THREE.Object3D, name: string, weight: number): void {
  for (const mesh of morphMeshes(root)) {
    const index = mesh.morphTargetDictionary[name];
    if (index !== undefined) mesh.morphTargetInfluences[index] = weight;
  }
}

export function clearExpressions(root: THREE.Object3D): void {
  for (const mesh of morphMeshes(root)) mesh.morphTargetInfluences.fill(0);
}

/** The highest weight any expression has now. */
const expressionPeak = (root: THREE.Object3D) =>
  Math.max(0, ...morphMeshes(root).flatMap((mesh) => mesh.morphTargetInfluences));

const round = (value: number, places = 4) => Number(value.toFixed(places)) || 0;

/** Speeds the timeline offers, as fractions of real time. */
export const CLIP_SPEEDS = [0.1, 0.25, 0.5, 1, 2] as const;
/** Crossfade lengths the blend preview offers, in seconds. */
export const BLEND_FADES = [0.1, 0.2, 0.3, 0.4, 0.5] as const;

/** A change the user makes on the timeline; the viewport applies the given fields in order. */
export interface ClipChange {
  clip?: string | null;
  next?: string | null;
  fade?: number;
  /** Where the crossfade starts in the first clip; null starts it at the clip's end. */
  blendStart?: number | null;
  loop?: boolean;
  speed?: number;
  ghosts?: boolean;
  time?: number;
  step?: number;
  playing?: boolean;
}

/** What the timeline shows: a clip, or a clip crossfading into a second one. */
export interface ClipTimeline {
  /** The clip that plays first; null at rest. */
  clip: string | null;
  /** The clip it crossfades into, if any. */
  next: string | null;
  /** The crossfade's length, in seconds. */
  fade: number;
  /** Where the timeline is, in seconds. */
  time: number;
  length: number;
  fps: number;
  /** Times on the timeline where the clips have keys. */
  keys: number[];
  /** When the crossfade starts on the timeline; it ends `fade` later. */
  fadeStart: number | null;
  /** Where the user started the crossfade in the first clip; null starts it at the clip's end. */
  blendStart: number | null;
  playing: boolean;
  loop: boolean;
  speed: number;
  /** Faded poses shown before and after the current frame. */
  ghosts: boolean;
  /** How far the Root bone has travelled from rest, in metres, for a model that has one. */
  travel: number | null;
}

/** Frame rates a clip's keys are checked against, slowest first. */
const FRAME_RATES = [24, 25, 30, 48, 50, 60, 120];

const keyed = new WeakMap<THREE.AnimationClip, { fps: number; keys: number[] }>();
/** The clip's distinct key times, and the slowest common frame rate they all land on. */
function clipKeys(clip: THREE.AnimationClip) {
  let found = keyed.get(clip);
  if (!found) {
    const times = new Set<number>();
    for (const track of clip.tracks) for (const time of track.times) times.add(round(time, 4));
    const keys = [...times].sort((a, b) => a - b);
    const fps =
      FRAME_RATES.find((rate) =>
        keys.every((time) => Math.abs(time * rate - Math.round(time * rate)) < 0.01),
      ) ?? 30;
    found = { fps, keys };
    keyed.set(clip, found);
  }
  return found;
}

/** The frame rate the clip was keyed at. */
export const clipFrameRate = (clip: THREE.AnimationClip) => clipKeys(clip).fps;

/** Whether an object belongs to a ghost copy of the model rather than the model. */
export function isGhost(object: THREE.Object3D): boolean {
  for (let item: THREE.Object3D | null = object; item; item = item.parent)
    if (item.userData.ghost) return true;
  return false;
}

/** Ghosts sit this many frames apart, three on each side of the current frame. */
const GHOST_FRAMES = [-6, -4, -2, 2, 4, 6];

/**
 * Plays a model's clips on a timeline that can be scrubbed, stepped, slowed and
 * looped, and previews one clip crossfading into another, as a game blends run into
 * jump. The timeline's time is the only state: every frame poses the model at it
 * from scratch, so scrubbing, stepping and playback always agree. Looping clips
 * repeat; the others play once and hold their last pose. Stopping returns every
 * part to rest.
 */
export function createClipPlayer(root: THREE.Object3D) {
  const mixer = new THREE.AnimationMixer(root);
  const travelling = rootBone(root);
  const restRoot = travelling?.getWorldPosition(new THREE.Vector3());
  let first: THREE.AnimationClip | null = null;
  let second: THREE.AnimationClip | null = null;
  let fade = 0.2;
  let blendStart: number | null = null;
  let time = 0;
  let playing = false;
  let loop = false;
  let speed = 1;
  let repetitions = Infinity;
  let cycles = 0;
  let ghosts: Array<{ root: THREE.Object3D; mixer: THREE.AnimationMixer; frames: number }> = [];
  const ghostMaterials: THREE.Material[] = [];

  const find = (name: string) => {
    const clip = root.animations.find((item) => item.name === name);
    if (!clip) throw new Error(`The model has no ${name} clip.`);
    return clip;
  };
  /** By default the crossfade starts so that the first clip has just finished when it ends. */
  const fadeStart = () =>
    first && second ? (blendStart ?? Math.max(first.duration - fade, 0)) : null;
  /** A blend lasts until the second clip ends and the fade is complete, whichever is later. */
  const length = () => {
    const start = fadeStart();
    if (!first) return 0;
    return second && start !== null ? start + Math.max(second.duration, fade) : first.duration;
  };
  const fps = () => (first ? clipFrameRate(first) : 30);

  /** Poses a mixer's root at a time on the timeline. */
  const poseAt = (target: THREE.AnimationMixer, at: number) => {
    target.stopAllAction();
    if (!first) return;
    const action = target.clipAction(first);
    // Before a crossfade a looping clip keeps cycling, so its end blends into its start.
    action.setLoop(
      second && first.userData.loop === true ? THREE.LoopRepeat : THREE.LoopOnce,
      Infinity,
    );
    action.clampWhenFinished = true;
    action.play();
    const start = fadeStart();
    if (!second || start === null || at <= start) {
      target.setTime(Math.min(at, first.duration));
      return;
    }
    target.setTime(start);
    const into = target.clipAction(second);
    into.setLoop(THREE.LoopOnce, 1);
    into.clampWhenFinished = true;
    into.play();
    action.crossFadeTo(into, fade, false);
    target.update(Math.min(at, length()) - start);
  };
  const show = () => {
    poseAt(mixer, time);
    const frame = 1 / fps();
    for (const ghost of ghosts) {
      ghost.root.visible = false;
      if (!first) continue;
      let at = time + ghost.frames * frame;
      if (loop) at = ((at % length()) + length()) % length();
      ghost.root.visible = at >= 0 && at <= length();
      if (ghost.root.visible) poseAt(ghost.mixer, at);
    }
  };
  const select = (name: string | null) => {
    first = name ? find(name) : null;
    second = null;
    blendStart = null;
    loop = first?.userData.loop === true;
    time = 0;
    cycles = 0;
  };
  const clearGhosts = () => {
    for (const ghost of ghosts) {
      ghost.mixer.stopAllAction();
      ghost.mixer.uncacheRoot(ghost.root);
      ghost.root.removeFromParent();
    }
    ghosts = [];
    for (const material of ghostMaterials.splice(0)) material.dispose();
  };
  /**
   * Six translucent copies of the model share its geometry and skeleton layout; each
   * has its own bones, so it can hold another pose.
   */
  const addGhosts = () => {
    const parent = root.parent;
    if (!parent) return;
    const hidden = new THREE.MeshBasicMaterial({ visible: false });
    ghostMaterials.push(hidden);
    for (const frames of GHOST_FRAMES) {
      // Neutral silhouettes that read on light and dark grounds: past frames a lighter
      // grey, future ones darker, nearer frames stronger. Pushed back in depth, a ghost
      // hides where it overlaps the model itself.
      const base = {
        color: frames < 0 ? 0x5b6066 : 0x0c0d0f,
        transparent: true,
        opacity: 0.36 - (Math.abs(frames) / 2) * 0.08,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: 4,
        polygonOffsetUnits: 4,
      };
      const made = new Map<THREE.Material, THREE.Material>();
      // Hidden parts stay hidden, and cutouts such as hair cards keep their alpha mask.
      const ghostly = (source: THREE.Material) => {
        if (!source.visible || source.opacity === 0) return hidden;
        let material = made.get(source);
        if (!material) {
          const { map, alphaMap } = source as THREE.MeshStandardMaterial;
          material =
            source.alphaTest > 0
              ? new THREE.MeshBasicMaterial({
                  ...base,
                  map,
                  alphaMap,
                  alphaTest: source.alphaTest,
                  side: source.side,
                })
              : new THREE.MeshBasicMaterial({ ...base, side: source.side });
          made.set(source, material);
          ghostMaterials.push(material);
        }
        return material;
      };
      const copy = cloneSkinned(root);
      const overlays: THREE.Object3D[] = [];
      copy.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        // The wireframe overlay is not part of the model.
        if (object.name === "Model wireframe") return void overlays.push(object);
        object.material = Array.isArray(object.material)
          ? object.material.map(ghostly)
          : ghostly(object.material);
        object.castShadow = false;
        object.receiveShadow = false;
      });
      for (const overlay of overlays) overlay.removeFromParent();
      copy.userData.ghost = true;
      parent.add(copy);
      ghosts.push({ root: copy, mixer: new THREE.AnimationMixer(copy), frames });
    }
  };

  return {
    /** Looping clips repeat `repetitions` times, forever by default. */
    play(name: string | null, times = Infinity): void {
      select(name);
      repetitions = times;
      playing = !!first;
      show();
    },
    /** Advances the timeline by real seconds, at its speed; false once it has stopped. */
    update(seconds: number): boolean {
      if (!playing || !first) return false;
      time += seconds * speed;
      const end = length();
      while (time >= end && loop && cycles + 1 < repetitions && end > 0) {
        time -= end;
        cycles += 1;
      }
      if (time >= end) {
        time = end;
        playing = false;
      }
      show();
      return playing;
    },
    /** Shows the clip's pose at a time, without playing it. */
    pose(name: string, at: number): void {
      select(name);
      playing = false;
      time = Math.min(at, length());
      show();
    },
    /** Whether the clip is made to repeat. */
    loops: (name: string): boolean => find(name).userData.loop === true,
    /** Moves to a time on the timeline, playing or not. */
    seek(at: number): void {
      time = THREE.MathUtils.clamp(at, 0, length());
      cycles = 0;
      show();
    },
    /** Pauses and moves whole frames; a looping timeline wraps around. */
    step(frames: number): void {
      if (!first) return;
      playing = false;
      const rate = fps();
      const last = Math.round(length() * rate);
      if (last === 0) return;
      let frame = Math.round(time * rate) + frames;
      if (loop) frame = ((frame % last) + last) % last;
      time = THREE.MathUtils.clamp(frame, 0, last) / rate;
      show();
    },
    /** Plays or pauses. Playing from the end of a timeline that doesn't loop starts over. */
    setPlaying(next: boolean): void {
      if (!first) return;
      if (next && time >= length()) time = 0;
      playing = next;
      cycles = 0;
      repetitions = Infinity;
    },
    setSpeed(next: number): void {
      speed = next;
    },
    setLoop(next: boolean): void {
      loop = next;
      repetitions = Infinity;
      show();
    },
    /** Crossfades the clip into another after it plays through, or stops blending with null. */
    blend(name: string | null, seconds = fade): void {
      if (!first) return;
      const into = name ? find(name) : null;
      second = into === first ? null : into;
      if (!second) blendStart = null;
      fade = seconds;
      time = Math.min(time, length());
      show();
    },
    /** Starts the crossfade at a time in the first clip, or at its end with null. */
    setBlendStart(at: number | null): void {
      // Without a blend there's no start to keep; a reload must not carry one to the next target.
      if (!first || !second) return;
      blendStart = at === null ? null : THREE.MathUtils.clamp(at, 0, first.duration);
      time = Math.min(time, length());
      show();
    },
    setGhosts(on: boolean): void {
      clearGhosts();
      if (on) addGhosts();
      show();
    },
    timeline(): ClipTimeline {
      const start = fadeStart();
      // The first clip's keys count until its fade ends.
      const keys = first
        ? clipKeys(first).keys.filter((key) => start === null || key <= start + fade + 1e-4)
        : [];
      if (second && start !== null)
        for (const key of clipKeys(second).keys) keys.push(round(start + key, 4));
      return {
        clip: first?.name ?? null,
        next: second?.name ?? null,
        fade,
        time,
        length: length(),
        fps: fps(),
        keys: [...new Set(keys)].filter((key) => key <= length() + 1e-4),
        fadeStart: start,
        blendStart,
        playing,
        loop,
        speed,
        ghosts: ghosts.length > 0,
        travel:
          travelling && restRoot
            ? travelling.getWorldPosition(new THREE.Vector3()).distanceTo(restRoot)
            : null,
      };
    },
    dispose(): void {
      clearGhosts();
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
      first = second = null;
      playing = false;
    },
  };
}

type Player = ReturnType<typeof createClipPlayer>;

/** Track targets that name no node in the model, which three.js would silently skip. */
function unboundTracks(root: THREE.Object3D, clip: THREE.AnimationClip): string[] {
  return clip.tracks
    .map((track) => track.name)
    .filter((name) => {
      const { nodeName } = THREE.PropertyBinding.parseTrackName(name);
      return !THREE.PropertyBinding.findNode(root, nodeName);
    });
}

// Turning under a non-uniform scale shears the world matrix. Decomposing it can
// give a non-unit quaternion that reports an angle even against itself.
function worldRotation(object: THREE.Object3D) {
  const rotation = object.quaternion.clone();
  for (let parent = object.parent; parent; parent = parent.parent)
    rotation.premultiply(parent.quaternion);
  return rotation.normalize();
}

/**
 * Where each rigid part and each bone of a skinned mesh is: in the world, or relative to
 * `frame`, such as the Root bone a root-motion clip carries along. A skinned mesh's own
 * node stays put while its bones move it, so relative to a frame only its bones count.
 */
function partPoses(root: THREE.Object3D, frame?: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const into = frame ? frame.matrixWorld.clone().invert() : new THREE.Matrix4();
  const poses = new Map<THREE.Object3D, { position: THREE.Vector3; rotation: THREE.Quaternion }>();
  const inverse = frame && worldRotation(frame).invert();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Bone)) return;
    if (frame && object instanceof THREE.SkinnedMesh) return;
    const position = new THREE.Vector3()
      .setFromMatrixPosition(object.matrixWorld)
      .applyMatrix4(into);
    const rotation = worldRotation(object);
    if (inverse) rotation.premultiply(inverse);
    poses.set(object, { position, rotation });
  });
  return poses;
}

function difference(a: ReturnType<typeof partPoses>, b: ReturnType<typeof partPoses>) {
  let move = 0;
  let turn = 0;
  for (const [part, pose] of a) {
    const other = b.get(part);
    if (!other) continue;
    move = Math.max(move, pose.position.distanceTo(other.position));
    turn = Math.max(turn, THREE.MathUtils.radToDeg(pose.rotation.angleTo(other.rotation)));
  }
  return { move, turn };
}

/**
 * Follows each part's turn from rest, in degrees up to 360. Between two poses alone a turn
 * reads as 180 at most, its shorter way round, so a whole one would show as none.
 */
function followTurns(rest: ReturnType<typeof partPoses>) {
  const last = new Map([...rest].map(([part, { rotation }]) => [part, rotation]));
  return (posed: ReturnType<typeof partPoses>) => {
    let most = 0;
    for (const [part, { rotation }] of posed) {
      const before = last.get(part);
      if (!before) continue;
      // Of the two quaternions for one rotation, the one that goes on from the last pose's.
      const here = rotation.clone();
      if (here.dot(before) < 0) here.set(-here.x, -here.y, -here.z, -here.w);
      last.set(part, here);
      const along = THREE.MathUtils.clamp(here.dot(rest.get(part)!.rotation), -1, 1);
      most = Math.max(most, THREE.MathUtils.radToDeg(2 * Math.acos(along)));
    }
    return most;
  };
}

/**
 * Plays every clip through on the model and measures it: how far parts move and
 * turn from rest, how low they reach, how far the Root bone travels, and for looping
 * clips how far the last pose is from the first, relative to Root so root motion
 * doesn't count as a jump. `frame` is called at evenly spaced times to render.
 * The model is back at rest afterwards.
 */
export function playClipsThrough(
  root: THREE.Object3D,
  player: Player,
  frames: number,
  frame: (clip: number, index: number, time: number) => void,
): ClipPlayback[] {
  player.play(null);
  clearExpressions(root);
  const rest = partPoses(root);
  const ground = new THREE.Box3().setFromObject(root, true).min.y;
  const travelling = rootBone(root);
  const rootAt = () => travelling!.getWorldPosition(new THREE.Vector3());
  const rootTurned = () => worldRotation(travelling!);
  try {
    return root.animations.map((clip, clipIndex) => {
      const loop = clip.userData.loop === true;
      const result: ClipPlayback = {
        name: clip.name,
        seconds: round(clip.duration, 3),
        loop,
        tracks: clip.tracks.length,
        unboundTracks: unboundTracks(root, clip).slice(0, 8),
        move: 0,
        turn: 0,
        lowest: 0,
        defects: [],
      };
      let lowest = Infinity;
      const samples = 24;
      const turned = followTurns(rest);
      for (let index = 0; index <= samples; index += 1) {
        player.pose(clip.name, (clip.duration * index) / samples);
        const posed = partPoses(root);
        result.move = Math.max(result.move, difference(posed, rest).move);
        result.turn = Math.max(result.turn, turned(posed));
        result.expression = Math.max(result.expression ?? 0, expressionPeak(root));
        lowest = Math.min(lowest, new THREE.Box3().setFromObject(root, true).min.y - ground);
        if (index === 0 && (loop || travelling)) {
          const start = travelling ? partPoses(root, travelling) : posed;
          const from = travelling && rootAt();
          const facing = travelling && rootTurned();
          player.pose(clip.name, clip.duration);
          if (loop) {
            // Root may carry the body on, but a loop that leaves it turned jumps each time.
            const gap = difference(partPoses(root, travelling), start);
            const turned = facing ? THREE.MathUtils.radToDeg(rootTurned().angleTo(facing)) : 0;
            result.loopGap = roundGap({ move: gap.move, turn: Math.max(gap.turn, turned) });
          }
          const travel = from ? rootAt().distanceTo(from) : 0;
          if (travel > 0.001) result.rootTravel = round(travel, 3);
        }
      }
      result.lowest = round(lowest);
      result.move = round(result.move);
      result.turn = round(result.turn, 1);
      result.expression = round(result.expression ?? 0, 3);
      // A looping clip's last frame repeats its first, so it is not shown twice.
      for (let index = 0; index < frames; index += 1) {
        const time = (clip.duration * index) / (loop ? frames : frames - 1);
        player.pose(clip.name, time);
        root.updateMatrixWorld(true);
        frame(clipIndex, index, time);
      }
      result.defects = clipDefects(result);
      return result;
    });
  } finally {
    player.play(null);
    root.updateMatrixWorld(true);
  }
}

function roundGap(gap: { move: number; turn: number }) {
  return { move: round(gap.move), turn: round(gap.turn, 1) };
}

/** Problems a person would see in the viewport, independent of art direction. */
export function clipDefects(clip: ClipPlayback): string[] {
  const defects: string[] = [];
  const cm = (metres: number) => `${(metres * 100).toFixed(1)} cm`;
  if (clip.unboundTracks.length)
    defects.push(
      `${clip.name} animates parts the model does not have: ${clip.unboundTracks.join(", ")}.`,
    );
  if (clip.move < STILL.move && clip.turn < STILL.turn && (clip.expression ?? 0) < STILL_EXPRESSION)
    defects.push(`${clip.name} does not move any part.`);
  if (clip.loopGap && (clip.loopGap.move > 0.005 || clip.loopGap.turn > 2))
    defects.push(
      `${clip.name} loops but ends ${cm(clip.loopGap.move)} and ${clip.loopGap.turn}° away from where it starts, so it jumps each loop.`,
    );
  if (clip.lowest < -0.02)
    defects.push(`${clip.name} takes a part ${cm(-clip.lowest)} below the ground.`);
  return defects;
}
