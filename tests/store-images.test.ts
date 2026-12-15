import assert from "node:assert/strict";
import { test } from "node:test";
import type { PlaygroundScene } from "../src/shared/pack.ts";
import type { PlaygroundVector } from "../src/shared/playground-agent.ts";
import {
  encodeGif,
  gridCells,
  gridShot,
  pieceShot,
  spinScenes,
  stageScene,
  storeImagesFolderName,
  viewDirection,
} from "../src/shared/store-images.ts";

const close = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);

/** Where a world point lands in a camera's image, in pixels from the top left. */
function project(
  point: PlaygroundVector,
  camera: ReturnType<typeof pieceShot>["camera"],
  width: number,
  height: number,
): [number, number] {
  const forward = camera.target.map((value, axis) => value - camera.position[axis]!);
  const length = Math.hypot(...forward);
  const f = forward.map((value) => value / length) as PlaygroundVector;
  const right = [-f[2], 0, f[0]].map((value) => value / Math.hypot(f[0], f[2]));
  const up = [
    right[1]! * f[2] - right[2]! * f[1],
    right[2]! * f[0] - right[0]! * f[2],
    right[0]! * f[1] - right[1]! * f[0],
  ];
  const offset = point.map((value, axis) => value - camera.position[axis]!);
  const dot = (a: number[]) => a.reduce((sum, value, axis) => sum + value * offset[axis]!, 0);
  const halfHeight =
    camera.projection === "orthographic"
      ? camera.viewHeight! / 2
      : dot(f) * Math.tan((camera.fov * Math.PI) / 360);
  return [
    width / 2 + (dot(right) / halfHeight) * (height / 2),
    height / 2 - (dot(up) / halfHeight) * (height / 2),
  ];
}

const corners = (min: PlaygroundVector, max: PlaygroundVector): PlaygroundVector[] =>
  [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => [
    bits & 1 ? max[0] : min[0],
    bits & 2 ? max[1] : min[1],
    bits & 4 ? max[2] : min[2],
  ]);

test("the folder is named after the pack, like the store ZIP", () => {
  assert.equal(storeImagesFolderName("Willow Market"), "WillowMarket_itch");
  assert.equal(storeImagesFolderName("——"), "Pack_itch");
});

test("grid cells fill the image, closest to square, with a short last row centred", () => {
  const cells = gridCells(11, 1920, 1080);
  assert.equal(cells.length, 11);
  assert.deepEqual(cells[0], { x: 48, y: 48, width: 456, height: 328 });
  assert.deepEqual(
    cells.slice(8).map((cell) => cell.x),
    [276, 732, 1188],
  );
  for (const cell of cells) {
    assert.ok(cell.x >= 0 && cell.x + cell.width <= 1920);
    assert.ok(cell.y >= 0 && cell.y + cell.height <= 1080);
  }
  assert.deepEqual(gridCells(1, 1920, 1080), [{ x: 48, y: 48, width: 1824, height: 984 }]);
});

test("a piece rests on the floor, centred, and fills its square from the front right", () => {
  const box = { min: [-1, 0.5, -0.25], max: [3, 2.5, 0.25] } as {
    min: PlaygroundVector;
    max: PlaygroundVector;
  };
  const { object, camera } = pieceShot("model", box);
  // The longest side, 4 m, is scaled to 2.5 m; the bottom sits on the floor, centred.
  close(object.scale, 2.5 / 4);
  assert.deepEqual(
    object.position.map((value) => Number(value.toFixed(6))),
    [-0.625, -0.3125, 0],
  );
  // Seen from the front (+Z) and the right (+X), from above.
  assert.ok(camera.position[0] > 0 && camera.position[1] > 0 && camera.position[2] > 0);
  const placed = corners(
    box.min.map((value, axis) => value * object.scale + object.position[axis]!) as PlaygroundVector,
    box.max.map((value, axis) => value * object.scale + object.position[axis]!) as PlaygroundVector,
  ).map((point) => project(point, camera, 1080, 1080));
  const xs = placed.map(([x]) => x);
  const ys = placed.map(([, y]) => y);
  // Centred, and filling the frame less the margin on its tighter side.
  close((Math.min(...xs) + Math.max(...xs)) / 2, 540, 0.5);
  close((Math.min(...ys) + Math.max(...ys)) / 2, 540, 0.5);
  for (const value of [...xs, ...ys]) assert.ok(value > 0 && value < 1080);
  const fill = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  close(fill, 1080 / 1.2, 2);
});

test("the grid puts each piece in its cell, on one floor", () => {
  const boxes = [
    { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] },
    { min: [-0.2, 0, -0.2], max: [0.2, 3, 0.2] },
    { min: [-2, -0.1, -1], max: [2, 0.4, 1] },
  ] as Array<{ min: PlaygroundVector; max: PlaygroundVector }>;
  const { objects, camera } = gridShot(
    boxes.map((box, index) => ({ modelId: `model-${index}`, box })),
    1920,
    1080,
  );
  assert.equal(camera.projection, "orthographic");
  const cells = gridCells(3, 1920, 1080);
  for (const [index, object] of objects.entries()) {
    const box = boxes[index]!;
    const scaled = (corner: PlaygroundVector) =>
      corner.map(
        (value, axis) => value * object.scale + object.position[axis]!,
      ) as PlaygroundVector;
    const points = corners(box.min, box.max).map((corner) =>
      project(scaled(corner), camera, 1920, 1080),
    );
    const cell = cells[index]!;
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    close((Math.min(...xs) + Math.max(...xs)) / 2, cell.x + cell.width / 2, 0.01);
    close((Math.min(...ys) + Math.max(...ys)) / 2, cell.y + cell.height / 2, 0.01);
    assert.ok(Math.min(...xs) >= cell.x && Math.max(...xs) <= cell.x + cell.width);
    assert.ok(Math.min(...ys) >= cell.y && Math.max(...ys) <= cell.y + cell.height);
    // Resting on the floor, and inside the sun's ±15 m of shadow.
    close(scaled(box.min)[1], 0);
    assert.ok(Math.abs(object.position[0]) < 15 && Math.abs(object.position[2]) < 15);
  }
});

test("the stage is the scene the pieces stand in, from the camera given", () => {
  const { object, camera } = pieceShot("model", { min: [-1, 0, -1], max: [1, 1, 1] });
  const scene = stageScene([object], camera);
  assert.deepEqual(scene.objects, [object]);
  assert.deepEqual(scene.camera, camera.position);
  assert.deepEqual(scene.cameraTarget, camera.target);
  assert.equal(scene.ground, "plain");
  assert.equal(scene.postprocessing?.enabled, true);
});

test("the turn circles the saved target from further back and above, focus following", () => {
  const scene = {
    id: "scene",
    name: "Lane",
    objects: [],
    background: "sky",
    ground: "grid",
    lighting: "dusk",
    camera: [3, 1, 4],
    cameraTarget: [0, 1, 0],
    cameraFov: 40,
    postprocessing: { enabled: true, depthOfField: true, focusDistance: 5 },
  } satisfies PlaygroundScene;
  const frames = spinScenes(scene, 4);
  assert.equal(frames.length, 4);
  for (const frame of frames) {
    assert.equal(frame.ground, "plain");
    assert.equal(frame.cameraFov, 40);
    assert.deepEqual(frame.cameraTarget, [0, 1, 0]);
    const offset = frame.camera.map((value, axis) => value - frame.cameraTarget![axis]!);
    close(Math.hypot(...offset), 5 * 2.4);
    close(Math.asin(offset[1]! / Math.hypot(...offset)), (40 * Math.PI) / 180);
    // The saved camera was 5 m from its target and focused 5 m out; the turn is 7 m further.
    close(frame.postprocessing!.focusDistance!, 5 + 1.4 * 5);
  }
  // It opens on the saved camera's side and turns a quarter each frame here.
  const start = viewDirection((Math.atan2(3, 4) * 180) / Math.PI, 40);
  const first = frames[0]!.camera.map((value, axis) => value - [0, 1, 0][axis]!);
  first.forEach((value, axis) => close(value / 12, start[axis]!));
  const second = frames[1]!.camera;
  close(second[0] * 3 + second[2] * 4, 0, 1e-6);
});

test("the GIF loops on one palette, and drops colours to stay under the limit", () => {
  const frame = (shade: number) => new Uint8Array(8 * 6 * 4).fill(shade);
  const gif = encodeGif([frame(40), frame(200)], 8, 6);
  assert.equal(Buffer.from(gif.subarray(0, 6)).toString(), "GIF89a");
  assert.deepEqual([gif[6], gif[8]], [8, 6]);
  assert.ok(Buffer.from(gif).includes(Buffer.from("NETSCAPE2.0")));
  // Only the first frame carries a colour table: one global palette.
  assert.equal(gif[10]! & 0x80, 0x80);
  // Noise needs many colours; a limit that 256 colours break is met with fewer.
  const noise = () => Uint8Array.from({ length: 64 * 64 * 4 }, (_, index) => (index * 97) % 251);
  const full = encodeGif([noise()], 64, 64);
  const smaller = encodeGif([noise()], 64, 64, full.length - 1);
  assert.ok(smaller.length < full.length);
  assert.throws(() => encodeGif([noise()], 64, 64, 100), /over itch's 3 MB limit/);
  // When 64 colours aren't enough, every other frame is shown twice as long.
  // When fewer colours aren't enough, every other frame is shown twice as long. Each
  // frame starts with a graphic control block, which holds its delay.
  const delays = (bytes: Uint8Array) =>
    [...bytes.keys()]
      .filter((at) => bytes[at] === 0x21 && bytes[at + 1] === 0xf9 && bytes[at + 2] === 4)
      .map((at) => bytes[at + 4]! | (bytes[at + 5]! << 8));
  const turn = [noise(), noise(), noise(), noise()];
  let spin = encodeGif(turn, 64, 64);
  assert.deepEqual(delays(spin), [11, 11, 11, 11]);
  while (delays(spin).length === 4) spin = encodeGif(turn, 64, 64, spin.length - 1);
  assert.deepEqual(delays(spin), [22, 22]);
});
