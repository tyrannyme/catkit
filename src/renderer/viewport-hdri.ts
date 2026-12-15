import * as THREE from "three/webgpu";
import type { HdriImage } from "../shared/hdri.ts";
import { prepareHdriOffThread, type HdriMaps } from "./hdri-prepare.ts";

/** A pack's HDRI, ready to light with: the backdrop, its PMREM reflections and the tracer's copy. */
export type LoadedHdri = {
  /** packId and path; the tracer keys its sky on it. */
  key: string;
  /** Half-float equirect, sun clipped and scaled, for the backdrop. */
  texture: THREE.DataTexture;
  /** The PMREM-filtered map materials light and reflect with. */
  environment: THREE.Texture;
  trace: HdriImage;
  dispose(): void;
};

function halfFloatTexture({ half, width, height }: HdriMaps): THREE.DataTexture {
  const texture = new THREE.DataTexture(half, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Loads one HDRI at a time and keeps it while the open scene uses it, whichever view
 * shows. Asking for another, or for none, frees the last, so a scene change never
 * leaves a 4K map on the GPU.
 */
export function createHdriCache(
  renderer: THREE.WebGPURenderer,
  read: (packId: string, path: string) => Promise<Uint8Array>,
) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  let current: {
    key: string;
    loaded?: LoadedHdri;
    error?: string;
    waiting: Set<() => void>;
    /** Aborted when the map is replaced or freed, which stops its worker. */
    abort: AbortController;
  } | null = null;

  const free = () => {
    if (!current) return;
    current.abort.abort();
    current.loaded?.dispose();
    current = null;
  };

  return {
    /**
     * The loaded map, or null while it loads or after it failed; `onLoad` runs once
     * it arrives. Passing null frees the map held.
     */
    request(
      packId: string,
      path: string | null,
      onLoad: () => void,
    ): { loaded: LoadedHdri | null; error?: string } {
      if (!path) {
        free();
        return { loaded: null };
      }
      const key = `${packId}/${path}`;
      if (current?.key === key) {
        if (!current.loaded && !current.error) current.waiting.add(onLoad);
        return {
          loaded: current.loaded ?? null,
          ...(current.error ? { error: current.error } : {}),
        };
      }
      free();
      const entry: NonNullable<typeof current> = {
        key,
        waiting: new Set([onLoad]),
        abort: new AbortController(),
      };
      current = entry;
      void read(packId, path)
        // Clicking through several maps must not decode each of them: only the current one starts.
        .then((bytes) =>
          current === entry ? prepareHdriOffThread(bytes, entry.abort.signal) : null,
        )
        .then((maps) => {
          if (!maps || current !== entry) return;
          const texture = halfFloatTexture(maps);
          const target = pmrem.fromEquirectangular(texture);
          entry.loaded = {
            key,
            texture,
            environment: target.texture,
            trace: maps.trace,
            dispose() {
              texture.dispose();
              target.dispose();
            },
          };
        })
        .catch((cause: unknown) => {
          if (current !== entry) return;
          entry.error = cause instanceof Error ? cause.message : String(cause);
          console.error("[catkit] HDRI failed to load:", cause);
        })
        .finally(() => {
          if (current !== entry) return;
          for (const callback of entry.waiting) callback();
          entry.waiting.clear();
        });
      return { loaded: null };
    },
    /** Whether the map asked for last is still on its way. */
    loading: () => !!current && !current.loaded && !current.error,
    dispose() {
      free();
      pmrem.dispose();
    },
  };
}

export type HdriCache = ReturnType<typeof createHdriCache>;
