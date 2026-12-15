import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { decodePng, glbPalette } from "../agent/lib/glb-palette.ts";

const fixture = (name: string) => fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url));

test("a GLB's dominant base colours come from its palette texture, by surface share", () => {
  // Kenney's lantern is lavender-grey stone and metal from one colour map.
  const lantern = glbPalette(fixture("lantern.glb"));
  assert.ok(lantern.length >= 2);
  for (const color of lantern) {
    assert.match(color.hex, /^#[0-9a-f]{6}$/);
    assert.ok(color.saturation <= 0.25, `${color.hex} is a muted lavender`);
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.hex.slice(at, at + 2), 16));
    assert.ok(b! > r! && b! > g!, `${color.hex} leans blue`);
  }
  const shares = lantern.map((color) => color.share);
  assert.deepEqual(
    shares,
    [...shares].sort((a, b) => b - a),
  );
  assert.ok(shares.reduce((sum, share) => sum + share, 0) > 0.9);

  // The tree is mostly its green canopy, with a little orange trunk.
  const [canopy, trunk] = glbPalette(fixture("tree.glb"));
  assert.ok(canopy!.share > 0.8);
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(canopy!.hex.slice(at, at + 2), 16));
  assert.ok(g! > r! && g! > b!, `${canopy!.hex} is green`);
  assert.ok(canopy!.saturation > 0.5);
  assert.ok(trunk && trunk.share < 0.2);
});

test("a small PNG that unpacks to far more than its picture is refused", () => {
  const chunk = (kind: string, body: Uint8Array) => {
    const bytes = Buffer.alloc(body.length + 12);
    bytes.writeUInt32BE(body.length, 0);
    bytes.write(kind, 4);
    bytes.set(body, 8);
    return bytes;
  };
  const png = (width: number, height: number, data: Uint8Array) => {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 6], 8);
    const start = Buffer.from("89504e470d0a1a0a", "hex");
    return Buffer.concat([start, chunk("IHDR", header), chunk("IDAT", data)]);
  };
  const bomb = deflateSync(Buffer.alloc(50_000_000));
  assert.ok(bomb.length < 100_000);
  assert.throws(() => decodePng(png(2, 2, bomb)), { code: "ERR_BUFFER_TOO_LARGE" });
  assert.throws(() => decodePng(png(60_000, 60_000, bomb)), /too large to read/);
  assert.equal(decodePng(png(2, 2, deflateSync(Buffer.alloc(18)))).width, 2);
});
