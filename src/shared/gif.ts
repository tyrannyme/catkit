import * as gifModule from "gifenc";

// Node loads gifenc's CommonJS build, whose functions all sit on its default export;
// Vite loads its ES build, whose default export is only GIFEncoder.
const gifenc = gifModule.quantize ? (gifModule as typeof gifModule.default) : gifModule.default;

export const { quantize, applyPalette, GIFEncoder } = gifenc;

/**
 * A looping GIF written a frame at a time, from RGBA pixels. Each frame after the first holds
 * only what changed, in one palette of up to 255 colours, which keeps still parts small.
 */
export function startGif(width: number, height: number, palette: number[][], frameMs: number) {
  const gif = GIFEncoder();
  const unchanged = palette.length;
  let shown: Uint8Array | undefined;
  return {
    add(rgba: Uint8Array) {
      const colours = applyPalette(rgba, palette);
      const before = shown;
      shown = colours;
      gif.writeFrame(
        before
          ? colours.map((colour, index) => (colour === before[index] ? unchanged : colour))
          : colours,
        width,
        height,
        before
          ? { delay: frameMs, transparent: true, transparentIndex: unchanged, dispose: 1 }
          : { palette: [...palette, [0, 0, 0]], repeat: 0, delay: frameMs, dispose: 1 },
      );
    },
    finish(): Uint8Array {
      gif.finish();
      return gif.bytes();
    },
  };
}
