export type EncodeRequest = { id: number; bitmap: ImageBitmap; type: string; quality: number };
export type EncodeReply = { id: number; blob: Blob } | { id: number; error: string };

/** Encodes a frame away from the page: reading it back and compressing it takes tens of ms. */
self.onmessage = async ({ data: { id, bitmap, type, quality } }: MessageEvent<EncodeRequest>) => {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not copy the rendered image.");
    context.drawImage(bitmap, 0, 0);
    self.postMessage({ id, blob: await canvas.convertToBlob({ type, quality }) });
  } catch (cause) {
    self.postMessage({ id, error: cause instanceof Error ? cause.message : String(cause) });
  } finally {
    bitmap.close();
  }
};
