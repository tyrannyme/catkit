import type * as THREE from "three/webgpu";
import { OIDNDenoiser } from "three-gpu-pathtracer/webgpu";

/** What the denoiser needs from oidn-web and the weights; loaded the first time a trace finishes. */
export type DenoiseSource = {
  initUNetFromURL: (...args: never[]) => unknown;
  weightsUrl: string;
};

/** A pass that outlasts this is given up, so a failed one can't keep the viewport drawing. */
export const DENOISE_LIMIT_MS = 20_000;

type State = "idle" | "loading" | "running" | "complete" | "failed";

/**
 * Open Image Denoise over the path traced image, guided by albedo and normal buffers
 * rasterized from the traced scene. It runs on the renderer's GPU device, one pass per
 * settled image. Nothing here may break the viewport: if OIDN can't start (no
 * WebGPU features it needs, weights missing) the raw traced image keeps showing.
 */
export function createViewportDenoiser(
  renderer: THREE.WebGPURenderer,
  load: () => Promise<DenoiseSource>,
  log: (message: string) => void = (message) => console.info(message),
) {
  let denoiser: OIDNDenoiser | null = null;
  let state: State = "idle";
  /** Bumped by every reset, so a pass started for an image that has since changed is dropped. */
  let generation = 0;
  let startedAt = 0;
  let presented = false;
  let detail = "";

  const fail = (cause: unknown) => {
    // The raw image stays; a denoiser that cannot run must not break the viewport.
    state = "failed";
    denoiser?.reset();
    console.error("[catkit] Denoising stopped:", cause);
  };

  /** The library's own `update` doesn't catch a failed start, so a denoise that throws would be unhandled. */
  class SafeDenoiser extends OIDNDenoiser {
    override async denoise(...args: Parameters<OIDNDenoiser["denoise"]>) {
      try {
        await super.denoise(...args);
      } catch (cause) {
        fail(cause);
      }
    }
  }

  const sync = () => {
    if (state === "running" && denoiser?.complete) {
      state = "complete";
      log(`[catkit] Denoised ${detail} in ${Math.round(performance.now() - startedAt)} ms`);
    } else if (state === "running" && performance.now() - startedAt > DENOISE_LIMIT_MS)
      fail(new Error("Denoising timed out."));
  };

  return {
    /** Begin a pass over the traced image, once per image. Does nothing while one is under way or done. */
    start(
      target: () => THREE.Texture | null,
      scene: THREE.Scene,
      camera: THREE.Camera,
      /** What the pass is over, for the log. */
      about = "",
    ) {
      if (state !== "idle") return;
      state = "loading";
      startedAt = performance.now();
      const token = generation;
      void load()
        .then((source) => {
          if (!denoiser) {
            denoiser = new SafeDenoiser({
              initUNetFromURL: source.initUNetFromURL,
              auxWeightsUrl: source.weightsUrl,
            });
            denoiser.init(renderer);
          }
          // The image changed while the weights loaded; the next settled image starts again.
          if (token !== generation) return;
          const image = target();
          if (!image) {
            state = "idle";
            return;
          }
          denoiser.setScene(scene, camera);
          detail = `${image.width}×${image.height} ${about}`.trim();
          state = "running";
          // The guides need no background, and drawing the traced scene's (an equirect
          // texture of zeros) broke the viewport's own sky afterwards.
          const background = scene.background;
          scene.background = null;
          try {
            denoiser.update(image);
          } finally {
            scene.background = background;
          }
        })
        .catch(fail);
    },
    /** Back to the raw image, as after any change to the scene or the view. */
    reset() {
      generation++;
      denoiser?.reset();
      if (state !== "failed") state = "idle";
      presented = false;
    },
    /** Whether a pass is under way, or finished but not yet drawn. */
    busy() {
      sync();
      return state === "loading" || state === "running" || (state === "complete" && !presented);
    },
    /** The denoised image once its pass has finished, else null. Reading it counts as drawing it. */
    texture(): THREE.Texture | null {
      sync();
      if (state !== "complete" || !denoiser?.texture) return null;
      presented = true;
      return denoiser.texture;
    },
    /** Whether the denoised image is ready. */
    ready() {
      sync();
      return state === "complete";
    },
    /** Whether the pass settled one way or the other: finished, or given up on. */
    settled() {
      sync();
      return state === "complete" || state === "failed";
    },
    dispose() {
      generation++;
      denoiser?.dispose();
      denoiser = null;
      state = "idle";
    },
  };
}

export type ViewportDenoiser = ReturnType<typeof createViewportDenoiser>;
