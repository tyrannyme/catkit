import { parseGlb } from "./glb.ts";
import type { GlbDocument } from "./glb-complexity.ts";
import { rootTravel } from "./humanoid.ts";

/** An animation clip in a GLB. glTF has no loop flag; CatKit writes it as `extras.loop`. */
export interface GlbClip {
  name: string;
  seconds: number;
  loop: boolean;
  /**
   * Root motion: how far the clip carries the standard humanoid's Root bone from its first
   * frame to its last, in metres, and that travel in the file's Y-up axes (+Z is forward).
   */
  rootMotion?: { distance: number; travel: [number, number, number] };
}

interface Document {
  animations?: Array<{
    name?: string;
    extras?: { loop?: unknown };
    samplers?: Array<{ input?: number }>;
  }>;
  accessors?: Array<{ max?: number[] }>;
  meshes?: Array<{
    extras?: { targetNames?: unknown };
    primitives?: Array<{ targets?: unknown[] }>;
  }>;
}

/** The GLB's clips in file order, reading only the Root bone's keyframes. */
export function glbClips(bytes: Uint8Array): GlbClip[] {
  const { document: parsed, binary } = parseGlb(bytes);
  const document = parsed as Document;
  return (document.animations ?? []).map((animation, index) => ({
    name: animation.name || `Animation ${index + 1}`,
    seconds:
      Math.round(
        Math.max(
          0,
          ...(animation.samplers ?? []).map(
            (sampler) => document.accessors?.[sampler.input ?? -1]?.max?.[0] ?? 0,
          ),
        ) * 1000,
      ) / 1000,
    loop: animation.extras?.loop === true,
    ...rootMotion(parsed as GlbDocument, binary, index),
  }));
}

function rootMotion(
  document: GlbDocument,
  binary: Uint8Array | undefined,
  animation: number,
): Pick<GlbClip, "rootMotion"> {
  const travel = rootTravel(document, binary, animation);
  if (!travel) return {};
  const round = (value: number) => Math.round(value * 1000) / 1000 || 0;
  return {
    rootMotion: {
      distance: round(Math.hypot(...travel)),
      travel: travel.map(round) as [number, number, number],
    },
  };
}

/** "1.20 m forward": a root-motion clip's travel in words, from its Y-up travel. */
export function describeTravel(motion: NonNullable<GlbClip["rootMotion"]>): string {
  const [x, , z] = motion.travel;
  const way =
    Math.abs(z) >= Math.abs(x)
      ? z >= 0
        ? "forward"
        : "backward"
      : x >= 0
        ? "to its left"
        : "to its right";
  return `${motion.distance.toFixed(2)} m ${Math.hypot(x, z) < motion.distance / 2 ? (motion.travel[1] >= 0 ? "up" : "down") : way}`;
}

/** The names of the GLB's morph targets, such as blink and smile, across its meshes. */
export function glbExpressions(bytes: Uint8Array): string[] {
  const document = parseGlb(bytes).document as Document;
  const names = new Set<string>();
  for (const mesh of document.meshes ?? []) {
    const targets = mesh.primitives?.[0]?.targets?.length ?? 0;
    const named = Array.isArray(mesh.extras?.targetNames) ? mesh.extras.targetNames : [];
    for (let index = 0; index < targets; index += 1)
      names.add(typeof named[index] === "string" ? named[index] : `Expression ${index + 1}`);
  }
  return [...names].sort();
}

/** "walk (loops, 1.0 s, root motion 0.76 m forward)" */
export function describeClip(clip: GlbClip): string {
  return `${clip.name} (${clip.loop ? "loops" : "plays once"}, ${clip.seconds.toFixed(2)} s${clip.rootMotion ? `, root motion ${describeTravel(clip.rootMotion)}` : ""})`;
}
