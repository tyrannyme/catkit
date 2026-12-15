import { quantize, startGif } from "../shared/gif.ts";

/** A looping clip records at least this long, so a short cycle still reads as motion. */
export const loopVideoSeconds = 3;
/** A clip that plays once holds its last pose this long at the end of the video. */
export const holdVideoSeconds = 0.5;

/**
 * The timeline times a clip's video shows, one per frame at the clip's frame rate.
 * A looping timeline repeats whole cycles without the closing frame, which is the
 * first one again, so a player looping the video doesn't stutter; one that plays
 * once ends on its last pose and holds it.
 */
export function clipVideoTimes(timeline: { length: number; fps: number; loop: boolean }): number[] {
  const { length, fps, loop } = timeline;
  const frames = Math.max(1, Math.round(length * fps));
  const times: number[] = [];
  if (loop) {
    const cycles = Math.max(1, Math.ceil(loopVideoSeconds / (frames / fps)));
    for (let cycle = 0; cycle < cycles; cycle += 1)
      for (let frame = 0; frame < frames; frame += 1) times.push(frame / fps);
    return times;
  }
  for (let frame = 0; frame <= frames; frame += 1) times.push(Math.min(frame / fps, length));
  for (let frame = 0; frame < Math.round(holdVideoSeconds * fps); frame += 1) times.push(length);
  return times;
}

/**
 * Encodes frames as a WebM video, VP9 where the system can encode it. `draw` poses
 * and renders the frame at a time and returns the canvas showing it; each frame gets
 * its exact timestamp, so the video plays at the clip's speed however long a frame
 * takes to draw.
 */
export async function recordVideo(options: {
  width: number;
  height: number;
  fps: number;
  times: number[];
  draw(time: number): CanvasImageSource | Promise<CanvasImageSource>;
  /** Bits per second; very high quality without it. */
  bitrate?: number;
  signal?: AbortSignal;
}): Promise<Blob> {
  const {
    BufferTarget,
    CanvasSource,
    Output,
    QUALITY_VERY_HIGH,
    WebMOutputFormat,
    canEncodeVideo,
  } = await import("mediabunny");
  const { fps, times, draw, signal } = options;
  // VP9 and VP8 encode whole 2×2 blocks of colour, so the size stays even.
  const width = Math.max(2, Math.floor(options.width / 2) * 2);
  const height = Math.max(2, Math.floor(options.height / 2) * 2);
  let codec: "vp9" | "vp8" | undefined;
  for (const candidate of ["vp9", "vp8"] as const)
    if (await canEncodeVideo(candidate, { width, height })) {
      codec = candidate;
      break;
    }
  if (!codec) throw new Error("This system can't encode WebM video at this size.");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not draw the video frames.");
  const target = new BufferTarget();
  const output = new Output({ format: new WebMOutputFormat(), target });
  const source = new CanvasSource(canvas, { codec, bitrate: options.bitrate ?? QUALITY_VERY_HIGH });
  output.addVideoTrack(source, { frameRate: fps });
  await output.start();
  try {
    for (const [index, time] of times.entries()) {
      signal?.throwIfAborted();
      context.drawImage(await draw(time), 0, 0, width, height);
      await source.add(index / fps, 1 / fps);
    }
    await output.finalize();
  } catch (error) {
    await output.cancel();
    throw error;
  }
  if (!target.buffer) throw new Error("The video came out empty.");
  return new Blob([target.buffer], { type: "video/webm" });
}

/** 255 colours: the last place in a GIF's table means "as the frame before". */
export const gifPalette = (rgba: Uint8ClampedArray) => quantize(new Uint8Array(rgba.buffer), 255);

/** Encodes a looping GIF as its frames are drawn; `draw` returns a 2D canvas of the GIF's size. */
export async function recordGif(options: {
  width: number;
  height: number;
  fps: number;
  count: number;
  palette: number[][];
  draw(index: number): Promise<HTMLCanvasElement>;
  signal?: AbortSignal | undefined;
}): Promise<Blob> {
  const { width, height, fps, count, palette, draw, signal } = options;
  const gif = startGif(width, height, palette, 1000 / fps);
  for (let index = 0; index < count; index += 1) {
    signal?.throwIfAborted();
    const context = (await draw(index)).getContext("2d")!;
    gif.add(new Uint8Array(context.getImageData(0, 0, width, height).data.buffer));
  }
  return new Blob([gif.finish() as BlobPart], { type: "image/gif" });
}
