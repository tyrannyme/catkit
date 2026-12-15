import type { Pack, PlaygroundScene } from "@shared/pack.ts";
import { viewportHost } from "./viewport-host.ts";

// The last pack read, so reading it again unchanged keeps it as one object.
let last: { text: string; pack: Pack } | undefined;

/**
 * The pack as saved now. Packs cross from the main process as JSON text, which is much
 * cheaper than a copied object, and parsing here keeps it on this side of the context
 * bridge. Treat the result as read-only: an unchanged pack comes back as the same object.
 */
export async function readPack(packId: string): Promise<Pack> {
  const text = await viewportHost().getPackText(packId);
  if (last?.text === text) return last.pack;
  const pack = JSON.parse(text) as Pack;
  last = { text, pack };
  return pack;
}

/** Saves `next` if the scene is still `expected`; resolves to the pack as saved. */
export async function replaceScene(
  packId: string,
  expected: PlaygroundScene,
  next: PlaygroundScene,
  revisions?: Record<string, string>,
): Promise<Pack> {
  return JSON.parse(await viewportHost().replaceScene(packId, expected, next, revisions)) as Pack;
}
