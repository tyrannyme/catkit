import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import type { LanguageModelMiddleware } from "ai";
import jpeg from "jpeg-js";
import { decodePng } from "./glb-palette.ts";

/**
 * Anthropic rejects any image over 3,000 px on a side once a request carries more
 * than 20 images, and a long conversation's history does. Images are limited
 * whatever their count, so the history Claude sees never changes between turns (a
 * change would rewrite the prompt cache) and a request that grows past 20 images
 * keeps working. 2,800 leaves a margin; Claude reads detail well below it.
 * https://platform.claude.com/docs/en/build-with-claude/vision#request-limits
 */
export const maxImageEdge = 2800;

type Size = { width: number; height: number };

const u16 = (bytes: Uint8Array, at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
const u32 = (bytes: Uint8Array, at: number) => u16(bytes, at) * 65536 + u16(bytes, at + 2);
const le = (bytes: Uint8Array, at: number, length: number) =>
  Array.from({ length }).reduce<number>((sum, _, i) => sum + bytes[at + i]! * 2 ** (8 * i), 0);
const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));

type Format = "png" | "jpeg" | "gif" | "webp";

function formatOf(bytes: Uint8Array): Format | undefined {
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === "PNG") return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpeg";
  if (ascii(bytes, 0, 3) === "GIF") return "gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "webp";
  return undefined;
}

/** The pixel size an image declares in its header, for the formats Anthropic accepts. */
export function imageSize(bytes: Uint8Array): (Size & { format: Format }) | undefined {
  const format = formatOf(bytes);
  if (format === "png" && bytes.length >= 24)
    return { format, width: u32(bytes, 16), height: u32(bytes, 20) };
  if (format === "gif" && bytes.length >= 10)
    return { format, width: le(bytes, 6, 2), height: le(bytes, 8, 2) };
  if (format === "webp" && bytes.length >= 30) {
    const kind = ascii(bytes, 12, 4);
    if (kind === "VP8X")
      return { format, width: le(bytes, 24, 3) + 1, height: le(bytes, 27, 3) + 1 };
    if (kind === "VP8L") {
      const bits = le(bytes, 21, 4);
      return { format, width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (kind === "VP8 ")
      return { format, width: le(bytes, 26, 2) & 0x3fff, height: le(bytes, 28, 2) & 0x3fff };
  }
  if (format === "jpeg") {
    // Segments follow each other; the first start-of-frame marker holds the size.
    for (let at = 2; at + 9 < bytes.length;) {
      if (bytes[at] !== 0xff) return undefined;
      const marker = bytes[at + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { format, width: u16(bytes, at + 7), height: u16(bytes, at + 5) };
      at += marker === 0xff ? 1 : 2 + (marker === 0xd8 || marker === 0x01 ? 0 : u16(bytes, at + 2));
    }
  }
  return undefined;
}

/** For each output position, the input positions it covers and how much of each. */
function spans(from: number, to: number): Array<Array<[number, number]>> {
  const scale = from / to;
  return Array.from({ length: to }, (_, out) => {
    const start = out * scale;
    const end = Math.min(from, start + scale);
    const covered: Array<[number, number]> = [];
    for (let at = Math.floor(start); at < end; at++)
      covered.push([at, (Math.min(at + 1, end) - Math.max(at, start)) / (end - start)]);
    return covered;
  });
}

/** Shrinks RGBA pixels to the new size by averaging the source pixels each one covers. */
export function shrink(rgba: Uint8Array, from: Size, to: Size): Uint8Array {
  const columns = spans(from.width, to.width);
  const rows = spans(from.height, to.height);
  const across = new Float32Array(to.width * from.height * 4);
  for (let y = 0; y < from.height; y++)
    for (let x = 0; x < to.width; x++)
      for (const [at, weight] of columns[x]!)
        for (let c = 0; c < 4; c++)
          across[(y * to.width + x) * 4 + c]! += rgba[(y * from.width + at) * 4 + c]! * weight;
  const result = new Uint8Array(to.width * to.height * 4);
  for (let y = 0; y < to.height; y++)
    for (let x = 0; x < to.width; x++)
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (const [at, weight] of rows[y]!) sum += across[(at * to.width + x) * 4 + c]! * weight;
        result[(y * to.width + x) * 4 + c] = Math.round(sum);
      }
  return result;
}

const chunk = (kind: string, body: Uint8Array) => {
  const result = Buffer.alloc(12 + body.length);
  result.writeUInt32BE(body.length, 0);
  result.write(kind, 4, "ascii");
  result.set(body, 8);
  result.writeUInt32BE(crc32(result.subarray(4, 8 + body.length)), 8 + body.length);
  return result;
};

/** An 8-bit RGBA PNG. */
export function encodePng(rgba: Uint8Array, { width, height }: Size): Uint8Array {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row++)
    raw.set(rgba.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ]);
}

type Limited = { bytes: Uint8Array; mediaType: string } | { omitted: string };

/**
 * An image no bigger than `maxImageEdge` on its longer side, with the same aspect
 * ratio, or undefined when it already fits. PNGs stay PNGs and JPEGs stay JPEGs,
 * so a photo does not grow. A format that cannot be decoded here (WebP, GIF, 16-bit
 * PNG) is replaced by a note: a lost image costs the request less than a rejected one.
 */
export function limitImage(bytes: Uint8Array, size: Size & { format: Format }): Limited {
  const scale = maxImageEdge / Math.max(size.width, size.height);
  const to = {
    width: Math.max(1, Math.floor(size.width * scale)),
    height: Math.max(1, Math.floor(size.height * scale)),
  };
  try {
    if (size.format === "png") {
      const { rgba } = decodePng(bytes);
      return { bytes: encodePng(shrink(rgba, size, to), to), mediaType: "image/png" };
    }
    if (size.format === "jpeg") {
      const { data } = jpeg.decode(bytes, {
        useTArray: true,
        formatAsRGBA: true,
        maxMemoryUsageInMB: 2048,
      });
      const encoded = jpeg.encode({ data: shrink(data, size, to), ...to }, 90).data;
      return { bytes: encoded, mediaType: "image/jpeg" };
    }
  } catch {
    // Falls through to the note.
  }
  return {
    omitted: `[An image of ${size.width}×${size.height} px was left out: Claude takes at most ${maxImageEdge} px on a side once a conversation holds many images, and this ${size.format.toUpperCase()} could not be resized. The file is unchanged on disk.]`,
  };
}

const cache = new Map<string, Limited>();

function limitData(
  data: Uint8Array | string,
): { data: Uint8Array | string; mediaType: string } | { omitted: string } | undefined {
  // Most images are fine; read their size without decoding the whole of them. A
  // JPEG's size can sit past the first bytes, a PNG's, GIF's and WebP's cannot.
  const base64 = typeof data === "string";
  const head = base64 ? Buffer.from(data.slice(0, 256), "base64") : data;
  const format = formatOf(head);
  if (!format) return undefined;
  const bytes = base64 && format === "jpeg" ? Buffer.from(data, "base64") : head;
  const size = imageSize(bytes);
  if (!size || Math.max(size.width, size.height) <= maxImageEdge) return undefined;
  const whole = base64 ? Buffer.from(data, "base64") : data;
  const key = createHash("sha256").update(whole).digest("hex");
  let limited = cache.get(key);
  if (!limited) {
    limited = limitImage(whole, size);
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
    cache.set(key, limited);
  }
  if ("omitted" in limited) return limited;
  return {
    data: base64 ? Buffer.from(limited.bytes).toString("base64") : limited.bytes,
    mediaType: limited.mediaType,
  };
}

type Part = { type: string; data?: unknown; mediaType?: string; [key: string]: unknown };

function limitPart(part: Part): Part | undefined {
  const data = part.data as { type?: string; data?: Uint8Array | string } | undefined;
  if (
    part.type !== "file" ||
    !part.mediaType?.startsWith("image") ||
    data?.type !== "data" ||
    !data.data
  )
    return undefined;
  const limited = limitData(data.data);
  if (!limited) return undefined;
  if ("omitted" in limited) return { type: "text", text: limited.omitted };
  return { ...part, mediaType: limited.mediaType, data: { ...data, data: limited.data } };
}

const limitParts = (parts: Part[]) => parts.map((part) => limitPart(part) ?? part);

/**
 * Keeps every image in a request within the many-image limit on its way to Claude:
 * tool results, user attachments, and images already in an old history, so a
 * conversation that held an oversized image carries on. Files on disk stay as they are.
 */
export const limitedImages: LanguageModelMiddleware = {
  transformParams: async ({ params }) => ({
    ...params,
    prompt: params.prompt.map((message) => {
      if (message.role === "user")
        return { ...message, content: limitParts(message.content as Part[]) } as typeof message;
      if (message.role !== "tool") return message;
      return {
        ...message,
        content: message.content.map((part) =>
          part.type === "tool-result" && part.output.type === "content"
            ? {
                ...part,
                output: { ...part.output, value: limitParts(part.output.value as Part[]) },
              }
            : part,
        ),
      } as typeof message;
    }),
  }),
};
