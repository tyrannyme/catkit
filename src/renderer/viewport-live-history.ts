/**
 * The numbers and rules the live trace's temporal pass, filter and resolve share, kept free
 * of three and WebGPU so tests can check them. The WGSL in viewport-live-temporal.ts,
 * viewport-live-filter.ts and viewport-live-composite.ts does the same arithmetic per pixel;
 * the functions here are its reference, and the constants are interpolated into it.
 */

/** Frames of history a pixel keeps while the view moves: diffuse, and specular by roughness. */
export const MOVING_HISTORY = 32;
export const MOVING_HISTORY_SPECULAR_MIN = 4;
/** Roughness at which specular keeps as much history as diffuse. */
export const SPECULAR_HISTORY_ROUGHNESS = 0.4;
/** Below this roughness the specular history is clamped to the current frame's neighbourhood. */
export const SPECULAR_CLAMP_ROUGHNESS = 0.1;
/**
 * Frames of the moving history a still view starts from. The moving frames trace fewer
 * bounces than the still ones, so few: they keep the image from going back to one sample
 * when the camera stops, and weigh 4 / 260 of the mean at 256 still frames.
 */
export const STILL_PREFIX = 4;
/** A history pixel is the same surface when its face normal is this close… */
export const NORMAL_COS_MIN = 0.9;
/** …and it lies this close to the current surface's plane: a share of the view depth plus kernel pixels. */
export const PLANE_DEPTH_SHARE = 0.01;
export const PLANE_FOOTPRINTS = 2;
/**
 * Kernel pixels allowed at scale 1; above it the kernel traces one pixel in four. A moving
 * frame's kernel costs about 22 ms per million pixels on the workshop interior (a fast
 * desktop GPU, 11.2 ms for 518K pixels), so this keeps it near 8 ms.
 */
export const KERNEL_PIXEL_BUDGET = 360_000;

/**
 * The brightest light any stage of the live trace stores, demodulated: under half float's
 * 65504, so every texture can hold it, and its square (for the moments) fits a float.
 */
export const LIGHT_MAX = 60_000;

/** `liveFiniteLight` in viewport-live-kernel.ts: NaN to 0, brighter than `LIGHT_MAX` (Inf too) to it. */
export function finiteLight(value: number): number {
  if (value >= 0 && value <= LIGHT_MAX) return value;
  return value > LIGHT_MAX ? LIGHT_MAX : 0;
}

/**
 * The display's blend of the filtered image and the plain mean, as the composite draws
 * it: at the ends it takes one image alone, so a non-finite value in the other (which
 * `mix` would multiply by 0, giving NaN) never shows.
 */
export function displayBlend(filtered: number, raw: number, rawShare: number): number {
  if (rawShare >= 1) return raw;
  if (rawShare <= 0) return filtered;
  return filtered + (raw - filtered) * rawShare;
}

/** The kernel's resolution as a share of a frame's, by its pixel count. */
export function chooseKernelScale(width: number, height: number): 1 | 0.5 {
  return width * height <= KERNEL_PIXEL_BUDGET ? 1 : 0.5;
}

/** Specular history while moving: short on mirrors, whose reflections don't move with the surface. */
export function specularHistory(roughness: number): number {
  const share = Math.min(Math.max(roughness / SPECULAR_HISTORY_ROUGHNESS, 0), 1);
  return MOVING_HISTORY_SPECULAR_MIN + (MOVING_HISTORY - MOVING_HISTORY_SPECULAR_MIN) * share;
}

/**
 * Where a world point fell in the previous frame's history, in history texels (texel i's
 * centre at i): the point through the previous projection × view (column-major, as three
 * stores it), to full-resolution pixels, then to the kernel's blocks of `stride` pixels.
 * Null behind the previous camera.
 */
export function historyCoordinate(
  point: readonly [number, number, number],
  previousViewProjection: ArrayLike<number>,
  fullSize: readonly [number, number],
  stride: number,
): [number, number] | null {
  const m = previousViewProjection;
  const [x, y, z] = point;
  const clipX = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
  const clipY = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
  const clipW = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  if (clipW <= 0) return null;
  const fullX = (clipX / clipW / 2 + 0.5) * fullSize[0];
  const fullY = (0.5 - clipY / clipW / 2) * fullSize[1];
  return [fullX / stride - 0.5, fullY / stride - 0.5];
}

/** Whether a history pixel saw the same surface as the current one: same facing, same plane. */
export function sameSurface(
  current: { position: readonly number[]; normal: readonly number[]; viewDepth: number },
  history: { position: readonly number[]; normal: readonly number[] },
  footprint: number,
): boolean {
  const dot = (a: readonly number[], b: readonly number[]) =>
    a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  if (dot(current.normal, history.normal) < NORMAL_COS_MIN) return false;
  const offset = history.position.map((value, index) => value - current.position[index]!);
  const plane = Math.abs(dot(current.normal, offset));
  return plane <= PLANE_DEPTH_SHARE * Math.abs(current.viewDepth) + PLANE_FOOTPRINTS * footprint;
}

/** The weight of this frame in a pixel's history, and the history length after it. */
export function accumulate(
  previous: number,
  { still, carry, cap }: { still: boolean; carry: number; cap: number },
): { count: number; alpha: number } {
  const kept = Math.min(previous, carry);
  const count = still ? kept + 1 : Math.min(kept + 1, cap);
  return { count, alpha: 1 / count };
}

/**
 * How much of a still view's display is the plain mean of its frames rather than the
 * filtered one: none while moving, all of it by `frames` (the still view's length), so a
 * finished still view is exactly that mean.
 */
export function stillMeanShare(stillFrames: number, frames: number): number {
  if (stillFrames <= 0) return 0;
  const share = Math.min(stillFrames / frames, 1);
  return share * share;
}
