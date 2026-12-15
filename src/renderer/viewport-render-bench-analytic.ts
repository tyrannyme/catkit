import * as THREE from "three/webgpu";
import type { Pack, PlaygroundScene } from "@shared/pack.ts";
import type { PlaygroundCamera } from "@shared/playground-agent.ts";
import { sunRadiusForSoftness } from "./viewport-trace-environment.ts";
import type { TraceBench } from "./viewport-path-tracing.ts";

/**
 * Scenes with known answers for the render bench (`render-bench --analytic`), built in
 * memory and never saved: a point light in a closed diffuse sphere, a diffuse sphere in a
 * uniform sky (a furnace), a plate's sun shadow on a ground under the generated sky and
 * under an HDRI, and the sun through a clear glass pane. Each tracer's linear image is measured against the value physics
 * gives, so a change to any tracer can be checked in under a minute of GPU.
 */

/** The map of the HDRI case: Poly Haven's Kloofendal 43d Clear (Pure Sky), in any pack. */
const HDRI_NAME = "kloofendal-43d-clear-pure-sky";

export type AnalyticRow = {
  quantity: string;
  expected: number;
  measured: number;
  /** One standard error of `measured`: half the difference of two seeds, or the pixels' spread. */
  error: number;
  /** Allowed bias besides noise: tessellation, pixel size, the sky texture's pixels. */
  tolerance: number;
  note?: string;
};

type Environment = NonNullable<PlaygroundScene["environment"]>;
/** A linear image: rgba, rows top down. */
type Linear = { width: number; height: number; data: Float32Array };

type Run = { name: string; bench: TraceBench; environment?: Environment };

type AnalyticCase = {
  why: string;
  environment: Environment;
  pose: PlaygroundCamera;
  size: [number, number];
  samples: number;
  /** What the case adds to the world. */
  build(): THREE.Object3D[];
  runs: Run[];
  /** Hide the stage's floor, so only the case's own surfaces are traced. */
  noFloor: true;
  measure(
    images: Record<string, Linear[]>,
    ground: (pixel: number) => [number, number],
  ): AnalyticRow[];
};

/** Lambertian: no specular layer in any renderer (F0 = 0 from ior 1; the library's specular off). */
function lambert(albedo: number, side: THREE.Side = THREE.FrontSide) {
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(albedo, albedo, albedo),
    roughness: 1,
    metalness: 0,
    ior: 1,
    specularIntensity: 0,
    side,
  });
}

const luminance = (data: Float32Array, pixel: number) =>
  0.2126 * data[pixel * 4]! + 0.7152 * data[pixel * 4 + 1]! + 0.0722 * data[pixel * 4 + 2]!;

/** Mean luminance over `pixels`, and its standard error from their spread. */
function mean(image: Linear, pixels: number[]) {
  let sum = 0;
  let squares = 0;
  for (const pixel of pixels) {
    const value = luminance(image.data, pixel);
    sum += value;
    squares += value * value;
  }
  const average = sum / pixels.length;
  const variance = Math.max(0, squares / pixels.length - average * average);
  return { value: average, error: Math.sqrt(variance / pixels.length) };
}

/** The two seeds' mean, with the larger of their half difference and the pixels' error. */
function seeds(images: Linear[], pixels: number[]) {
  const each = images.map((image) => mean(image, pixels));
  const value = each.reduce((sum, item) => sum + item.value, 0) / each.length;
  const spread = each.length > 1 ? Math.abs(each[0]!.value - each[1]!.value) / 2 : 0;
  const pixelError = Math.max(...each.map((item) => item.error)) / Math.sqrt(each.length);
  return { value, error: Math.max(spread, pixelError) };
}

const everyPixel = (image: Linear) =>
  Array.from({ length: image.width * image.height }, (_, i) => i);

/** Pixels whose 3×3 neighbourhood is fully covered: the object's inside, away from its outline. */
function covered(image: Linear) {
  const pixels: number[] = [];
  const { width, height, data } = image;
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      let inside = true;
      for (let dy = -1; dy <= 1 && inside; dy++)
        for (let dx = -1; dx <= 1; dx++)
          if (data[((y + dy) * width + x + dx) * 4 + 3]! < 0.999) inside = false;
      if (inside) pixels.push(y * width + x);
    }
  return pixels;
}

/** A ratio of two measured values and its error, the errors taken as independent. */
const ratio = (a: { value: number; error: number }, b: { value: number; error: number }) => {
  const value = a.value / b.value;
  return { value, error: value * Math.hypot(a.error / a.value, b.error / b.value) };
};

/**
 * A point light of intensity I (candela, as three.js and the library take it: irradiance
 * I/d² at distance d, decay 2) at the centre of a closed sphere of radius R and albedo ρ.
 * Direct irradiance on the wall is E = I/R², the wall's radiance ρE/π; a point inside a
 * closed surface of uniform radiance L receives πL, so each bounce multiplies by ρ:
 * L(N vertices) = ρE/π · (1 − ρᴺ)/(1 − ρ). The 192×96 sphere's faces lie at least
 * cos(1.33°) = 0.99973 of R from the centre, so E is high by under 0.06 %.
 */
function sphereCase(
  albedo: number,
  side: THREE.Side = THREE.DoubleSide,
  /** A brighter light outside the sphere, which must add nothing: an occluded light sample. */
  outside = false,
): AnalyticCase {
  const radius = 1;
  const intensity = 1;
  const centre = new THREE.Vector3(0, 50, 0);
  const limit = 48;
  const expected = (vertices: number) =>
    ((albedo * intensity) / (radius * radius) / Math.PI) *
    ((1 - albedo ** vertices) / (1 - albedo));
  return {
    why: `point light in a closed sphere, albedo ${albedo}, ${side === THREE.BackSide ? "back faces" : "double sided"}${outside ? ", a light outside it" : ""}`,
    environment: { ambientIntensity: 0, sunIntensity: 0 },
    pose: {
      position: [0, 50, 0.3],
      target: [0, 50, -1],
      projection: "perspective",
      fov: 60,
    },
    size: [320, 180],
    samples: 256,
    noFloor: true,
    build() {
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(radius, 192, 96),
        lambert(albedo, side),
      );
      sphere.position.copy(centre);
      const light = new THREE.PointLight(0xffffff, intensity, 0, 2);
      light.position.copy(centre);
      if (!outside) return [sphere, light];
      const occluded = new THREE.PointLight(0xffffff, 4 * intensity, 0, 2);
      occluded.position.set(centre.x, centre.y, centre.z + 2.5);
      return [sphere, light, occluded];
    },
    runs: [
      { name: "b1", bench: { bounces: 1 } },
      { name: "b2", bench: { bounces: 2 } },
      { name: "b3", bench: { bounces: 3 } },
      { name: `b${limit}`, bench: { bounces: limit } },
    ],
    measure(images) {
      const pixels = everyPixel(images.b1![0]!);
      const one = seeds(images.b1!, pixels);
      const two = seeds(images.b2!, pixels);
      const three = seeds(images.b3!, pixels);
      const all = seeds(images[`b${limit}`]!, pixels);
      const growth = ratio(two, one);
      return [
        {
          quantity: "L direct ×π/ρE",
          expected: 1,
          ...scaled(one, Math.PI / albedo),
          tolerance: 0.001,
        },
        { quantity: "L(2)/L(1)", expected: 1 + albedo, ...rename(growth), tolerance: 0.001 },
        {
          quantity: "L(3)/L(2)",
          expected: (1 + albedo + albedo ** 2) / (1 + albedo),
          ...rename(ratio(three, two)),
          tolerance: 0.001,
        },
        {
          quantity: `L(${limit}) ×π(1−ρ)/ρE`,
          expected: 1 - albedo ** limit,
          ...scaled(all, (Math.PI * (1 - albedo)) / albedo),
          tolerance: 0.001,
        },
        { quantity: "L(2)", expected: expected(2), ...rename(two), tolerance: 0.001 * expected(2) },
      ];
    },
  };
}

const scaled = (item: { value: number; error: number }, factor: number) => ({
  measured: item.value * factor,
  error: item.error * factor,
});

/**
 * A convex diffuse sphere of albedo ρ under a sky of radiance 1 everywhere (the ambient
 * fill at intensity π, white on both sides, no sun, no floor). Every point sees only sky
 * over its hemisphere, so its radiance is ρ exactly, 1 for ρ = 1, once the path can
 * reach the sky after the surface (2 vertices). With 1 vertex only the light sample's
 * MIS share of the sky is counted, unless a tracer gives the last vertex's light sample
 * full weight.
 */
function furnaceCase(albedo: number): AnalyticCase {
  return {
    why: `diffuse sphere in a uniform sky of radiance 1, albedo ${albedo}`,
    environment: {
      ambientIntensity: Math.PI,
      ambientSkyColor: "#ffffff",
      ambientGroundColor: "#ffffff",
      sunIntensity: 0,
    },
    pose: { position: [0, 50, 4], target: [0, 50, 0], projection: "perspective", fov: 36 },
    size: [320, 180],
    samples: 256,
    noFloor: true,
    build() {
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 192, 96), lambert(albedo));
      sphere.position.set(0, 50, 0);
      return [sphere];
    },
    runs: [
      { name: "b1", bench: { bounces: 1 } },
      { name: "b2", bench: { bounces: 2 } },
      { name: "b8", bench: { bounces: 8 } },
    ],
    measure(images) {
      const pixels = covered(images.b2![0]!);
      return ["b1", "b2", "b8"].map((name) => ({
        quantity: `L ${name.replace("b", "")} vertices`,
        expected: albedo,
        ...rename(seeds(images[name]!, pixels)),
        tolerance: 0.002,
        ...(name === "b1"
          ? { note: "1 vertex: the sky's BSDF-sampled share is never traced" }
          : {}),
      }));
    },
  };
}

const rename = (item: { value: number; error: number }) => ({
  measured: item.value,
  error: item.error,
});

/**
 * A square plate of side s at height h over a diffuse ground (albedo ρ), lit by the sun at
 * azimuth a, elevation e, strength I (irradiance facing the sun), angular radius α, two
 * vertices (the ground cannot light itself, so only direct light), seen straight down. In the open the ground's radiance is
 * ρ I sin e / π (the tracers' disc gives (1 + cos α)/2 of that: 0.3 % less at softness 4). The light the plate takes away is its shadow: of area s² (a horizontal
 * plate's shadow is its own square, moved), centred h / tan e from the plate, away from the
 * sun, and spread by the sun's disc projected on the ground, an ellipse of semi-axes
 * α h / sin² e along the sun's azimuth and α h / sin e across it, which adds a²/4 to the
 * square's s²/12 variance along each. The umbra is black. With an HDRI the sky lights the
 * ground too, so the sun's share is the image less one with the sun at strength 0.
 */
function sunCase(hdri: boolean): AnalyticCase {
  const side = 0.6;
  const height = 1;
  const albedo = 0.5;
  const softness = 4;
  // The map's sun (azimuth 53.8°, elevation 42.9°, 3.24, #fff8ef), turned 40° and at
  // strength 0.7 as "Match sun to HDRI" sets it (`hdriSunSettings`).
  const rotation = 40;
  const strength = 0.7;
  const sun = hdri
    ? { azimuth: 53.8 + rotation, elevation: 42.9, intensity: 2.27, color: "#fff8ef" }
    : { azimuth: 60, elevation: 45, intensity: 3, color: "#ffffff" };
  const environment: Environment = {
    sunAzimuth: sun.azimuth,
    sunElevation: sun.elevation,
    sunIntensity: sun.intensity,
    sunColor: sun.color,
    shadowSoftness: softness,
    ...(hdri
      ? {
          ambientIntensity: 0.9,
          hdri: {
            path: HDRI_NAME, // runAnalytic puts in the file the host pack holds.
            rotation,
            intensity: strength,
            background: true,
            blur: 0,
          },
        }
      : { ambientIntensity: 0 }),
  };
  const azimuth = THREE.MathUtils.degToRad(sun.azimuth);
  const elevation = THREE.MathUtils.degToRad(sun.elevation);
  const alpha = sunRadiusForSoftness(softness);
  const sunColor = new THREE.Color(sun.color);
  const sunLuminance = 0.2126 * sunColor.r + 0.7152 * sunColor.g + 0.0722 * sunColor.b;
  const open = (albedo * sun.intensity * Math.sin(elevation) * sunLuminance) / Math.PI;
  // Away from the sun along the ground, and across.
  const along = [-Math.sin(azimuth), -Math.cos(azimuth)];
  const across = [Math.cos(azimuth), -Math.sin(azimuth)];
  const offset = height / Math.tan(elevation);
  const alongAxis = (alpha * height) / Math.sin(elevation) ** 2;
  const acrossAxis = (alpha * height) / Math.sin(elevation);
  const window = side / 2 + alongAxis + 0.25;
  return {
    why: hdri
      ? `plate's sun shadow under an HDRI, rotation ${rotation}°, strength ${strength}`
      : "plate's sun shadow under the generated sky, no fill",
    environment,
    pose: {
      position: [0, 20, 0.001],
      target: [0, 0, 0],
      projection: "orthographic",
      fov: 36,
      viewHeight: 4,
    },
    size: [640, 368],
    samples: 128,
    noFloor: true,
    build() {
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), lambert(albedo));
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      const plate = new THREE.Mesh(
        new THREE.PlaneGeometry(side, side),
        lambert(albedo, THREE.DoubleSide),
      );
      plate.rotation.x = -Math.PI / 2;
      plate.position.y = height;
      plate.castShadow = true;
      return [ground, plate];
    },
    // Two vertices, so the sky is counted in full in both images: with one, only the light
    // sample's MIS share of it is, and the sun disc in the library's sky changes that share.
    // The ground can't light itself, and the plate's underside never sees the sun.
    runs: [
      { name: "sun", bench: { bounces: 2 } },
      ...(hdri
        ? [{ name: "sky", bench: { bounces: 2 }, environment: { ...environment, sunIntensity: 0 } }]
        : []),
    ],
    measure(images, ground) {
      const first = images.sun![0]!;
      const count = first.width * first.height;
      // The sun's share of each seed's image.
      const sunOnly = images.sun!.map((image, index) => {
        const sky = images.sky?.[index];
        const data = new Float32Array(count);
        for (let pixel = 0; pixel < count; pixel++)
          data[pixel] = luminance(image.data, pixel) - (sky ? luminance(sky.data, pixel) : 0);
        return data;
      });
      const positions = Array.from({ length: count }, (_, pixel) => ground(pixel));
      const plateFree = (pixel: number) => {
        const [x, z] = positions[pixel]!;
        return Math.abs(x) > side / 2 + 0.02 || Math.abs(z) > side / 2 + 0.02;
      };
      const far = (pixel: number) => Math.hypot(...positions[pixel]!) > 2.2;
      const rows: AnalyticRow[] = [];
      const openPixels = [...Array(count).keys()].filter(far);
      const centre = [along[0]! * offset, along[1]! * offset];
      const near = (pixel: number) => {
        const [x, z] = positions[pixel]!;
        const du = (x - centre[0]!) * along[0]! + (z - centre[1]!) * along[1]!;
        const dv = (x - centre[0]!) * across[0]! + (z - centre[1]!) * across[1]!;
        return Math.abs(du) < window && Math.abs(dv) < window;
      };
      const shadowPixels = [...Array(count).keys()].filter(
        (pixel) => plateFree(pixel) && near(pixel),
      );
      const step = Math.hypot(
        positions[1]![0] - positions[0]![0],
        positions[1]![1] - positions[0]![1],
      );
      const pixelArea = step * step;
      const each = sunOnly.map((data) => {
        let level = 0;
        for (const pixel of openPixels) level += data[pixel]!;
        level /= openPixels.length;
        let area = 0;
        let sx = 0;
        let sz = 0;
        let darkest = Infinity;
        for (const pixel of shadowPixels) {
          const missing = 1 - data[pixel]! / level;
          const [x, z] = positions[pixel]!;
          area += missing;
          sx += missing * x;
          sz += missing * z;
        }
        const cx = sx / area;
        const cz = sz / area;
        let uu = 0;
        let vv = 0;
        for (const pixel of shadowPixels) {
          const missing = 1 - data[pixel]! / level;
          const [x, z] = positions[pixel]!;
          const du = (x - cx) * along[0]! + (z - cz) * along[1]!;
          const dv = (x - cx) * across[0]! + (z - cz) * across[1]!;
          uu += missing * du * du;
          vv += missing * dv * dv;
        }
        // The umbra's middle: the square's centre, over a ring of pixels.
        let umbra = 0;
        let umbraCount = 0;
        for (const pixel of shadowPixels) {
          const [x, z] = positions[pixel]!;
          if (Math.hypot(x - centre[0]!, z - centre[1]!) < 0.04) {
            umbra += data[pixel]!;
            umbraCount++;
          }
        }
        darkest = umbra / Math.max(1, umbraCount) / level;
        return {
          level,
          area: area * pixelArea,
          along: (cx * along[0]! + cz * along[1]!) / 1,
          across: cx * across[0]! + cz * across[1]!,
          azimuth: THREE.MathUtils.radToDeg(Math.atan2(-cx, -cz)),
          varAlong: uu / area,
          varAcross: vv / area,
          umbra: darkest,
        };
      });
      const pair = (key: keyof (typeof each)[number]) => {
        const values = each.map((item) => item[key]);
        const value = values.reduce((sum, item) => sum + item, 0) / values.length;
        return {
          measured: value,
          error: values.length > 1 ? Math.abs(values[0]! - values[1]!) / 2 : 0,
        };
      };
      const pixel = step;
      rows.push(
        {
          quantity: "open ground radiance",
          expected: open,
          ...pair("level"),
          tolerance: 0.01 * open,
        },
        {
          quantity: "shadow area (m²)",
          expected: side * side,
          ...pair("area"),
          tolerance: 0.02 * side * side,
        },
        {
          quantity: "shadow offset from the sun (m)",
          expected: offset,
          ...pair("along"),
          tolerance: pixel,
        },
        { quantity: "shadow offset across (m)", expected: 0, ...pair("across"), tolerance: pixel },
        {
          quantity: "shadow centroid azimuth (°)",
          expected: sun.azimuth > 180 ? sun.azimuth - 360 : sun.azimuth,
          ...pair("azimuth"),
          tolerance: THREE.MathUtils.radToDeg(pixel / offset),
        },
        {
          quantity: "penumbra variance along, sun part (m²)",
          expected: alongAxis ** 2 / 4,
          ...subtract(pair("varAlong"), (side * side) / 12),
          tolerance: 2 * pixel * pixel,
        },
        {
          quantity: "penumbra variance across, sun part (m²)",
          expected: acrossAxis ** 2 / 4,
          ...subtract(pair("varAcross"), (side * side) / 12),
          tolerance: 2 * pixel * pixel,
        },
        { quantity: "umbra / open", expected: 0, ...pair("umbra"), tolerance: 0.01 },
      );
      if (images.sky) {
        // Where the sky's own shadow falls: a map sun left in the sky moves it toward its azimuth.
        let sx = 0;
        let sz = 0;
        let total = 0;
        const sky = images.sky[0]!;
        let level = 0;
        for (const p of openPixels) level += luminance(sky.data, p);
        level /= openPixels.length;
        for (let p = 0; p < count; p++) {
          if (!plateFree(p)) continue;
          const [x, z] = positions[p]!;
          if (Math.hypot(x, z) > 2.2) continue;
          const missing = Math.max(0, 1 - luminance(sky.data, p) / level);
          sx += missing * x;
          sz += missing * z;
          total += missing;
        }
        rows.push({
          quantity: "sky-only shadow azimuth (°), for reference",
          expected: NaN,
          measured: THREE.MathUtils.radToDeg(Math.atan2(-sx, -sz)),
          error: 0,
          tolerance: 0,
          note: `sky-only open radiance ${level.toFixed(4)}, shadow ${(total * pixelArea).toFixed(3)} m²`,
        });
      }
      return rows;
    },
  };
}

/**
 * The plate of `sunCase` made of clear glass (thin walled, ior 1.5, roughness 0), which
 * casts no shadow in the tracers: the sun's light samples reach the ground through it in
 * full. So where its shadow would fall the ground is as bright as in the open, or, as
 * physics has it, a little less: two surfaces of ior 1.5 pass about 92 % at these angles.
 * A path that also finds the sun by bouncing off the ground and through the pane counts
 * that light a second time, near twice the open radiance. Unclamped, as references are.
 */
function glassCase(): AnalyticCase {
  const side = 0.6;
  const height = 1;
  const albedo = 0.5;
  const softness = 2;
  const sun = { azimuth: 60, elevation: 45, intensity: 3 };
  const azimuth = THREE.MathUtils.degToRad(sun.azimuth);
  const elevation = THREE.MathUtils.degToRad(sun.elevation);
  const alpha = sunRadiusForSoftness(softness);
  const along = [-Math.sin(azimuth), -Math.cos(azimuth)];
  const across = [Math.cos(azimuth), -Math.sin(azimuth)];
  const offset = height / Math.tan(elevation);
  const centre = [along[0]! * offset, along[1]! * offset];
  // Where the whole disc is seen through the pane: its shadow shrunk by the penumbra.
  const coreAlong = side / 2 - (alpha * height) / Math.sin(elevation) ** 2 - 0.02;
  const coreAcross = side / 2 - (alpha * height) / Math.sin(elevation) - 0.02;
  return {
    why: "clear glass pane over a diffuse ground in the sun: the light through it, counted once",
    environment: {
      sunAzimuth: sun.azimuth,
      sunElevation: sun.elevation,
      sunIntensity: sun.intensity,
      sunColor: "#ffffff",
      shadowSoftness: softness,
      ambientIntensity: 0,
    },
    pose: {
      position: [0, 20, 0.001],
      target: [0, 0, 0],
      projection: "orthographic",
      fov: 36,
      viewHeight: 4,
    },
    size: [640, 368],
    samples: 128,
    noFloor: true,
    build() {
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), lambert(albedo));
      ground.rotation.x = -Math.PI / 2;
      const pane = new THREE.Mesh(
        new THREE.PlaneGeometry(side, side),
        new THREE.MeshPhysicalMaterial({
          color: 0xffffff,
          roughness: 0,
          metalness: 0,
          transmission: 1,
          ior: 1.5,
          side: THREE.DoubleSide,
        }),
      );
      pane.rotation.x = -Math.PI / 2;
      pane.position.y = height;
      return [ground, pane];
    },
    // Enough vertices for ground → pane → sky: the path that could count the sun twice.
    runs: [{ name: "sun", bench: { bounces: 4 } }],
    measure(images, ground) {
      const first = images.sun![0]!;
      const count = first.width * first.height;
      const positions = Array.from({ length: count }, (_, pixel) => ground(pixel));
      const open = [...Array(count).keys()].filter((pixel) => {
        const [x, z] = positions[pixel]!;
        return Math.hypot(x, z) > 2.2;
      });
      const core = [...Array(count).keys()].filter((pixel) => {
        const [x, z] = positions[pixel]!;
        const du = (x - centre[0]!) * along[0]! + (z - centre[1]!) * along[1]!;
        const dv = (x - centre[0]!) * across[0]! + (z - centre[1]!) * across[1]!;
        return Math.abs(du) < coreAlong && Math.abs(dv) < coreAcross;
      });
      const through = ratio(seeds(images.sun!, core), seeds(images.sun!, open));
      return [
        {
          quantity: "ground lit through the pane / open ground",
          expected: 1,
          ...rename(through),
          tolerance: 0.1,
          note: "1 with shadowless glass, about 0.92 physically; near 2 counts the sun twice",
        },
      ];
    },
  };
}

const subtract = (item: { measured: number; error: number }, amount: number) => ({
  measured: item.measured - amount,
  error: item.error,
});

export const analyticCases: Record<string, AnalyticCase> = {
  "analytic-sphere-0.5": sphereCase(0.5),
  "analytic-sphere-0.8": sphereCase(0.8),
  "analytic-sphere-0.5-back": sphereCase(0.5, THREE.BackSide),
  "analytic-sphere-occluded": sphereCase(0.5, THREE.DoubleSide, true),
  "analytic-furnace-0.5": furnaceCase(0.5),
  "analytic-furnace-1": furnaceCase(1),
  "analytic-sun-sky": sunCase(false),
  "analytic-sun-hdri": sunCase(true),
  "analytic-sun-glass": glassCase(),
};

/** What the bench hook lends a synthetic scene. */
export type AnalyticHost = {
  /** Every pack; the synthetic scenes borrow one to show in, and write nothing. */
  readPacks(): Promise<Pack[]>;
  show(pack: Pack, scene: PlaygroundScene): Promise<void>;
  roots: Set<THREE.Object3D>;
  world: THREE.Scene;
  stage(): THREE.Object3D[];
  /** A traced capture's linear image at the case's size and pose, and the camera as it was. */
  trace(
    pose: PlaygroundCamera,
    size: [number, number],
    bench: TraceBench,
  ): Promise<{ image: Linear; camera: THREE.Camera }>;
  /** The raster frame, as shown (sRGB bytes), at the case's size and pose. */
  raster(
    pose: PlaygroundCamera,
    size: [number, number],
  ): Promise<{ pixels: Uint8ClampedArray; camera: THREE.Camera }>;
};

const srgbToLinear = (value: number) =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;

/** A linear image as an 8-bit preview, scaled so its mean shows mid grey. */
function preview(image: Linear): Uint8ClampedArray {
  const count = image.width * image.height;
  let sum = 0;
  for (let pixel = 0; pixel < count; pixel++) sum += luminance(image.data, pixel);
  const scale = 0.2 / Math.max(1e-6, sum / count);
  const out = new Uint8ClampedArray(count * 4);
  for (let pixel = 0; pixel < count; pixel++) {
    for (let channel = 0; channel < 3; channel++) {
      const value = Math.max(0, image.data[pixel * 4 + channel]! * scale);
      const encoded = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
      out[pixel * 4 + channel] = Math.round(Math.min(1, encoded) * 255);
    }
    out[pixel * 4 + 3] = 255;
  }
  return out;
}

/**
 * Renders a case with one renderer — "wavefront" or "megakernel" (the library's backends),
 * "live" (with the live trace on) or "raster" (shadow shape only) — two seeds per run, and
 * measures it. Puts the world back afterwards.
 */
export async function runAnalytic(
  host: AnalyticHost,
  id: string,
  renderer: string,
  options: { samples?: number } = {},
): Promise<{
  why: string;
  rows: AnalyticRow[];
  images: Record<string, Uint8ClampedArray>;
  size: [number, number];
}> {
  const item = analyticCases[id];
  if (!item)
    throw new Error(`No analytic case ${id}; there are ${Object.keys(analyticCases).join(", ")}.`);
  const packs = await host.readPacks();
  const map = (candidate: Pack) =>
    candidate.hdris?.find((hdri) => hdri.path.startsWith(`environments/${HDRI_NAME}-`))?.path;
  const pack = item.environment.hdri ? packs.find(map) : packs[0];
  if (!pack)
    throw new Error(
      item.environment.hdri
        ? `${id} needs a pack with Poly Haven's ${HDRI_NAME} HDRI. Import it under Lighting ▸ HDRI.`
        : "The analytic cases need a pack to show in. Create one first.",
    );
  const base = pack.scenes[0]!;
  const scene = (environment: Environment): PlaygroundScene => {
    const {
      terrain: _terrain,
      water: _water,
      particles: _particles,
      postprocessing: _postprocessing,
      ...rest
    } = base as PlaygroundScene & Record<string, unknown>;
    return {
      ...(rest as PlaygroundScene),
      id: `analytic-${id}`,
      name: id,
      objects: [],
      lights: [],
      ground: "plain",
      environment: {
        exposure: 1,
        fogDensity: 0,
        ...environment,
        ...(environment.hdri ? { hdri: { ...environment.hdri, path: map(pack)! } } : {}),
      },
    };
  };
  const added = item.build();
  const hidden = item.noFloor
    ? host.stage().filter((object) => object.visible && (object as THREE.Mesh).isMesh)
    : [];
  const images: Record<string, Uint8ClampedArray> = {};
  try {
    await host.show({ ...pack, scenes: [scene(item.environment)] }, scene(item.environment));
    for (const object of hidden) object.visible = false;
    for (const object of added) {
      if (object instanceof THREE.Light) host.world.add(object);
      else {
        host.world.add(object);
        host.roots.add(object);
      }
      object.updateMatrixWorld(true);
    }
    if (renderer === "raster") {
      if (!id.startsWith("analytic-sun"))
        return { why: item.why, rows: [], images, size: item.size };
      const { pixels, camera } = await host.raster(item.pose, item.size);
      images.raster = pixels;
      const [width, height] = item.size;
      // Display values back to linear: tone mapping is monotonic, so the shadow's place holds.
      const data = new Float32Array(width * height * 4);
      for (let index = 0; index < pixels.length; index++)
        data[index] = (index & 3) === 3 ? 1 : srgbToLinear(pixels[index]! / 255);
      const ground = groundOf(camera, width, height);
      const rows = item
        .measure({ sun: [{ width, height, data }] }, ground)
        // Tone mapping bends how much light is missing, so only the shadow's direction holds.
        .filter(
          (row) => /azimuth|across \(m\)/.test(row.quantity) && !row.quantity.startsWith("sky"),
        )
        .map((row) => ({ ...row, note: "raster, from the tone-mapped image" }));
      return { why: item.why, rows, images, size: item.size };
    }
    const linear: Record<string, Linear[]> = {};
    let ground: ((pixel: number) => [number, number]) | null = null;
    for (const run of item.runs) {
      if (run.environment)
        await host.show({ ...pack, scenes: [scene(run.environment)] }, scene(run.environment));
      linear[run.name] = [];
      for (const seed of [0, 1 << 16]) {
        const { image, camera } = await host.trace(item.pose, item.size, {
          samples: options.samples ?? item.samples,
          budgetMs: 50_000,
          seed,
          clampIndirect: 0,
          denoise: false,
          ...(renderer === "megakernel" ? { megakernel: true } : {}),
          ...run.bench,
        });
        ground ??= groundOf(camera, image.width, image.height);
        linear[run.name]!.push(image);
      }
      images[run.name] = preview(linear[run.name]![0]!);
    }
    return { why: item.why, rows: item.measure(linear, ground!), images, size: item.size };
  } finally {
    for (const object of added) {
      host.world.remove(object);
      host.roots.delete(object);
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        (object.material as THREE.Material).dispose();
      }
    }
    for (const object of hidden) object.visible = true;
  }
}

/** Where each pixel's ray (rows top down) meets the ground plane y = 0, as (x, z). */
function groundOf(camera: THREE.Camera, width: number, height: number) {
  camera.updateMatrixWorld();
  const near = new THREE.Vector3();
  const far = new THREE.Vector3();
  return (pixel: number): [number, number] => {
    const x = ((pixel % width) + 0.5) / width;
    const y = (Math.floor(pixel / width) + 0.5) / height;
    near.set(x * 2 - 1, 1 - y * 2, -1).unproject(camera);
    far.set(x * 2 - 1, 1 - y * 2, 1).unproject(camera);
    far.sub(near);
    const t = -near.y / far.y;
    return [near.x + far.x * t, near.z + far.z * t];
  };
}
