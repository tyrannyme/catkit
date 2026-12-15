import { Vector2 } from "three";

type SizedRenderer = {
  getSize(target: Vector2): Vector2;
  getPixelRatio(): number;
  setSize(width: number, height: number, updateStyle?: boolean): unknown;
  setPixelRatio(value: number): unknown;
};
type Navigation = { resize(width: number, height: number): void };

export function checkSize(width: number | undefined, height: number | undefined) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width! < 1 ||
    height! < 1 ||
    width! > 4096 ||
    height! > 4096
  )
    throw new Error("Capture dimensions must be integers between 1 and 4096 pixels.");
}

function resizeFor(renderer: SizedRenderer, navigation: Navigation, width: number, height: number) {
  const previousSize = renderer.getSize(new Vector2());
  const previousRatio = renderer.getPixelRatio();
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  navigation.resize(width, height);
  return () => {
    renderer.setPixelRatio(previousRatio);
    renderer.setSize(previousSize.x, previousSize.y, false);
    navigation.resize(previousSize.x, previousSize.y);
  };
}

/** Temporarily resize both the render surface and camera, including failed captures. */
export function withViewportSize<T>(
  renderer: SizedRenderer,
  navigation: Navigation,
  width: number | undefined,
  height: number | undefined,
  capture: () => T,
): T {
  if (width === undefined && height === undefined) return capture();
  checkSize(width, height);
  const restore = resizeFor(renderer, navigation, width!, height!);
  try {
    return capture();
  } finally {
    restore();
  }
}

/** As `withViewportSize`, for captures that wait for the GPU. */
export async function withViewportSizeAsync<T>(
  renderer: SizedRenderer,
  navigation: Navigation,
  width: number | undefined,
  height: number | undefined,
  capture: () => Promise<T>,
): Promise<T> {
  if (width === undefined && height === undefined) return capture();
  checkSize(width, height);
  const restore = resizeFor(renderer, navigation, width!, height!);
  try {
    return await capture();
  } finally {
    restore();
  }
}

/**
 * Captures run one at a time. While one runs, the viewport's own frames wait, and a
 * real resize of the canvas is held, then applied once the capture has put the
 * canvas back; otherwise the capture's restore would undo it.
 */
export function createCaptureGate(hooks: { pause(): void; resume(): void }) {
  let queue: Promise<unknown> = Promise.resolve();
  let active = false;
  let held: (() => void) | null = null;
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const run = queue.then(async () => {
        active = true;
        hooks.pause();
        try {
          return await task();
        } finally {
          active = false;
          hooks.resume();
          const resize = held;
          held = null;
          resize?.();
        }
      });
      queue = run.catch(() => {});
      return run;
    },
    /** Run `apply` now, or once the capture in progress is done. The latest one wins. */
    whenIdle(apply: () => void) {
      if (active) held = apply;
      else apply();
    },
    active: () => active,
  };
}
