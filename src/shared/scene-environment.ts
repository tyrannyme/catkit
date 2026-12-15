import type { SceneLight } from "./scene-lights.ts";
import { z } from "zod";
import type { ScenePostprocessing } from "./scene-postprocessing.ts";
import type { SceneParticleEmitter } from "./scene-particles.ts";
import type { PackHdri, PlaygroundScene } from "./pack.ts";
import { hdriPathPattern, hdriSunSettings } from "./hdri.ts";
import { vector2 } from "./schema-json.ts";

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a six-digit hex color, such as #87a66b.");

/** Any number of degrees as the same direction within half a turn: 235 is -125. */
const wrapDegrees = (angle: number) =>
  angle < -180 || angle > 180 ? ((((angle + 180) % 360) + 360) % 360) - 180 : angle;

export const hdriSchema = z
  .object({
    path: z.string().regex(hdriPathPattern, "Use an HDRI from the pack's environments folder."),
    rotation: z
      .number()
      .finite()
      .overwrite(wrapDegrees)
      .min(-180)
      .max(180)
      .optional()
      .describe("Degrees around Y; more than half a turn wraps. Grows the way sunAzimuth does."),
    intensity: z
      .number()
      .finite()
      .min(0)
      .max(4)
      .optional()
      .describe("Its light, backdrop and sun, 1 by default; scales sunIntensity with it."),
    background: z
      .boolean()
      .optional()
      .describe("Show it behind the scene; false keeps the generated sky."),
    blur: z
      .number()
      .finite()
      .min(0)
      .max(1)
      .optional()
      .describe("Blurs the visible backdrop only, 0 by default."),
    modelView: z.boolean().optional().describe("Also light the Model view; off by default."),
  })
  .strict();

export const environmentSchema = z
  .object({
    backgroundColor: color.optional(),
    groundColor: color.optional(),
    skyTopColor: color.optional(),
    skyHorizonColor: color.optional(),
    fogColor: color.optional(),
    fogDensity: z.number().finite().min(0).max(0.12).optional(),
    sunColor: color.optional(),
    ambientSkyColor: color.optional(),
    ambientGroundColor: color.optional(),
    shadowSoftness: z.number().finite().min(0).max(4).optional(),
    sunAzimuth: z
      .number()
      .finite()
      .overwrite(wrapDegrees)
      .min(-180)
      .max(180)
      .optional()
      .describe("Degrees around Y: 0 lights from +Z, 90 from +X. More than half a turn wraps."),
    sunElevation: z
      .number()
      .finite()
      .min(5)
      .max(90)
      .optional()
      .describe("Degrees above the ground."),
    sunIntensity: z.number().finite().min(0).max(8).optional(),
    ambientIntensity: z.number().finite().min(0).max(4).optional(),
    exposure: z.number().finite().min(0.25).max(3).optional(),
    clouds: z
      .number()
      .finite()
      .min(0)
      .max(1)
      .optional()
      .describe("Painted cloud cover, 0 for a clear sky. Clouds take the sun's tint."),
    cloudSeed: z.number().int().min(0).max(9999).optional(),
    stars: z
      .number()
      .finite()
      .min(0)
      .max(1)
      .optional()
      .describe("Stars and a faint galaxy band, for night skies."),
    hdri: hdriSchema
      .optional()
      .describe(
        "Light the scene with an HDRI environment map, with reflections and an optional backdrop. The sun stays: match it to the HDRI's.",
      ),
  })
  .strict();

/** An edit: `hdri` merges into the current one, and null removes it. */
export const environmentPatchSchema = environmentSchema.extend({
  hdri: hdriSchema
    .partial()
    .nullable()
    .optional()
    .describe(
      "Merges into the current HDRI; null removes it. A new path (environments/name-hash.hdr) needs nothing else.",
    ),
});

export const terrainSchema = z
  .object({
    shape: z.enum(["rectangle", "disc"]),
    width: z.number().finite().min(0.25).max(50),
    depth: z.number().finite().min(0.25).max(50),
    thickness: z.number().finite().min(0.05).max(5),
    center: vector2(z.number().finite().min(-100).max(100)),
    topColor: color,
    sideColor: color,
    hillHeight: z.number().finite().min(0).max(3).optional(),
    hillScale: z.number().finite().min(0.5).max(20).optional(),
    hillSeed: z.number().int().min(0).max(9999).optional(),
  })
  .strict();

export const waterSchema = z
  .object({
    shape: z.enum(["rectangle", "disc"]),
    width: z.number().finite().min(0.25).max(50),
    depth: z.number().finite().min(0.25).max(50),
    center: vector2(z.number().finite().min(-100).max(100)),
    level: z.number().finite().min(-2).max(3),
    color,
    opacity: z.number().finite().min(0.2).max(1),
  })
  .strict();

export type SceneEnvironment = z.infer<typeof environmentSchema>;
export type SceneHdri = z.infer<typeof hdriSchema>;
export type SceneEnvironmentPatch = z.infer<typeof environmentPatchSchema>;
export type SceneTerrain = z.infer<typeof terrainSchema>;
export type SceneWater = z.infer<typeof waterSchema>;

function smoothNoise(x: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const hash = (a: number, b: number) => {
    const value = Math.sin(a * 127.1 + b * 311.7 + seed * 74.7) * 43758.5453;
    return value - Math.floor(value);
  };
  const u = (x - xi) ** 2 * (3 - 2 * (x - xi));
  const v = (z - zi) ** 2 * (3 - 2 * (z - zi));
  const a = hash(xi, zi) * (1 - u) + hash(xi + 1, zi) * u;
  const b = hash(xi, zi + 1) * (1 - u) + hash(xi + 1, zi + 1) * u;
  return a * (1 - v) + b * v;
}

/** Continuous seed function sampled by the mesh vertices. */
export function terrainVertexHeight(
  terrain: SceneTerrain | undefined,
  x: number,
  z: number,
): number {
  if (!terrain?.hillHeight) return 0;
  const nx = (x - terrain.center[0]) / (terrain.width / 2);
  const nz = (z - terrain.center[1]) / (terrain.depth / 2);
  const edge = terrain.shape === "disc" ? Math.hypot(nx, nz) : Math.max(Math.abs(nx), Math.abs(nz));
  if (edge >= 1) return 0;
  const edgeBlend = Math.min(1, (1 - edge) * 5);
  const fade = edgeBlend * edgeBlend * (3 - 2 * edgeBlend);
  const scale = terrain.hillScale ?? 5;
  const seed = terrain.hillSeed ?? 0;
  const broad = smoothNoise(x / scale, z / scale, seed);
  const detail = smoothNoise((x / scale) * 2 + 13.7, (z / scale) * 2 - 7.1, seed);
  return terrain.hillHeight * fade * (0.72 * broad + 0.28 * detail);
}

/** Shared tessellation keeps object grounding on exactly the triangles we render. */
export const terrainResolution = (terrain: SceneTerrain, length: number) =>
  Math.min(192, Math.max(32, Math.ceil((length / (terrain.hillScale ?? 5)) * 20)));
export const terrainDiscRings = (terrain: SceneTerrain) =>
  Math.min(128, Math.max(48, terrainResolution(terrain, Math.max(terrain.width, terrain.depth))));
export const terrainDiscSegments = 128;

/** The surrounding studio floor stays just below the bottom of a finite terrain base. */
export function sceneFloorHeight(terrain: SceneTerrain | undefined): number {
  return -(terrain?.thickness ?? 0) - 0.02;
}

/** Ground contact includes the surrounding floor, not water, which is not a solid surface. */
export function groundSurfaceHeightAt(
  terrain: SceneTerrain | undefined,
  x: number,
  z: number,
): number {
  if (!terrain) return sceneFloorHeight(terrain);
  const nx = (x - terrain.center[0]) / (terrain.width / 2);
  const nz = (z - terrain.center[1]) / (terrain.depth / 2);
  let inside: boolean;
  if (terrain.shape === "rectangle") inside = Math.max(Math.abs(nx), Math.abs(nz)) <= 1;
  else {
    // Test the rendered polygon, including the tiny slivers outside its chords near the rim.
    const step = (Math.PI * 2) / terrainDiscSegments;
    const angle = (Math.atan2(nz, nx) + Math.PI * 2) % (Math.PI * 2);
    const normalAngle = (Math.floor(angle / step) + 0.5) * step;
    inside = nx * Math.cos(normalAngle) + nz * Math.sin(normalAngle) <= Math.cos(step / 2) + 1e-12;
  }
  return inside ? terrainHeightAt(terrain, x, z) : sceneFloorHeight(terrain);
}

/** The actual triangulated surface height. Outside the terrain footprint, Y=0. */
export function terrainHeightAt(terrain: SceneTerrain | undefined, x: number, z: number): number {
  if (!terrain?.hillHeight) return 0;
  const sample = (nx: number, nz: number) =>
    terrainVertexHeight(
      terrain,
      terrain.center[0] + (nx * terrain.width) / 2,
      terrain.center[1] + (nz * terrain.depth) / 2,
    );
  const nx = (x - terrain.center[0]) / (terrain.width / 2);
  const nz = (z - terrain.center[1]) / (terrain.depth / 2);
  if (terrain.shape === "rectangle") {
    if (Math.max(Math.abs(nx), Math.abs(nz)) >= 1) return 0;
    const width = terrainResolution(terrain, terrain.width);
    const depth = terrainResolution(terrain, terrain.depth);
    const gx = ((nx + 1) * width) / 2;
    const gz = ((nz + 1) * depth) / 2;
    const ix = Math.floor(gx),
      iz = Math.floor(gz);
    const u = gx - ix,
      v = gz - iz;
    const a = sample((2 * ix) / width - 1, (2 * iz) / depth - 1);
    const b = sample((2 * ix) / width - 1, (2 * (iz + 1)) / depth - 1);
    const c = sample((2 * (ix + 1)) / width - 1, (2 * (iz + 1)) / depth - 1);
    const d = sample((2 * (ix + 1)) / width - 1, (2 * iz) / depth - 1);
    return u + v <= 1
      ? a * (1 - u - v) + d * u + b * v
      : c * (u + v - 1) + d * (1 - v) + b * (1 - u);
  }
  if (Math.hypot(nx, nz) >= 1) return 0;
  if (nx === 0 && nz === 0) return sample(0, 0);
  const angle = (Math.atan2(nz, nx) + Math.PI * 2) % (Math.PI * 2);
  const step = (Math.PI * 2) / terrainDiscSegments;
  const sector = Math.floor(angle / step);
  const ax = Math.cos(sector * step),
    az = Math.sin(sector * step);
  const bx = Math.cos((sector + 1) * step),
    bz = Math.sin((sector + 1) * step);
  const determinant = ax * bz - az * bx;
  const rings = terrainDiscRings(terrain);
  const u = ((nx * bz - nz * bx) / determinant) * rings;
  const v = ((ax * nz - az * nx) / determinant) * rings;
  const ring = Math.min(rings, Math.max(1, Math.ceil(u + v)));
  if (u + v > rings) return 0;
  const point = (a: number, b: number) =>
    sample((ax * a + bx * b) / rings, (az * a + bz * b) / rings);
  if (ring === 1) return sample(0, 0) * (1 - u - v) + point(1, 0) * u + point(0, 1) * v;
  const previous = ring - 1;
  const innerA = point(previous, 0),
    innerB = point(0, previous);
  const outerA = point(ring, 0),
    outerB = point(0, ring);
  // The annulus quad splits along inner-B to outer-A, matching hillSurface's index order.
  if (u / ring + v / previous <= 1) {
    const weightB = v / previous;
    const weightOuter = u - previous * (1 - weightB);
    return innerA * (1 - weightB - weightOuter) + innerB * weightB + outerA * weightOuter;
  }
  const weightA = u / ring;
  const weightOuter = v - previous * (1 - weightA);
  return innerB * (1 - weightA - weightOuter) + outerA * weightA + outerB * weightOuter;
}

export type SceneSettingsPatch = Omit<
  Partial<PlaygroundScene>,
  "terrain" | "water" | "environment"
> & {
  environment?: SceneEnvironmentPatch;
  terrain?: SceneTerrain | null;
  water?: SceneWater | null;
};

/** Returns a copy of the scene with scene settings applied, as a saved edit would. */
export function applySceneSettings(
  scene: PlaygroundScene,
  patch: SceneSettingsPatch,
): PlaygroundScene {
  const { terrain: _terrain, water: _water, environment: _environment, ...rest } = patch;
  const next = { ...scene, ...rest };
  applySceneEnvironment(next, patch);
  return next;
}

/** Presets reset their corresponding overrides; explicit overrides in the same batch win. */
export function applySceneEnvironment(
  scene: PlaygroundScene,
  changes: {
    background?: PlaygroundScene["background"] | undefined;
    lighting?: PlaygroundScene["lighting"] | undefined;
    environment?: SceneEnvironmentPatch | null | undefined;
    terrain?: SceneTerrain | null | undefined;
    water?: SceneWater | null | undefined;
    postprocessing?: ScenePostprocessing | null | undefined;
    effects?: PlaygroundScene["effects"] | null;
    particles?: SceneParticleEmitter[] | null | undefined;
    lights?: SceneLight[] | null | undefined;
  },
) {
  const next = { ...scene.environment };
  if (changes.background !== undefined) {
    scene.background = changes.background;
    delete next.backgroundColor;
    delete next.groundColor;
    delete next.skyTopColor;
    delete next.skyHorizonColor;
    delete next.fogColor;
    delete next.fogDensity;
    delete next.clouds;
    delete next.cloudSeed;
    delete next.stars;
  }
  if (changes.lighting !== undefined) {
    scene.lighting = changes.lighting;
    delete next.sunAzimuth;
    delete next.sunElevation;
    delete next.sunIntensity;
    delete next.ambientIntensity;
    delete next.exposure;
    delete next.sunColor;
    delete next.ambientSkyColor;
    delete next.ambientGroundColor;
    delete next.shadowSoftness;
  }
  if (changes.environment === null) delete scene.environment;
  else {
    const { hdri, ...rest } = changes.environment ?? {};
    Object.assign(next, rest);
    if (hdri === null) delete next.hdri;
    else if (hdri) {
      const merged = { ...next.hdri, ...hdri };
      if (!merged.path) throw new Error("Choose an HDRI file: hdri.path is required.");
      next.hdri = hdriSchema.parse(merged);
    }
    if (Object.keys(next).length) scene.environment = next;
    else delete scene.environment;
  }
  if (changes.terrain === null) delete scene.terrain;
  else if (changes.terrain !== undefined) scene.terrain = changes.terrain;
  if (changes.postprocessing === null) delete scene.postprocessing;
  else if (changes.postprocessing !== undefined)
    scene.postprocessing = { ...scene.postprocessing, ...changes.postprocessing };
  if (changes.lights === null) delete scene.lights;
  else if (changes.lights !== undefined) scene.lights = changes.lights;
  if (changes.effects === null) delete scene.effects;
  else if (changes.effects !== undefined) scene.effects = changes.effects;
  if (changes.particles === null) delete scene.particles;
  else if (changes.particles !== undefined) scene.particles = changes.particles;
  if (changes.water === null) delete scene.water;
  else if (changes.water !== undefined) scene.water = changes.water;
}

const defaultSunAzimuth = (Math.atan2(-4, 6) * 180) / Math.PI;
const defaultSunIntensity = 2;
const sunKeys = ["sunAzimuth", "sunElevation", "sunColor", "sunIntensity"] as const;

/**
 * Keeps the scene's sun the HDRI's own, since CatKit took the sun out of the map and
 * calibrated the two together: a newly chosen HDRI moves the sun to its sun, turning
 * the HDRI turns the sun with it, and its strength scales the sun with the sky. Sun
 * settings in the same patch win; a map without a sun leaves the sun be.
 */
export function withHdriSun(
  scene: PlaygroundScene,
  patch: SceneEnvironmentPatch,
  hdris: readonly PackHdri[] = [],
): SceneEnvironmentPatch {
  const before = scene.environment?.hdri;
  if (!patch.hdri) return patch;
  const after = { ...before, ...patch.hdri };
  if (!after.path) return patch;
  if (after.path !== before?.path) {
    if (sunKeys.some((key) => patch[key] !== undefined)) return patch;
    const sun = hdris.find((item) => item.path === after.path)?.sun;
    return sun ? { ...hdriSunSettings(sun, after.rotation, after.intensity), ...patch } : patch;
  }
  const next = { ...patch };
  const turn = (after.rotation ?? 0) - (before.rotation ?? 0);
  if (turn && patch.sunAzimuth === undefined) {
    const azimuth = (scene.environment?.sunAzimuth ?? defaultSunAzimuth) + turn;
    next.sunAzimuth = Number(wrapDegrees(azimuth).toFixed(1));
  }
  const from = before.intensity ?? 1;
  const to = after.intensity ?? 1;
  if (from !== to && patch.sunIntensity === undefined) {
    // From zero there is no ratio to keep; the map's own sun gives the strength.
    const sun = hdris.find((item) => item.path === after.path)?.sun;
    const strength =
      from > 0
        ? ((scene.environment?.sunIntensity ?? defaultSunIntensity) * to) / from
        : sun
          ? sun.intensity * to
          : undefined;
    if (strength !== undefined) next.sunIntensity = Number(Math.min(8, strength).toFixed(2));
  }
  return next;
}

export function resolveEnvironment(scene: PlaygroundScene) {
  const overrides = scene.environment ?? {};
  const azimuth = ((overrides.sunAzimuth ?? (Math.atan2(-4, 6) * 180) / Math.PI) * Math.PI) / 180;
  const elevation =
    ((overrides.sunElevation ?? (Math.atan2(9, Math.hypot(4, 6)) * 180) / Math.PI) * Math.PI) / 180;
  const radius = Math.sqrt(133);
  return {
    background:
      overrides.backgroundColor ??
      (scene.background === "sky"
        ? "#dce9ec"
        : scene.background === "slate"
          ? "#303943"
          : "#f2efe6"),
    ground: overrides.groundColor ?? (scene.background === "slate" ? "#444f59" : "#e7e2d5"),
    sky: scene.lighting === "dusk" ? "#9fb4dc" : "#ffffff",
    bounce: scene.lighting === "warm" ? "#c5a982" : "#c3c4c7",
    sun: scene.lighting === "dusk" ? "#ffc39e" : "#ffffff",
    sunPosition: [
      radius * Math.cos(elevation) * Math.sin(azimuth),
      radius * Math.sin(elevation),
      radius * Math.cos(elevation) * Math.cos(azimuth),
    ] as [number, number, number],
    sunIntensity: overrides.sunIntensity ?? defaultSunIntensity,
    ambientIntensity: overrides.ambientIntensity ?? 1.3,
    exposure: overrides.exposure ?? 1,
    skyTop:
      overrides.skyTopColor ??
      overrides.backgroundColor ??
      (scene.background === "sky"
        ? "#85bad7"
        : scene.background === "slate"
          ? "#303943"
          : "#dedbd4"),
    skyHorizon:
      overrides.skyHorizonColor ??
      overrides.backgroundColor ??
      (scene.background === "sky"
        ? "#e8f3f2"
        : scene.background === "slate"
          ? "#66727e"
          : "#f2efe6"),
    showSkyGradient:
      overrides.skyTopColor !== undefined ||
      overrides.skyHorizonColor !== undefined ||
      Boolean(overrides.clouds) ||
      Boolean(overrides.stars),
    clouds: overrides.clouds ?? 0,
    cloudSeed: overrides.cloudSeed ?? 0,
    stars: overrides.stars ?? 0,
    fogColor:
      overrides.fogColor ??
      overrides.backgroundColor ??
      (scene.background === "sky"
        ? "#dce9ec"
        : scene.background === "slate"
          ? "#303943"
          : "#f2efe6"),
    fogDensity: overrides.fogDensity ?? 0,
    sunColor: overrides.sunColor ?? (scene.lighting === "dusk" ? "#ffc39e" : "#ffffff"),
    ambientSkyColor:
      overrides.ambientSkyColor ?? (scene.lighting === "dusk" ? "#9fb4dc" : "#ffffff"),
    ambientGroundColor:
      overrides.ambientGroundColor ?? (scene.lighting === "warm" ? "#c5a982" : "#c3c4c7"),
    shadowSoftness: overrides.shadowSoftness ?? 1,
  };
}
