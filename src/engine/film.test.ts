import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { encodePng, imageSize } from "../../agent/lib/image-limits.ts";
import { testEngine } from "../../tests/fake-worker.ts";
import { getPack } from "../main/store.ts";
import type { PlaygroundInput } from "../shared/playground-agent.ts";
import type { FilmRequest, FilmResult } from "../shared/scene-shots.ts";
import type { Renderer } from "./renderer.ts";

const picture = (width: number, height: number) =>
  Buffer.from(encodePng(new Uint8Array(width * height * 4).fill(90), { width, height })).toString(
    "base64",
  );

/** A pack with a renderer that takes every film it is asked for, and returns no real one. */
function filming(t: TestContext) {
  const fake: { films: FilmRequest[]; result: Partial<FilmResult>; fails?: string } = {
    films: [],
    result: {},
  };
  const renderer: Renderer = {
    plain: false,
    async playground({ packId, ...input }: PlaygroundInput) {
      assert.ok("sceneId" in input && input.command.type === "shot");
      const { width, height, camera } = input.command;
      const base64 = picture(width, height);
      return { packId, sceneId: input.sceneId, camera, width, height, base64 };
    },
    turnaround: async () => new Uint8Array(),
    showcase: async () => new Uint8Array(),
    async film(request, _signal, onFrame) {
      if (fake.fails) throw new Error(fake.fails);
      fake.films.push(request);
      const { shot, format } = request;
      const { seconds, fps, loop } = shot.film;
      const frames = seconds * fps;
      onFrame?.(frames, frames);
      return {
        seconds,
        fps,
        frames,
        width: shot.width,
        height: shot.height,
        ...(loop && { seam: { changed: 0 } }),
        notes: [],
        sheet: picture(64, 32),
        ...fake.result,
        ...(format !== "sheet" && { bytes: Buffer.from(`a ${format}`) }),
      };
    },
    close: async () => undefined,
  };
  return { fake, ...testEngine(t, { renderer }) };
}

test("setting a shot's film shows it, and capturing the shot keeps the file in the pack", async (t) => {
  const { fake, ok, call, userData } = filming(t);
  const { packId } = await ok("create_pack", { name: "Yard" });
  const look = { position: [0, 2, 6], target: [0, 1, 0] };
  const film = { seconds: 4, loop: true, orbit: 360 };
  const set = (shot: object, more: object = {}) =>
    call("set_playground_camera", { packId, shot: { name: "Turn", ...shot }, ...more });

  fake.fails = "Kite has no spin clip; it has fly.";
  const refused = await set({ film }, look);
  assert.ok(!refused.ok && /no spin clip/.test(refused.error.message));
  assert.equal(getPack(packId).scenes[0]!.shots, undefined, "a film that can't be made isn't kept");
  delete fake.fails;

  fake.result = { notes: Array.from({ length: 9 }, (_, index) => `Note ${index}`) };
  const shown = await set({ film, width: 640, height: 360 }, look);
  assert.ok(shown.ok && "result" in shown);
  const { data, images = [] } = shown.result as { data: any; images?: { path: string }[] };
  assert.deepEqual(data.film.seam, { changed: 0 });
  assert.deepEqual([data.film.notes.length, data.film.notesOmitted], [5, 4]);
  assert.equal("sheet" in data.film, false);
  assert.equal(images.length, 1);
  assert.equal(imageSize(fs.readFileSync(images[0]!.path))!.width, 64);
  assert.equal(fake.films[0]!.format, "sheet");
  fake.result = {};

  const [shot] = getPack(packId).scenes[0]!.shots!;
  assert.deepEqual(shot!.film, { ...film, fps: 30 });
  const webm = await ok("capture_playground", { packId, shot: "turn", format: "webm" });
  assert.match(webm.film.path, /^films\/.+\.webm$/);
  assert.equal(fs.readFileSync(webm.film.file, "utf8"), "a webm");
  const gif = { packId, shot: "Turn", format: "gif", width: 320, height: 180 };
  const folder = path.join(userData, "out");
  const written = await ok("capture_playground", { ...gif, to: folder });
  assert.match(written.film.path, /^films\/.+\.gif$/);
  // Where the caller says, the film itself and not its sheet.
  assert.equal(path.dirname(written.file), folder);
  assert.match(path.basename(written.file), /-turn\.gif$/);
  assert.equal(fs.readFileSync(written.file, "utf8"), "a gif");
  assert.deepEqual([fake.films.at(-1)!.shot.width, fake.films.at(-1)!.format], [320, "gif"]);
  const pack = getPack(packId);
  assert.deepEqual(
    pack.films!.map(({ name, sceneId, shotId, seconds }) => [name, sceneId, shotId, seconds]),
    Array(2).fill(["Turn", pack.scenes[0]!.id, shot!.id, 4]),
  );
  assert.deepEqual(pack.captures, []);

  // A picture of the shot is still one, and taking the film away leaves the shot.
  assert.match((await ok("capture_playground", { packId, shot: "Turn" })).path, /^captures\//);
  await ok("set_playground_camera", { packId, shot: { name: "Turn", film: null } });
  assert.equal("film" in getPack(packId).scenes[0]!.shots![0]!, false);
  const none = await call("capture_playground", { packId, shot: "Turn", format: "webm" });
  assert.ok(!none.ok && /Turn has no film/.test(none.error.message));
  const unnamed = await call("capture_playground", { packId, format: "webm" });
  assert.ok(!unnamed.ok && /Name the shot to film/.test(unnamed.error.message));
  const large = await set({ film, width: 2560, height: 1440 });
  assert.ok(!large.ok && /1920 × 1080/.test(large.error.message));
});
