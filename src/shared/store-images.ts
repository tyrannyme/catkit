import * as gifModule from "gifenc";
import { selectedRevision, type Pack, type PlaygroundScene, type SceneObject } from "./pack.ts";
import type { PlaygroundCamera, PlaygroundVector as Vector } from "./playground-agent.ts";
import type { Box } from "./scene-arrange.ts";
import { resolvePostprocessing } from "./scene-postprocessing.ts";
import { packFileStem, planStorePack, showcaseScene } from "./store-pack.ts";

// Node loads gifenc's CommonJS build, whose functions all sit on its default export;
// Vite loads its ES build, whose default export is only GIFEncoder.
const gifenc = gifModule.quantize ? (gifModule as typeof gifModule.default) : gifModule.default;

/** The images an itch.io page needs, at the sizes itch shows them. */
export const STORE_IMAGES = {
  cover: [630, 500],
  grid: [1920, 1080],
  spin: [630, 500],
  piece: 1080,
} as const;
/** One 4-second turn: GIF delays are in hundredths of a second, so 36 frames of 110 ms. */
export const SPIN_FRAMES = 36;
const FRAME_MS = 110;
/** itch rejects GIFs over 3 MB. */
export const ITCH_GIF_LIMIT = 3_000_000;
export const STORE_IMAGES_MANIFEST = "itch-images.json";

/** The manifest written beside the images: which image is which piece. */
export interface StoreImagesManifest {
  format: "catkit-itch-images";
  version: 1;
  pack: string;
  cover: "cover.png";
  grid: "grid.png";
  spin: "spin.gif";
  pieces: Array<{ name: string; image: string }>;
}

export interface StoreImagePiece {
  modelId: string;
  name: string;
  /** Where its image goes in the folder: its GLB path in the store ZIP, under `pieces/`. */
  image: string;
}

/** The folder's default name, e.g. `WillowMarket_itch`. */
export const storeImagesFolderName = (packName: string) => `${packFileStem(packName)}_itch`;

/**
 * What the images show, as a release ships it: every deliverable piece with a GLB at
 * its selected version, in pack order, and the showcase scene. Ready status and the
 * license don't matter to pictures; a scene that can't be shown does.
 */
export function planStoreImages(pack: Pack): {
  pieces: StoreImagePiece[];
  scene?: PlaygroundScene;
  problem?: string;
} {
  const plan = planStorePack(pack, { wip: true });
  const pieces = plan.pieces.map((piece) => {
    const glb = piece.files.find((file) => file.kind === "glb")!.path;
    return {
      modelId: piece.modelId,
      name: piece.name,
      image: `pieces/${glb.slice("GLB/".length, -".glb".length)}.png`,
    };
  });
  const shown = new Set(pieces.map((piece) => piece.modelId));
  // A piece with a GLB that the plan leaves out (its folder is unusable, or its path is
  // another piece's) would be missing from the images without a word.
  const issue =
    plan.issues.find((item) => item.area === "scene") ??
    // The reason it was left out is the last thing said about it.
    plan.issues.toReversed().find((item) => {
      const model = pack.models.find((candidate) => candidate.id === item.modelId);
      return item.area === "piece" && model && !shown.has(model.id) && selectedRevision(model);
    });
  const problem =
    issue?.message ?? (pieces.length ? undefined : "No deliverable piece has a GLB yet.");
  const scene = showcaseScene(pack);
  return { pieces, ...(scene ? { scene } : {}), ...(problem ? { problem } : {}) };
}

export function storeImagesManifest(
  packName: string,
  pieces: readonly StoreImagePiece[],
): StoreImagesManifest {
  return {
    format: "catkit-itch-images",
    version: 1,
    pack: packName,
    cover: "cover.png",
    grid: "grid.png",
    spin: "spin.gif",
    pieces: pieces.map(({ name, image }) => ({ name, image })),
  };
}

const add = (a: Vector, b: Vector): Vector => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vector, s: number): Vector => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (a: Vector) => scale(a, 1 / Math.hypot(...a));
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Unit vector from the target towards the camera: azimuth 0 is the front (+Z), 90 the right (+X). */
export function viewDirection(azimuth: number, elevation: number): Vector {
  const [a, e] = [radians(azimuth), radians(elevation)];
  return [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
}

/** The camera's right and up for a view along -direction, with Y up. */
function screenAxes(direction: Vector) {
  const right = normalize(cross(scale(direction, -1), [0, 1, 0]));
  return { right, up: cross(right, scale(direction, -1)) };
}

const corners = ({ min, max }: Box): Vector[] =>
  [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => [
    bits & 1 ? max[0] : min[0],
    bits & 2 ? max[1] : min[1],
    bits & 4 ? max[2] : min[2],
  ]);

/**
 * A perspective camera looking along -direction whose view the points fill, less
 * `margin` (1.2 leaves a sixth of each half free), with their silhouette centred.
 */
export function framePoints(
  points: readonly Vector[],
  direction: Vector,
  fov: number,
  aspect: number,
  margin: number,
): PlaygroundCamera {
  const { right, up } = screenAxes(direction);
  const tanY = Math.tan(radians(fov) / 2);
  const tanX = tanY * aspect;
  const low = [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis]!)));
  const high = [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis]!)));
  let centre = low.map((value, axis) => (value + high[axis]!) / 2) as Vector;
  let distance = 0;
  for (let round = 0; round < 4; round++) {
    const local = points.map((point) => {
      const offset = sub(point, centre);
      return [dot(offset, right), dot(offset, up), dot(offset, direction)] as const;
    });
    distance = Math.max(
      ...local.map(([x, y, depth]) =>
        Math.max(depth + (Math.abs(x) * margin) / tanX, depth + (Math.abs(y) * margin) / tanY),
      ),
    );
    // Centre the projected silhouette, then fit again from the new aim.
    const u = local.map(([x, , depth]) => x / (distance - depth));
    const v = local.map(([, y, depth]) => y / (distance - depth));
    const shift = add(
      scale(right, (Math.max(...u) + Math.min(...u)) / 2),
      scale(up, (Math.max(...v) + Math.min(...v)) / 2),
    );
    centre = add(centre, scale(shift, distance));
  }
  return {
    projection: "perspective",
    fov,
    position: add(centre, scale(direction, distance)),
    target: centre,
  };
}

/** Pieces are seen three-quarters from the front right, a little above, as on a shop shelf. */
const PIECE_VIEW = { azimuth: 35, elevation: 22, fov: 33, margin: 1.2 };
/**
 * Every piece is scaled so its longest side is this many metres, so contact shadows,
 * shadow softness and the sun's shadow map look the same on a flower and a house.
 */
const PIECE_SIZE = 2.5;

function pieceObject(id: string, modelId: string, box: Box, size: number): SceneObject {
  const extent = Math.max(...[0, 1, 2].map((axis) => box.max[axis]! - box.min[axis]!), 1e-3);
  const factor = size / extent;
  return {
    id,
    modelId,
    // Its footprint centred on the origin, resting on the floor.
    position: [
      (-(box.min[0] + box.max[0]) / 2) * factor,
      -box.min[1] * factor,
      (-(box.min[2] + box.max[2]) / 2) * factor,
    ],
    rotation: [0, 0, 0],
    scale: factor,
  };
}

const placed = (object: SceneObject, box: Box): Box => ({
  min: add(scale(box.min, object.scale), object.position),
  max: add(scale(box.max, object.scale), object.position),
});

/** One piece, in its own bounds `box`, framed square from the front right. */
export function pieceShot(
  modelId: string,
  box: Box,
): { object: SceneObject; camera: PlaygroundCamera } {
  const object = pieceObject("piece", modelId, box, PIECE_SIZE);
  const { azimuth, elevation, fov, margin } = PIECE_VIEW;
  return {
    object,
    camera: framePoints(
      corners(placed(object, box)),
      viewDirection(azimuth, elevation),
      fov,
      1,
      margin,
    ),
  };
}

const GRID_PADDING = 48;

export interface GridCell {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Cells that share the image evenly, in the column count whose cells are closest to
 * square. A last row with fewer pieces is centred.
 */
export function gridCells(count: number, width: number, height: number): GridCell[] {
  const inner = [width - 2 * GRID_PADDING, height - 2 * GRID_PADDING] as const;
  let best = { columns: 1, side: 0 };
  for (let columns = 1; columns <= count; columns++) {
    const side = Math.min(inner[0] / columns, inner[1] / Math.ceil(count / columns));
    if (side > best.side) best = { columns, side };
  }
  const { columns } = best;
  const cellWidth = Math.floor(inner[0] / columns);
  const cellHeight = Math.floor(inner[1] / Math.ceil(count / columns));
  return Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / columns);
    const inRow = Math.min(columns, count - row * columns);
    const left = Math.floor((width - inRow * cellWidth) / 2);
    return {
      x: left + (index % columns) * cellWidth,
      y: GRID_PADDING + row * cellHeight,
      width: cellWidth,
      height: cellHeight,
    };
  });
}

/** The grid looks down a little more than a piece, so rows don't hide each other's feet. */
const GRID_VIEW = { azimuth: 35, elevation: 30, margin: 1.2 };
/** How far the floor the grid sees reaches, in metres: inside the sun's ±15 m of shadow. */
const GRID_REACH = 24;

/**
 * Every piece on one floor, each scaled into its grid cell, seen by one orthographic
 * camera. A piece's place on the floor is worked out from where its cell is in the
 * image: across the image is across the floor, and up the image is further back.
 */
export function gridShot(
  pieces: ReadonlyArray<{ modelId: string; box: Box }>,
  width: number,
  height: number,
): { objects: SceneObject[]; camera: PlaygroundCamera } {
  const { azimuth, elevation, margin } = GRID_VIEW;
  const direction = viewDirection(azimuth, elevation);
  const { right, up } = screenAxes(direction);
  const [sin, cos] = [Math.sin(radians(elevation)), Math.cos(radians(elevation))];
  // Away from the camera along the floor.
  const back = normalize([-direction[0], 0, -direction[2]]);
  const metresPerPixel = GRID_REACH / Math.max(width, height / sin);
  const cells = gridCells(pieces.length, width, height);
  const objects = pieces.map(({ modelId, box }, index) => {
    const cell = cells[index]!;
    const screen = corners(box).map((corner) => [dot(corner, right), dot(corner, up)] as const);
    const [left, rightmost] = [
      Math.min(...screen.map(([x]) => x)),
      Math.max(...screen.map(([x]) => x)),
    ];
    const [bottom, top] = [
      Math.min(...screen.map(([, y]) => y)),
      Math.max(...screen.map(([, y]) => y)),
    ];
    const factor =
      Math.min(
        (cell.width * metresPerPixel) / Math.max(rightmost - left, 1e-6),
        (cell.height * metresPerPixel) / Math.max(top - bottom, 1e-6),
      ) / margin;
    // The cell's centre, in metres from the image's centre, with up positive.
    const x = (cell.x + cell.width / 2 - width / 2) * metresPerPixel;
    const y = (height / 2 - cell.y - cell.height / 2) * metresPerPixel;
    const lift = -box.min[1] * factor;
    const across = x - (factor * (left + rightmost)) / 2;
    const further = (y - (factor * (bottom + top)) / 2 - lift * cos) / sin;
    return {
      id: `piece-${index}`,
      modelId,
      position: add(add(scale(right, across), scale(back, further)), [0, lift, 0]),
      rotation: [0, 0, 0],
      scale: factor,
    } satisfies SceneObject;
  });
  return {
    objects,
    camera: {
      projection: "orthographic",
      fov: 36,
      // Far enough back that every piece is in front of the camera.
      position: scale(direction, 100),
      target: [0, 0, 0],
      viewHeight: height * metresPerPixel,
    },
  };
}

/** The scene with this camera as its saved one. */
export function withCamera(scene: PlaygroundScene, camera: PlaygroundCamera): PlaygroundScene {
  const { cameraViewHeight: _height, ...rest } = scene;
  return {
    ...rest,
    camera: camera.position,
    cameraTarget: camera.target,
    cameraProjection: camera.projection,
    cameraFov: camera.fov,
    ...(camera.viewHeight === undefined ? {} : { cameraViewHeight: camera.viewHeight }),
  };
}

/**
 * The studio the pieces stand in: a slate floor that fills the view, a warm key light
 * from the front left, a cool sky fill, and a vignette that darkens the corners.
 * Neutral enough for any style. Traced, it has soft contact shadows.
 */
export function stageScene(objects: SceneObject[], camera: PlaygroundCamera): PlaygroundScene {
  return withCamera(
    {
      id: "store-images-stage",
      name: "Store images",
      objects,
      background: "slate",
      ground: "plain",
      lighting: "studio",
      environment: {
        backgroundColor: "#303943",
        groundColor: "#566270",
        sunAzimuth: -38,
        sunElevation: 60,
        sunColor: "#fff5e6",
        sunIntensity: 2.4,
        ambientSkyColor: "#dfe8f2",
        ambientGroundColor: "#5c6670",
        ambientIntensity: 1.2,
        shadowSoftness: 1.5,
      },
      // The path tracer gives the contact shadows; screen-space AO only added halos here.
      postprocessing: { enabled: true, ambientOcclusion: 0, vignette: 0.45 },
      camera: camera.position,
    },
    camera,
  );
}

/**
 * The showcase scene as the store shows it: its saved camera, effects and lighting,
 * without the editing grid, which the shipped scene doesn't have either.
 */
export const coverScene = (scene: PlaygroundScene): PlaygroundScene => ({
  ...scene,
  ground: "plain",
});

const SPIN_PULLBACK = 2.4;
const SPIN_ELEVATION = 40;

/**
 * One turn around the saved camera's target, from 2.4 times further back and 40° up,
 * starting on the saved camera's side. Depth of field keeps its focus on what the
 * saved camera focused on.
 */
export function spinScenes(scene: PlaygroundScene, frames = SPIN_FRAMES): PlaygroundScene[] {
  const cover = coverScene(scene);
  const target = scene.cameraTarget ?? [0, 0.7, 0];
  const offset = sub(scene.camera, target);
  const reach = Math.hypot(...offset);
  const start = (Math.atan2(offset[0], offset[2]) * 180) / Math.PI;
  const effects = scene.postprocessing;
  const postprocessing = effects?.depthOfField
    ? {
        ...effects,
        focusDistance: Math.min(
          200,
          resolvePostprocessing(effects).focusDistance + (SPIN_PULLBACK - 1) * reach,
        ),
      }
    : effects;
  return Array.from({ length: frames }, (_, index) =>
    withCamera(
      { ...cover, ...(postprocessing ? { postprocessing } : {}) },
      {
        projection: scene.cameraProjection ?? "perspective",
        fov: scene.cameraFov ?? 36,
        target,
        position: add(
          target,
          scale(
            viewDirection(start + (360 * index) / frames, SPIN_ELEVATION),
            reach * SPIN_PULLBACK,
          ),
        ),
        ...(scene.cameraViewHeight === undefined
          ? {}
          : { viewHeight: scene.cameraViewHeight * SPIN_PULLBACK }),
      },
    ),
  );
}

/**
 * The turn as a looping GIF, from RGBA frames. One palette for every frame, so colours
 * don't flicker. A GIF over itch's limit is tried with fewer colours, then with every
 * other frame shown twice as long.
 */
export function encodeGif(
  frames: readonly Uint8Array[],
  width: number,
  height: number,
  limit = ITCH_GIF_LIMIT,
): Uint8Array {
  const all = new Uint8Array(frames.length * width * height * 4);
  frames.forEach((frame, index) => all.set(frame, index * width * height * 4));
  let bytes: Uint8Array = new Uint8Array();
  for (const [colours, step] of [
    [256, 1],
    [128, 1],
    [64, 1],
    [64, 2],
  ] as const) {
    const palette = gifenc.quantize(all, colours);
    const gif = gifenc.GIFEncoder();
    for (let index = 0; index < frames.length; index += step)
      gif.writeFrame(gifenc.applyPalette(frames[index]!, palette), width, height, {
        ...(index ? {} : { palette, repeat: 0 }),
        delay: FRAME_MS * step,
      });
    gif.finish();
    bytes = gif.bytes();
    if (bytes.length <= limit) return bytes;
  }
  throw new Error(
    `The spinning GIF is ${(bytes.length / 1e6).toFixed(1)} MB even with 64 colours and half its frames, over itch's 3 MB limit. A plainer sky or fewer particles in the showcase scene makes it smaller.`,
  );
}
