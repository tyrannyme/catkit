import crypto from "node:crypto";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { Deflate, deflateSync } from "fflate";
import { discard, placeFile, stagedName } from "./whole-file.ts";

/**
 * Reads and writes ZIP files of any size with bounded memory: one file at a time, and
 * files larger than this in chunks. ZIP64 records are written where the sizes need them.
 */
const wholeFileBytes = 16 * 1024 * 1024;
const chunkBytes = 1024 * 1024;

const localHeader = 0x04034b50;
const centralHeader = 0x02014b50;
const endRecord = 0x06054b50;
const end64Record = 0x06064b50;
const end64Locator = 0x07064b50;
const max16 = 0xffff;
const max32 = 0xffffffff;

/** Formats that are compressed already: packing them again takes time and saves nothing. */
const compressedName = /\.(?:png|jpe?g|webp|gif|mp4|webm)$/i;

/** What a file holds, or where it is on disk. */
export type Contents = Uint8Array | string;
export interface Digest {
  bytes: number;
  sha256: string;
}

function* chunksOf(file: number, from: number, length: number): Generator<Buffer> {
  for (let at = 0; at < length;) {
    const chunk = Buffer.allocUnsafe(Math.min(chunkBytes, length - at));
    const read = fs.readSync(file, chunk, 0, chunk.length, from + at);
    if (!read) return;
    at += read;
    yield chunk.subarray(0, read);
  }
}

function readAt(file: number, from: number, length: number): Buffer {
  const bytes = Buffer.allocUnsafe(length);
  let at = 0;
  while (at < length) {
    const read = fs.readSync(file, bytes, at, length - at, from + at);
    if (!read) throw new Error("The ZIP is cut off.");
    at += read;
  }
  return bytes;
}

function writeAt(file: number, bytes: Uint8Array, from: number): void {
  for (let at = 0; at < bytes.length;)
    at += fs.writeSync(file, bytes, at, bytes.length - at, from + at);
}

/** Counts, hashes and checks contents as they pass. */
function meter() {
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  let crc = 0;
  return {
    take(chunk: Uint8Array) {
      hash.update(chunk);
      crc = zlib.crc32(chunk, crc);
      bytes += chunk.length;
    },
    get bytes() {
      return bytes;
    },
    get crc() {
      return crc;
    },
    digest: (): Digest => ({ bytes, sha256: hash.digest("hex") }),
  };
}

/** A file's size and hash, without holding the file in memory. */
export function digestOf(contents: Contents): Digest {
  const seen = meter();
  if (typeof contents !== "string") {
    seen.take(contents);
    return seen.digest();
  }
  const file = fs.openSync(contents, "r");
  try {
    for (const chunk of chunksOf(file, 0, Infinity)) seen.take(chunk);
  } finally {
    fs.closeSync(file);
  }
  return seen.digest();
}

/** ZIP's timestamp has no timezone, so it is UTC everywhere: the same files give the same ZIP. */
function dosTimestamp(date: Date): number {
  const year = date.getUTCFullYear();
  if (!Number.isFinite(date.getTime()) || year < 1980 || year > 2099)
    throw new Error("Archive timestamp must be a valid date between 1980 and 2099 UTC.");
  return (
    (((year - 1980) << 25) |
      ((date.getUTCMonth() + 1) << 21) |
      (date.getUTCDate() << 16) |
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      (date.getUTCSeconds() >> 1)) >>>
    0
  );
}

/** A ZIP64 extra field holding these 64-bit numbers. */
function extra64(...values: number[]): Buffer {
  if (!values.length) return Buffer.alloc(0);
  const extra = Buffer.alloc(4 + values.length * 8);
  extra.writeUInt16LE(1, 0);
  extra.writeUInt16LE(values.length * 8, 2);
  values.forEach((value, index) => extra.writeBigUInt64LE(BigInt(value), 4 + index * 8));
  return extra;
}

/** fflate's compression, for a file that comes in chunks. */
async function* deflateChunks(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const packed: Uint8Array[] = [];
  const deflate = new Deflate((chunk) => packed.push(chunk));
  for await (const chunk of chunks) {
    deflate.push(chunk);
    yield* packed.splice(0);
  }
  deflate.push(new Uint8Array(), true);
  yield* packed;
}

export interface ZipWriter {
  /** Packs one file. Entries stay in the order they are added, so wait for each. */
  add(name: string, contents: Contents): Promise<Digest>;
}

/**
 * Writes a ZIP beside its destination and moves it there once it is whole, so a run that
 * fails or is stopped leaves nothing. A file that is there by then stays, unless `overwrite`
 * says to replace it.
 *
 * Each Node and Electron has its own zlib, which packs the same file into other bytes.
 * `reproducible` uses fflate instead: several times slower, and the same everywhere.
 */
export async function writeZip(
  destination: string,
  fill: (zip: ZipWriter) => Promise<void>,
  {
    date = new Date(),
    signal,
    reproducible = false,
    overwrite = false,
  }: {
    date?: Date;
    signal?: AbortSignal | undefined;
    reproducible?: boolean;
    overwrite?: boolean | undefined;
  } = {},
): Promise<void> {
  const timestamp = dosTimestamp(date);
  const temporary = stagedName(destination);
  const out = fs.openSync(temporary, "wx");
  let closed = false;
  let position = 0;
  const directory: Buffer[] = [];
  const append = (bytes: Uint8Array) => {
    writeAt(out, bytes, position);
    position += bytes.length;
  };

  async function pack(name: string, contents: Contents, size: number, file: number | undefined) {
    const encoded = Buffer.from(name, "utf8");
    if (encoded.length > max16) throw new Error(`The file name is too long: ${name}`);
    const flags = encoded.length === name.length ? 0 : 0x0800;
    const deflate = size > 0 && !compressedName.test(name);
    const start = position;
    // The sizes aren't known yet, so a file near 4 GB gets the larger header in any case.
    const large = size > 0xf0000000;
    const version = large ? 45 : 20;
    position += 30 + encoded.length + (large ? 20 : 0);
    const dataStart = position;
    const seen = meter();
    if (size <= wholeFileBytes) {
      const bytes = file === undefined ? (contents as Uint8Array) : fs.readFileSync(file);
      seen.take(bytes);
      append(!deflate ? bytes : reproducible ? deflateSync(bytes) : zlib.deflateRawSync(bytes));
    } else {
      const raw = function* () {
        const chunks = file === undefined ? [contents as Uint8Array] : chunksOf(file, 0, Infinity);
        for (const chunk of chunks) {
          seen.take(chunk);
          yield chunk;
        }
      };
      const save = async (chunks: AsyncIterable<Uint8Array>) => {
        for await (const chunk of chunks) append(chunk);
      };
      const options = signal ? { signal } : {};
      await (deflate
        ? pipeline(raw, reproducible ? deflateChunks : zlib.createDeflateRaw(), save, options)
        : pipeline(raw, save, options));
    }
    const packed = position - dataStart;
    if (!large && (seen.bytes >= max32 || packed >= max32))
      throw new Error(`${name} grew while it was being saved. Try again.`);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(localHeader, 0);
    local.writeUInt16LE(version, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(timestamp, 10);
    local.writeUInt32LE(seen.crc, 14);
    local.writeUInt32LE(large ? max32 : packed, 18);
    local.writeUInt32LE(large ? max32 : seen.bytes, 22);
    local.writeUInt16LE(encoded.length, 26);
    const localExtra = large ? extra64(seen.bytes, packed) : extra64();
    local.writeUInt16LE(localExtra.length, 28);
    writeAt(out, Buffer.concat([local, encoded, localExtra]), start);

    const far = start >= max32;
    const centralExtra = extra64(...(large ? [seen.bytes, packed] : []), ...(far ? [start] : []));
    // Kept until the end. Not from concat, whose small buffers keep the large ones around them.
    const central = Buffer.alloc(46 + encoded.length + centralExtra.length);
    central.writeUInt32LE(centralHeader, 0);
    central.writeUInt16LE(far ? 45 : version, 4);
    central.writeUInt16LE(far ? 45 : version, 6);
    // Flags, method, timestamp, CRC, sizes and the name's length are the local header's.
    local.copy(central, 8, 6, 28);
    central.writeUInt16LE(centralExtra.length, 30);
    central.writeUInt32LE(far ? max32 : start, 42);
    encoded.copy(central, 46);
    centralExtra.copy(central, 46 + encoded.length);
    directory.push(central);
    return seen.digest();
  }

  try {
    await fill({
      async add(name, contents) {
        // Lets a request to stop arrive between files.
        await new Promise(setImmediate);
        signal?.throwIfAborted();
        if (typeof contents !== "string") return pack(name, contents, contents.length, undefined);
        const file = fs.openSync(contents, "r");
        try {
          return await pack(name, contents, fs.fstatSync(file).size, file);
        } finally {
          fs.closeSync(file);
        }
      },
    });
    const start = position;
    for (const entry of directory) append(entry);
    const size = position - start;
    const count = directory.length;
    if (count >= max16 || size >= max32 || start >= max32) {
      const end64 = Buffer.alloc(56 + 20);
      end64.writeUInt32LE(end64Record, 0);
      end64.writeBigUInt64LE(44n, 4);
      end64.writeUInt16LE(45, 12);
      end64.writeUInt16LE(45, 14);
      end64.writeBigUInt64LE(BigInt(count), 24);
      end64.writeBigUInt64LE(BigInt(count), 32);
      end64.writeBigUInt64LE(BigInt(size), 40);
      end64.writeBigUInt64LE(BigInt(start), 48);
      end64.writeUInt32LE(end64Locator, 56);
      end64.writeBigUInt64LE(BigInt(position), 64);
      end64.writeUInt32LE(1, 72);
      append(end64);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(endRecord, 0);
    end.writeUInt16LE(Math.min(count, max16), 8);
    end.writeUInt16LE(Math.min(count, max16), 10);
    end.writeUInt32LE(Math.min(size, max32), 12);
    end.writeUInt32LE(Math.min(start, max32), 16);
    append(end);
    // A copy on a drive that is pulled out next has to be on it.
    fs.fsyncSync(out);
    fs.closeSync(out);
    closed = true;
    placeFile(temporary, destination, overwrite);
  } catch (cause) {
    if (!closed) fs.closeSync(out);
    discard(temporary);
    throw cause;
  }
}

/** A file in a ZIP, as the ZIP describes it: nothing here is checked until it is unpacked. */
export interface ZipEntry {
  name: string;
  bytes: number;
  packed: number;
  deflated: boolean;
  crc: number;
  offset: number;
}

export interface ZipReader {
  entries: ZipEntry[];
  /** One small file's contents, refused when it is larger than `limit`. */
  read(entry: ZipEntry, limit: number): Buffer;
  /** Unpacks a file to a new place on disk, and never writes more than the ZIP says it holds. */
  extract(entry: ZipEntry, target: string, signal?: AbortSignal): Promise<Digest>;
  close(): void;
}

/** A 64-bit number that JavaScript can count with. */
function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("The ZIP has an impossible size.");
  return Number(value);
}

/**
 * Opens a ZIP somebody else may have made. Only its directory is read, up to the limits
 * given; a ZIP with links, encryption or more than one disk is refused.
 */
export function openZip(
  archive: string,
  limits: { files: number; directoryBytes: number },
): ZipReader {
  const file = fs.openSync(archive, "r");
  try {
    const { entries, end } = readDirectory(file, limits);
    const dataOf = (entry: ZipEntry) => {
      const header = readAt(file, entry.offset, 30);
      if (header.readUInt32LE(0) !== localHeader)
        throw new Error(`The ZIP is damaged at ${entry.name}.`);
      const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      if (start + entry.packed > end) throw new Error(`The ZIP is damaged at ${entry.name}.`);
      return start;
    };
    const wrongSize = (entry: ZipEntry) =>
      new Error(`${entry.name} isn't the size the ZIP says it is.`);
    const whole = (entry: ZipEntry) => {
      const packed = readAt(file, dataOf(entry), entry.packed);
      if (!entry.deflated) return packed;
      try {
        return zlib.inflateRawSync(packed, { maxOutputLength: Math.max(entry.bytes, 1) });
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE")
          throw wrongSize(entry);
        throw new Error(`The ZIP is damaged at ${entry.name}.`, { cause });
      }
    };
    const check = (entry: ZipEntry, seen: ReturnType<typeof meter>) => {
      if (seen.bytes !== entry.bytes) throw wrongSize(entry);
      if (seen.crc !== entry.crc) throw new Error(`The ZIP is damaged at ${entry.name}.`);
    };
    return {
      entries,
      read(entry, limit) {
        if (Math.max(entry.bytes, entry.packed) > limit)
          throw new Error(`${entry.name} is too large.`);
        const bytes = whole(entry);
        const seen = meter();
        seen.take(bytes);
        check(entry, seen);
        return bytes;
      },
      async extract(entry, target, signal) {
        await new Promise(setImmediate);
        signal?.throwIfAborted();
        const seen = meter();
        const out = fs.openSync(target, "wx");
        try {
          let position = 0;
          const save = (chunk: Uint8Array) => {
            seen.take(chunk);
            if (seen.bytes > entry.bytes) throw wrongSize(entry);
            writeAt(out, chunk, position);
            position += chunk.length;
          };
          if (Math.max(entry.bytes, entry.packed) <= wholeFileBytes) save(whole(entry));
          else {
            const packed = chunksOf(file, dataOf(entry), entry.packed);
            const saveAll = async (chunks: AsyncIterable<Uint8Array>) => {
              for await (const chunk of chunks) save(chunk);
            };
            const options = signal ? { signal } : {};
            await (entry.deflated
              ? pipeline(packed, zlib.createInflateRaw(), saveAll, options)
              : pipeline(packed, saveAll, options));
          }
        } finally {
          fs.closeSync(out);
        }
        check(entry, seen);
        return seen.digest();
      },
      close: () => fs.closeSync(file),
    };
  } catch (cause) {
    fs.closeSync(file);
    throw cause;
  }
}

function readDirectory(
  file: number,
  limits: { files: number; directoryBytes: number },
): { entries: ZipEntry[]; end: number } {
  const size = fs.fstatSync(file).size;
  // The end record is followed only by a comment of up to 64 KB.
  const tailStart = Math.max(0, size - 22 - max16);
  const tail = readAt(file, tailStart, size - tailStart);
  let at = tail.length - 22;
  while (
    at >= 0 &&
    !(tail.readUInt32LE(at) === endRecord && at + 22 + tail.readUInt16LE(at + 20) === tail.length)
  )
    at -= 1;
  if (at < 0) throw new Error("This file is not a ZIP, or it is cut off.");
  let disks = tail.readUInt32LE(at + 4);
  let count = tail.readUInt16LE(at + 10);
  let length = tail.readUInt32LE(at + 12);
  let start = tail.readUInt32LE(at + 16);
  const endAt = tailStart + at;
  if ((count === max16 || length === max32 || start === max32) && endAt >= 20) {
    const locator = readAt(file, endAt - 20, 20);
    if (locator.readUInt32LE(0) === end64Locator) {
      const end64 = readAt(file, safeNumber(locator.readBigUInt64LE(8)), 56);
      if (end64.readUInt32LE(0) !== end64Record) throw new Error("The ZIP's directory is damaged.");
      disks = end64.readUInt32LE(16) | end64.readUInt32LE(20);
      count = safeNumber(end64.readBigUInt64LE(32));
      length = safeNumber(end64.readBigUInt64LE(40));
      start = safeNumber(end64.readBigUInt64LE(48));
    }
  }
  if (disks) throw new Error("ZIPs split over several files aren't supported.");
  if (count > limits.files || length > limits.directoryBytes)
    throw new Error(`The ZIP has too many files: ${count}.`);
  if (start + length > endAt) throw new Error("The ZIP's directory is damaged.");

  const directory = readAt(file, start, length);
  const entries: ZipEntry[] = [];
  const names = new TextDecoder("utf-8", { fatal: true });
  let next = 0;
  for (let index = 0; index < count; index++) {
    if (next + 46 > length || directory.readUInt32LE(next) !== centralHeader)
      throw new Error("The ZIP's directory is damaged.");
    const nameEnd = next + 46 + directory.readUInt16LE(next + 28);
    const extraEnd = nameEnd + directory.readUInt16LE(next + 30);
    const entryEnd = extraEnd + directory.readUInt16LE(next + 32);
    if (entryEnd > length) throw new Error("The ZIP's directory is damaged.");
    let name: string;
    try {
      name = names.decode(directory.subarray(next + 46, nameEnd));
    } catch {
      throw new Error("The ZIP has a file name that isn't text.");
    }
    if (directory.readUInt16LE(next + 8) & 0x2041) throw new Error(`${name} is encrypted.`);
    const method = directory.readUInt16LE(next + 10);
    if (method !== 0 && method !== 8)
      throw new Error(`${name} is compressed in a way CatKit can't read.`);
    // The upper half of the attributes holds the Unix file type.
    if (((directory.readUInt32LE(next + 38) >>> 16) & 0xf000) === 0xa000)
      throw new Error(`The ZIP contains a link: ${name}`);
    let packed = directory.readUInt32LE(next + 20);
    let bytes = directory.readUInt32LE(next + 24);
    let offset = directory.readUInt32LE(next + 42);
    for (let field = nameEnd; field + 4 <= extraEnd;) {
      const fieldEnd = field + 4 + directory.readUInt16LE(field + 2);
      if (fieldEnd > extraEnd) break;
      if (directory.readUInt16LE(field) === 1) {
        // Holds only the numbers that didn't fit, in this order.
        let value = field + 4;
        const wide = () => {
          if (value + 8 > fieldEnd) throw new Error("The ZIP's directory is damaged.");
          value += 8;
          return safeNumber(directory.readBigUInt64LE(value - 8));
        };
        if (bytes === max32) bytes = wide();
        if (packed === max32) packed = wide();
        if (offset === max32) offset = wide();
      }
      field = fieldEnd;
    }
    if (offset + 30 + packed > start) throw new Error(`The ZIP is damaged at ${name}.`);
    if (method === 0 && packed !== bytes)
      throw new Error(`${name} isn't the size the ZIP says it is.`);
    const crc = directory.readUInt32LE(next + 16);
    entries.push({ name, bytes, packed, deflated: method === 8, crc, offset });
    next = entryEnd;
  }
  return { entries, end: start };
}
