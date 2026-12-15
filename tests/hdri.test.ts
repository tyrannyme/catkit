import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import * as THREE from "three";
import arrange, { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import {
  createPack,
  getPack,
  importHdri,
  readAssetBytes,
  removeHdri,
  replaceScene,
  setScene,
} from "../src/main/store.ts";
import {
  defaultUpIrradiance,
  fitHdri,
  hdriDirection,
  hdriSunSettings,
  maxHdriBytes,
  prepareHdri,
} from "../src/shared/hdri.ts";
import { decodeHdri } from "../src/shared/hdri-decode.ts";
import type { PlaygroundScene } from "../src/shared/pack.ts";
import {
  applySceneEnvironment,
  applySceneSettings,
  environmentPatchSchema,
  environmentSchema,
  withHdriSun,
} from "../src/shared/scene-environment.ts";
import { prepareHdriMaps, prepareHdriOffThread } from "../src/renderer/hdri-prepare.ts";
import { createSceneHistory } from "../src/renderer/scene-history.ts";
import {
  sunRadiusForSoftness,
  traceEnvironmentData,
} from "../src/renderer/viewport-trace-environment.ts";
import { pixelAngles, tinyHdr } from "./hdri-fixture.ts";

let directory: string;
let previous: string | undefined;

beforeEach(() => {
  previous = process.env.CATKIT_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-hdri-"));
  process.env.CATKIT_DATA_DIR = directory;
});

afterEach(() => {
  if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

function writeFixture(name = "meadow.hdr", options?: Parameters<typeof tinyHdr>[0]) {
  const file = path.join(directory, name);
  fs.writeFileSync(file, tinyHdr(options));
  return file;
}

const luminance = (data: Float32Array, pixel: number) =>
  0.2126 * data[pixel * 4]! + 0.7152 * data[pixel * 4 + 1]! + 0.0722 * data[pixel * 4 + 2]!;

test("a Radiance file decodes bottom row first, so row 0 looks straight down", () => {
  const image = decodeHdri(tinyHdr({ sun: null }));
  assert.equal(image.width, 64);
  assert.equal(image.height, 32);
  // The fixture's ground is dark and its sky blue.
  assert.ok(image.data[2]! < 0.2);
  assert.ok(image.data[31 * 64 * 4 + 2]! > 0.9);
  assert.throws(() => decodeHdri(new TextEncoder().encode("not an hdri")), /\.hdr or OpenEXR/);
});

test("the renderer's HDRI maps are the prepared map in half float plus the tracer's copy", async () => {
  const bytes = tinyHdr();
  const prepared = prepareHdri(decodeHdri(bytes));
  const maps = prepareHdriMaps(bytes);
  assert.equal(maps.width, prepared.width);
  assert.equal(maps.height, prepared.height);
  assert.equal(maps.half.length, prepared.data.length);
  for (let index = 0; index < prepared.data.length; index++)
    assert.equal(maps.half[index], THREE.DataUtils.toHalfFloat(prepared.data[index]!));
  assert.deepEqual(maps.trace, fitHdri(prepared, 2048));
  // Node has no Worker, so the off-thread path runs inline with the same result.
  assert.equal(typeof Worker, "undefined");
  assert.deepEqual(await prepareHdriOffThread(bytes), maps);
  await assert.rejects(prepareHdriOffThread(new TextEncoder().encode("nope")), /\.hdr or OpenEXR/);
});

test("the HDRI's sun is found, clipped out of the map and measured", () => {
  const image = decodeHdri(tinyHdr());
  const prepared = prepareHdri(image);
  const expected = pixelAngles(40, 24);
  assert.ok(prepared.sun);
  assert.ok(Math.abs(prepared.sun.azimuth - expected.azimuth) < 0.2);
  assert.ok(Math.abs(prepared.sun.elevation - expected.elevation) < 0.2);
  // The sun's tint, as the scene's sRGB sun colour: linear 1, 0.9, 0.7.
  assert.equal(prepared.sun.color, "#fff3da");
  // The sun pixel keeps only the threshold's brightness: 24 times the median sky.
  const sun = 24 * 64 + 40;
  const levels = Array.from({ length: 64 * 32 }, (_, pixel) => luminance(prepared.data, pixel));
  const median = levels.toSorted((a, b) => a - b)[levels.length / 2]!;
  assert.ok(Math.abs(luminance(prepared.data, sun) - 24 * median) < 0.05 * median);
  // Sky and sun together light an upward-facing surface as CatKit's default lighting does.
  let upward = 0;
  for (let y = 0; y < prepared.height; y++) {
    const cosine = Math.cos((1 - (y + 0.5) / 32) * Math.PI);
    if (cosine <= 0) continue;
    const area = ((2 * Math.PI) / 64) * (Math.PI / 32) * Math.sin((1 - (y + 0.5) / 32) * Math.PI);
    for (let x = 0; x < prepared.width; x++)
      upward += luminance(prepared.data, y * 64 + x) * area * cosine;
  }
  upward += prepared.sun.intensity * Math.sin((prepared.sun.elevation * Math.PI) / 180);
  assert.ok(Math.abs(upward - defaultUpIrradiance) < 0.02, `${upward}`);
  // Its energy becomes the sun's strength, in the same scaled units.
  const pixelArea = ((2 * Math.PI) / 64) * (Math.PI / 32) * Math.sin((1 - 24.5 / 32) * Math.PI);
  const excess = (0.2126 + 0.7152 * 0.9 + 0.0722 * 0.7) * 5000 * pixelArea * prepared.scale;
  assert.ok(Math.abs(prepared.sun.intensity - excess) / excess < 0.02);
});

test("an overcast HDRI has no sun and is only scaled", () => {
  const prepared = prepareHdri(decodeHdri(tinyHdr({ sun: null })));
  assert.equal(prepared.sun, undefined);
  assert.ok(prepared.scale > 0);
});

/** A 64×32 map: `sky` above the horizon, `ground` below, as RGBA rows bottom first. */
function flatMap(sky: number, ground: number) {
  const data = new Float32Array(64 * 32 * 4);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 64; x++) {
      const index = (y * 64 + x) * 4;
      data.fill(y >= 16 ? sky : ground, index, index + 3);
      data[index + 3] = 1;
    }
  return { width: 64, height: 32, data };
}

test("a map with a black sky is scaled by its whole sphere, not a millionfold", () => {
  const prepared = prepareHdri(flatMap(1e-6, 0.3));
  assert.ok(prepared.scale < 100, `${prepared.scale}`);
  // A quarter of the sphere's light stands in for the dark sky's.
  let sphere = 0;
  for (let y = 0; y < 32; y++)
    sphere +=
      64 *
      (y >= 16 ? 1e-6 : 0.3) *
      ((2 * Math.PI) / 64) *
      (Math.PI / 32) *
      Math.sin((1 - (y + 0.5) / 32) * Math.PI);
  assert.ok(Math.abs(prepared.scale - defaultUpIrradiance / (sphere / 16)) / prepared.scale < 1e-3);
  // An all-black map is left alone.
  assert.equal(prepareHdri(flatMap(0, 0)).scale, 1);
});

test("huge EXR values stay finite after scaling", () => {
  const image = flatMap(0.5, 0.2);
  image.data.fill(3e38, (5 * 64 + 10) * 4, (5 * 64 + 10) * 4 + 3);
  const prepared = prepareHdri(image);
  assert.ok(prepared.data.every((value) => Number.isFinite(value) && value <= 65000));
});

test("a bright spot below the horizon is not the sun", () => {
  // A street lamp or a reflection on water: brighter than anything in the sky.
  const image = flatMap(0.6, 0.2);
  const lamp = (8 * 64 + 20) * 4;
  image.data.fill(5000, lamp, lamp + 3);
  const prepared = prepareHdri(image);
  assert.equal(prepared.sun, undefined);
  // It stays in the map, only scaled, for the path tracer to sample.
  // The recorded scale has four significant digits.
  assert.ok(Math.abs(prepared.data[lamp]! / (5000 * prepared.scale) - 1) < 1e-3);
});

test("large maps are averaged down to fit", () => {
  const image = { width: 8, height: 4, data: new Float32Array(8 * 4 * 4).fill(1) };
  const small = fitHdri(image, 4);
  assert.equal(small.width, 4);
  assert.equal(small.height, 2);
  assert.deepEqual(Array.from(small.data.subarray(0, 4)), [1, 1, 1, 1]);
});

test("turning the HDRI turns the matched sun the same way, wrapping at ±180", () => {
  const sun = { azimuth: 170, elevation: 2, color: "#fff0e0", intensity: 12 };
  assert.deepEqual(hdriSunSettings(sun, 30, 0.5), {
    sunAzimuth: -160,
    sunElevation: 5,
    sunColor: "#fff0e0",
    sunIntensity: 6,
  });
  assert.equal(hdriSunSettings(sun, 0, 1).sunIntensity, 8);
});

test("the path tracer's sky turns the map as the raster's environmentRotation does", () => {
  // One bright column-strip pixel in an otherwise black map, at a known azimuth.
  const width = 64;
  const height = 32;
  const image = { width, height, data: new Float32Array(width * height * 4) };
  const source = 16 * width + 8;
  image.data[source * 4] = 1;
  const rotation = 90;
  const data = traceEnvironmentData(
    {
      hdri: { key: "test", image, rotation, intensity: 2 },
      sky: new THREE.Color(),
      ground: new THREE.Color(),
      ambientIntensity: 0,
      sunColor: new THREE.Color(),
      sunIntensity: 0,
      sunDirection: new THREE.Vector3(0, 1, 0),
      sunRadius: sunRadiusForSoftness(1),
    },
    width,
    height,
  );
  let brightest = 0;
  for (let pixel = 1; pixel < width * height; pixel++)
    if (data[pixel * 4]! > data[brightest * 4]!) brightest = pixel;
  assert.equal(data[brightest * 4], 2);
  const before = pixelAngles(source % width, Math.floor(source / width));
  const after = pixelAngles(brightest % width, Math.floor(brightest / width));
  // Same convention as hdriSunSettings: azimuth + rotation.
  const turned = ((before.azimuth + rotation + 540) % 360) - 180;
  assert.ok(Math.abs(after.azimuth - turned) < 1e-6, `${after.azimuth} vs ${turned}`);
  // And it matches three's Euler rotation of the direction, as environmentRotation applies it.
  const direction = new THREE.Vector3(...hdriDirection(8, 16, width, height)).applyEuler(
    new THREE.Euler(0, THREE.MathUtils.degToRad(rotation), 0),
  );
  const found = new THREE.Vector3(...hdriDirection(brightest % width, 16, width, height));
  assert.ok(direction.distanceTo(found) < 1e-6);
});

const scene: PlaygroundScene = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Lit",
  objects: [],
  background: "sky",
  lighting: "studio",
  ground: "plain",
  camera: [4, 3, 5],
};

test("saved scenes without an HDRI still parse; bad HDRI settings don't", () => {
  for (const environment of [{}, { sunAzimuth: 40, clouds: 0.3 }])
    assert.equal(environmentSchema.safeParse(environment).success, true);
  assert.equal(
    environmentSchema.safeParse({
      hdri: { path: "environments/meadow-1a2b3c4d.hdr", rotation: 90, intensity: 1.5 },
    }).success,
    true,
  );
  for (const hdri of [
    { path: "/home/robin/meadow.hdr" },
    { path: "environments/../pack.json" },
    { path: "environments/meadow.png" },
    { path: "environments/meadow-1a2b3c4d.hdr", surprise: true },
  ])
    assert.equal(environmentSchema.safeParse({ hdri }).success, false, JSON.stringify(hdri));
  // A rotation past a turn is the angle it comes round to.
  const turned = { path: "environments/meadow-1a2b3c4d.hdr", rotation: 400 };
  assert.equal(environmentSchema.parse({ hdri: turned }).hdri?.rotation, 40);
  assert.equal(environmentPatchSchema.safeParse({ hdri: null }).success, true);
  assert.equal(environmentPatchSchema.safeParse({ hdri: { rotation: 30 } }).success, true);
});

test("HDRI edits merge, null removes it, and a reset removes it with the rest", () => {
  const lit = applySceneSettings(scene, {
    environment: { hdri: { path: "environments/meadow-1a2b3c4d.hdr" }, exposure: 1.2 },
  });
  assert.deepEqual(lit.environment, {
    hdri: { path: "environments/meadow-1a2b3c4d.hdr" },
    exposure: 1.2,
  });
  const turned = applySceneSettings(lit, { environment: { hdri: { rotation: 45 } } });
  assert.deepEqual(turned.environment?.hdri, {
    path: "environments/meadow-1a2b3c4d.hdr",
    rotation: 45,
  });
  // A preset leaves the HDRI; it is a separate choice from the generated moods.
  const preset = structuredClone(turned);
  applySceneEnvironment(preset, { lighting: "dusk" });
  assert.equal(preset.environment?.hdri?.rotation, 45);
  assert.deepEqual(applySceneSettings(turned, { environment: { hdri: null } }).environment, {
    exposure: 1.2,
  });
  const reset = structuredClone(turned);
  applySceneEnvironment(reset, { environment: null });
  assert.equal(reset.environment, undefined);
  assert.throws(
    () => applySceneSettings(scene, { environment: { hdri: { rotation: 10 } } }),
    /hdri\.path is required/,
  );
});

test("a new HDRI moves the sun to its own, and turning it turns the sun", () => {
  const hdris = [
    {
      path: "environments/meadow-1a2b3c4d.hdr",
      previewPath: "environments/meadow-1a2b3c4d.png",
      name: "Meadow",
      bytes: 1,
      width: 64,
      height: 32,
      scale: 1,
      sun: { azimuth: 100, elevation: 30, color: "#ffeedd", intensity: 3 },
      createdAt: "",
    },
  ];
  const chosen = withHdriSun(scene, { hdri: { path: hdris[0]!.path, rotation: 20 } }, hdris);
  assert.deepEqual(
    { ...chosen, hdri: undefined },
    {
      sunAzimuth: 120,
      sunElevation: 30,
      sunColor: "#ffeedd",
      sunIntensity: 3,
      hdri: undefined,
    },
  );
  const lit = applySceneSettings(scene, { environment: chosen });
  assert.equal(
    withHdriSun(lit, { hdri: { rotation: -40 } }, hdris).sunAzimuth,
    60,
    "turning by -60° moves the sun from 120° to 60°",
  );
  // Strength scales the sun with the sky: they were calibrated together.
  const stronger = withHdriSun(lit, { hdri: { intensity: 1.5 } }, hdris);
  assert.equal(stronger.sunIntensity, 4.5);
  assert.equal(stronger.sunAzimuth, undefined);
  const dimmed = applySceneSettings(lit, { environment: { hdri: { intensity: 0 } } });
  assert.equal(withHdriSun(dimmed, { hdri: { intensity: 2 } }, hdris).sunIntensity, 6);
  assert.equal(
    withHdriSun(lit, { hdri: { intensity: 1.5 }, sunIntensity: 1 }, hdris).sunIntensity,
    1,
  );
  // The sun given in the same edit wins, and a map without a sun leaves it alone.
  assert.equal(
    withHdriSun(scene, { hdri: { path: hdris[0]!.path }, sunAzimuth: 5 }, hdris).sunAzimuth,
    5,
  );
  assert.equal(
    withHdriSun(scene, { hdri: { path: "environments/grey-00000000.exr" } }, hdris).sunAzimuth,
    undefined,
  );
});

test("importing copies the HDRI into the pack once, with its sun, preview and provenance", () => {
  const pack = createPack("HDRI import");
  const file = writeFixture();
  const first = importHdri(pack.id, file);
  assert.match(first.hdri.path, /^environments\/meadow-[0-9a-f]{8}\.hdr$/);
  assert.equal(first.hdri.width, 64);
  assert.ok(first.hdri.sun);
  assert.deepEqual(readAssetBytes(pack.id, first.hdri.path), fs.readFileSync(file));
  const png = readAssetBytes(pack.id, first.hdri.previewPath);
  assert.deepEqual([...png.subarray(1, 4)], [80, 78, 71]);
  // The same file again is the same entry; provenance it lacked is added.
  const again = importHdri(pack.id, file, {
    provenance: { author: "Greg Zaal", license: "CC0", sourceUrl: "https://polyhaven.com/a/x" },
  });
  assert.equal(again.hdri.path, first.hdri.path);
  assert.equal(getPack(pack.id).hdris?.length, 1);
  assert.equal(getPack(pack.id).hdris?.[0]?.provenance?.license, "CC0");
  // Too large, or not an HDRI at all.
  const large = path.join(directory, "huge.exr");
  fs.writeFileSync(large, "");
  fs.truncateSync(large, maxHdriBytes + 1);
  assert.throws(() => importHdri(pack.id, large), /64 MB or smaller; this one is 65 MB/);
  const text = path.join(directory, "notes.hdr");
  fs.writeFileSync(text, "hello");
  assert.throws(() => importHdri(pack.id, text), /\.hdr or OpenEXR/);
});

test("a scene can only point at an HDRI the pack has", () => {
  const pack = createPack("HDRI scenes");
  const current = getPack(pack.id).scenes[0]!;
  assert.throws(
    () =>
      setScene(pack.id, {
        ...current,
        environment: { hdri: { path: "environments/missing-00000000.hdr" } },
      }),
    /no HDRI environments\/missing-00000000\.hdr/,
  );
});

test("the agent lights a scene with a downloaded HDRI, matching the sun", () => {
  const pack = createPack("Agent HDRI");
  const sceneId = getPack(pack.id).scenes[0]!.id;
  const file = writeFixture("kloofendal.hdr");
  const run = (input: Record<string, unknown>) =>
    arrange.execute!(arrangementSchema.parse({ packId: pack.id, sceneId, ...input }), {} as never);
  run({
    hdriFile: {
      path: file,
      name: "Kloofendal",
      provenance: { license: "CC0", sourceUrl: "https://polyhaven.com/a/kloofendal" },
    },
    environment: { hdri: { rotation: 30, background: false } },
  });
  const saved = getPack(pack.id);
  const hdri = saved.hdris![0]!;
  assert.equal(hdri.name, "Kloofendal");
  assert.equal(hdri.provenance?.license, "CC0");
  const environment = saved.scenes[0]!.environment!;
  assert.deepEqual(environment.hdri, { path: hdri.path, rotation: 30, background: false });
  assert.equal(environment.sunAzimuth, hdriSunSettings(hdri.sun!, 30).sunAzimuth);
  // Turning it later turns the sun; null removes it and keeps the sun where it is.
  run({ environment: { hdri: { rotation: 60 } } });
  const turned = getPack(pack.id).scenes[0]!.environment!;
  assert.equal(Number((turned.sunAzimuth! - environment.sunAzimuth!).toFixed(1)), 30);
  // Strength scales the sun with the map.
  run({ environment: { hdri: { intensity: 0.5 } } });
  assert.equal(
    getPack(pack.id).scenes[0]!.environment!.sunIntensity,
    Number((turned.sunIntensity! * 0.5).toFixed(2)),
  );
  run({ environment: { hdri: null } });
  const cleared = getPack(pack.id).scenes[0]!.environment!;
  assert.equal(cleared.hdri, undefined);
  assert.equal(cleared.sunAzimuth, turned.sunAzimuth);
  // Importing and resetting the environment at once would leave the HDRI unused.
  assert.throws(
    () => run({ hdriFile: { path: writeFixture("other.hdr") }, environment: null }),
    /can't come with environment: null/,
  );
  assert.throws(
    () => run({ environment: { hdri: { path: "environments/nothing-00000000.hdr" } } }),
    /no HDRI/,
  );
});

test("a batch that fails keeps no HDRI it imported", () => {
  const pack = createPack("Failed batch");
  const sceneId = getPack(pack.id).scenes[0]!.id;
  const file = writeFixture("dusk.hdr");
  assert.throws(
    () =>
      arrange.execute!(
        arrangementSchema.parse({
          packId: pack.id,
          sceneId,
          hdriFile: { path: file },
          removals: ["00000000-0000-4000-8000-0000000000aa"],
        }),
        {} as never,
      ),
    /Unknown scene object/,
  );
  assert.equal(getPack(pack.id).hdris, undefined);
  assert.deepEqual(fs.readdirSync(path.join(directory, "packs", pack.id, "environments")), []);
  // An HDRI the pack already had stays.
  const { hdri } = importHdri(pack.id, file);
  assert.throws(() =>
    arrange.execute!(
      arrangementSchema.parse({
        packId: pack.id,
        sceneId,
        hdriFile: { path: file },
        removals: ["00000000-0000-4000-8000-0000000000aa"],
      }),
      {} as never,
    ),
  );
  assert.equal(getPack(pack.id).hdris?.[0]?.path, hdri.path);
  // One a scene uses can't be removed.
  const scene = getPack(pack.id).scenes[0]!;
  setScene(pack.id, { ...scene, environment: { hdri: { path: hdri.path } } });
  assert.throws(() => removeHdri(pack.id, hdri.path), /is lit by this HDRI/);
});

test("undo after removing the HDRI it would restore fails once, then history carries on", async () => {
  const pack = createPack("HDRI undo");
  const sceneId = getPack(pack.id).scenes[0]!.id;
  const first = path.join(directory, "a.hdr");
  const second = path.join(directory, "b.hdr");
  fs.writeFileSync(first, tinyHdr());
  fs.writeFileSync(second, tinyHdr({ sun: null }));
  const a = importHdri(pack.id, first).hdri;
  const b = importHdri(pack.id, second).hdri;
  const scene = () => getPack(pack.id).scenes.find((item) => item.id === sceneId)!;
  const history = createSceneHistory(
    async () => scene(),
    // As the Scene view saves: only over the scene the history read.
    async (expected, next) => void replaceScene(pack.id, expected, next),
    () => {},
  );
  await history.edit((current) => ({ ...current, environment: { hdri: { path: a.path } } }));
  await history.edit((current) => ({ ...current, environment: { hdri: { path: b.path } } }));
  removeHdri(pack.id, a.path);
  // Undoing to A can't be saved; undo history clears rather than failing every later undo.
  await assert.rejects(history.undo(), /history was cleared.*no HDRI/);
  await history.undo();
  assert.equal(scene().environment?.hdri?.path, b.path);
  await history.edit((current) => ({
    ...current,
    environment: { hdri: { path: b.path, rotation: 20 } },
  }));
  await history.undo();
  assert.equal(scene().environment?.hdri?.rotation, undefined);
});

test("a malformed asset.json beside the file is ignored, not trusted", () => {
  const pack = createPack("Odd records");
  const folder = path.join(directory, "cache", "hdris", "odd", "1k");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "odd_1k.hdr");
  fs.writeFileSync(file, tinyHdr());
  const record = {
    id: "odd",
    name: "Odd",
    type: "hdris",
    url: "https://polyhaven.com/a/odd",
    authors: ["Someone"],
    license: "CC0-1.0",
    resolution: "1k",
    path: file,
  };
  for (const broken of [
    { authors: "Someone" },
    { authors: [1] },
    { url: "https://example.com/a/odd" },
    { url: "javascript:alert(1)" },
    { path: "/elsewhere/other_1k.hdr" },
  ]) {
    fs.writeFileSync(path.join(folder, "asset.json"), JSON.stringify({ ...record, ...broken }));
    const { hdri } = importHdri(pack.id, file);
    assert.equal(hdri.polyhaven, undefined, JSON.stringify(broken));
    assert.equal(hdri.provenance, undefined, JSON.stringify(broken));
    removeHdri(pack.id, hdri.path);
  }
  fs.writeFileSync(path.join(folder, "asset.json"), JSON.stringify(record));
  const { hdri } = importHdri(pack.id, file);
  assert.equal(hdri.polyhaven?.id, "odd");
  assert.deepEqual(hdri.provenance, {
    author: "Someone",
    license: "CC0-1.0",
    sourceUrl: "https://polyhaven.com/a/odd",
  });
});
