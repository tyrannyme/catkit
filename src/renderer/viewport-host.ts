import type { PlaygroundScene } from "@shared/pack.ts";

/**
 * What the viewport and its agent commands need from whoever keeps the packs: the studio's
 * preload over IPC, or the headless engine over HTTP. `window.catkit` has this shape.
 */
export interface ViewportHost {
  /** The pack as JSON; read it with `readPack`. */
  getPackText(packId: string): Promise<string>;
  /** A pack file's raw bytes: GLBs and HDRIs. */
  readAssetBytes(packId: string, path: string): Promise<Uint8Array>;
  /** Saves `next` if the scene is still `expected`; resolves to the saved pack as JSON. */
  replaceScene(
    packId: string,
    expected: PlaygroundScene,
    next: PlaygroundScene,
    revisions?: Record<string, string>,
  ): Promise<string>;
}

let installed: ViewportHost | undefined;

/** A page without the studio's preload installs its host before it mounts a viewport. */
export function installViewportHost(host: ViewportHost): void {
  installed = host;
}

export const viewportHost = (): ViewportHost => installed ?? window.catkit;
