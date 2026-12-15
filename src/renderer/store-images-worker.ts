import { encodeGif } from "../shared/store-images.ts";

export type GifRequest = { frames: Uint8Array[]; width: number; height: number };
export type GifReply = { gif: Uint8Array } | { error: string };

/** Decodes the turn's PNG frames and encodes the GIF away from the page: it takes seconds. */
self.onmessage = async ({ data: { frames, width, height } }: MessageEvent<GifRequest>) => {
  try {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not read the turn's frames.");
    const pixels: Uint8Array[] = [];
    for (const png of frames) {
      const bitmap = await createImageBitmap(new Blob([png as BlobPart], { type: "image/png" }));
      context.drawImage(bitmap, 0, 0, width, height);
      bitmap.close();
      pixels.push(new Uint8Array(context.getImageData(0, 0, width, height).data.buffer));
    }
    const gif = encodeGif(pixels, width, height);
    self.postMessage({ gif } satisfies GifReply, { transfer: [gif.buffer] });
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : String(cause) });
  }
};
