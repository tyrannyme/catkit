import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, test } from "node:test";
import { decodePng } from "../../agent/lib/glb-palette.ts";
import { findBrowsers } from "../headless/find-browser.ts";
import { parseGlb, writeGlb } from "../shared/glb.ts";
import { children, gone } from "../../tests/shell.ts";
import { createEngine } from "./engine.ts";
import { processRuns } from "./library.ts";
import { createRenderer, plainPictures } from "./renderer.ts";

/*
 * Real pictures from a real browser, drawn in software so that they need no GPU. The page
 * is built from this checkout first.
 */

const skip = findBrowsers().length ? false : "No Chromium-based browser is installed";
const root = path.resolve(import.meta.dirname, "../..");
const fixture = (name: string) => path.join(root, "fixtures", name);
/** How many colours a picture has: an empty one has few. */
const colours = (png: Uint8Array) => {
  const { rgba } = decodePng(png);
  return new Set(new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length / 4)).size;
};
const isPng = (bytes: Uint8Array) => Buffer.from(bytes).subarray(1, 4).toString() === "PNG";

/**
 * A script that runs the browser as Debian's does, so that killing it isn't killing the
 * browser, and refuses its sandbox as Chromium does in most containers.
 */
function wrapped(folder: string): string {
  const script = path.join(folder, "browser.sh");
  fs.writeFileSync(
    script,
    `#!/bin/sh
case "$*" in *--no-sandbox*) ;; *) echo "No usable sandbox!" >&2; exit 1;; esac
"${findBrowsers()[0]!.path}" "$@"
exit $?
`,
    { mode: 0o755 },
  );
  return script;
}

before(() => {
  process.env.CATKIT_GRAPHICS = "software";
  if (!skip)
    execFileSync(
      process.execPath,
      [path.join(root, "node_modules/vite/bin/vite.js"), "build", "-c", "vite.headless.config.mts"],
      { cwd: root, stdio: "pipe" },
    );
});

test("a headless browser captures, plays clips and draws a release", { skip }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit headless "));
  if (process.platform !== "win32") process.env.CATKIT_BROWSER = wrapped(folder);
  const renderer = createRenderer();
  const engine = createEngine({
    library: path.join(folder, "library"),
    userData: folder,
    renderer,
  });
  t.after(async () => {
    await engine.close();
    // Windows holds a process's files for a moment after it ends.
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10 });
  });
  const use = async (name: string, input: object) => {
    const reply = await engine.call(name, { input: { ...input }, owner: "tester", cwd: folder });
    assert.ok(reply.ok && "result" in reply, JSON.stringify(reply));
    return reply.result as { data: Record<string, any>; images?: { path: string }[] };
  };
  const { packId } = (await use("create_pack", { name: "Lanterns" })).data;
  const worm = parseGlb(fs.readFileSync(fixture("skinned-worm.glb")));
  const body = worm.document as { meshes: { primitives: { material?: number }[] }[] };
  for (const mesh of body.meshes) mesh.primitives[0]!.material = 0;
  const colored = path.join(folder, "worm.glb");
  fs.writeFileSync(colored, writeGlb({ ...body, materials: [{ name: "Body" }] }, worm.binary));
  // A lantern with a spot for its flame.
  const lit = parseGlb(fs.readFileSync(fixture("lantern.glb")));
  const { nodes } = lit.document as { nodes: object[] };
  nodes[0] = { ...nodes[0], children: [nodes.length] };
  nodes.push({ name: "socket_flame", translation: [0, 1, 0] });
  const lanternFile = path.join(folder, "lantern.glb");
  fs.writeFileSync(lanternFile, writeGlb(lit.document, lit.binary));
  const { models } = (
    await use("import_models", {
      packId,
      files: [lanternFile, fixture("hinged-door.glb"), colored],
    })
  ).data;
  const [lantern, door, character] = models.map(({ modelId }: { modelId: string }) => modelId);
  const { sceneId } = (
    await use("arrange_playground", {
      packId,
      additions: [
        { modelId: lantern, position: [0, 0, 0] },
        { modelId: character, position: [-1, 0, 0] },
        { modelId: character, position: [-2, 0, 0], colors: { Body: "#ff0000" } },
        { modelId: door, position: [2, 0, 0] },
      ],
    })
  ).data;

  const seen = await use("playground_context", { packId });
  assert.equal(seen.data.pictures, plainPictures);
  assert.ok(isPng(fs.readFileSync(seen.images![0]!.path)));

  // A browser that is killed under a call is replaced, and the call goes on.
  const browser = children(process.pid).find(processRuns);
  const inside = children(browser!);
  const capture = use("capture_playground", { packId, width: 640, height: 480 });
  process.kill(browser!, "SIGKILL");
  assert.match((await capture).data.path, /^captures\/.+\.png$/);
  await Promise.all([browser!, ...inside].map(gone));

  const scene = await use("capture_playground", { packId, to: "picture.png" });
  assert.equal(scene.data.file, path.join(folder, "picture.png"));
  assert.ok(isPng(fs.readFileSync(scene.data.file)));

  const { clips } = (await use("play_model_clips", { packId, modelId: door })).data;
  assert.ok(clips.length > 0 && clips.every(({ turn }: { turn: number }) => turn > 0));

  // Films of an odd size, whose frames show the scene rather than an empty canvas.
  const film = { seconds: 0.5, fps: 10, loop: true, objects: [{ modelId: door, clip: "open" }] };
  const shot = { name: "Swing", width: 161, height: 91, film };
  const swing = { packId, frameAll: true, shot };
  const set = await use("set_playground_camera", swing);
  assert.equal(
    set.data.film.seam.cause,
    "Hinged door's open clip plays once and holds its last pose.",
  );
  assert.ok(colours(fs.readFileSync(set.images![0]!.path)) > 100);
  const take = (format: string) => use("capture_playground", { packId, shot: "Swing", format });
  const webm = (await take("webm")).data;
  assert.deepEqual([webm.frames, webm.width, webm.height], [5, 161, 91]);
  const ebml = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
  assert.ok(fs.readFileSync(webm.film.file).subarray(0, 4).equals(ebml));
  const gif = fs.readFileSync((await take("gif")).data.film.file);
  assert.equal(gif.subarray(0, 6).toString(), "GIF89a");
  assert.deepEqual([gif.readUInt16LE(6), gif.readUInt16LE(8)], [161, 91]);

  // A torch that loops every 2 seconds, carried in a circle. The seam counts its flames.
  await use("save_effects", { packId, set: "starter", starter: true });
  const { id: to } = (await use("playground_context", { packId })).data.objects[0];
  const torch = { set: "starter", effect: "torch", attach: { to, spot: "socket_flame" } };
  await use("arrange_playground", { packId, effects: [torch] });
  const around = [
    [1, 0, 0],
    [0, 0, 1],
    [-1, 0, 0],
    [0, 0, -1],
  ];
  const carried = [{ objectId: to, path: around, closed: true }];
  for (const [seconds, seam, notes] of [
    [2, { changed: 0 }, undefined],
    [1.5, { changed: 0, fades: true }, /torch\. A film of 2 seconds/],
  ] as const) {
    const film = { seconds, fps: 10, loop: true, objects: carried };
    const round = { name: "Round", width: 160, height: 90, film };
    const { data } = await use("set_playground_camera", { packId, frameAll: true, shot: round });
    assert.deepEqual(data.film.seam, seam);
    if (notes) assert.match(data.film.notes[0], notes);
    else assert.equal(data.film.notes, undefined);
  }

  const { revisionId } = models[0];
  assert.ok(isPng(await renderer.turnaround(packId, lantern, revisionId)));
  const { document } = parseGlb(await renderer.showcase(packId, sceneId));
  const { skins, scenes, materials } = document as {
    skins: { joints: number[] }[];
    scenes: { name: string }[];
    materials: { pbrMetallicRoughness?: { baseColorFactor?: number[] } }[];
  };
  assert.equal(skins.length, 2);
  const joints = skins.flatMap((skin) => skin.joints);
  assert.ok(joints.every(Number.isInteger));
  assert.equal(new Set(joints).size, joints.length);
  assert.ok(materials.some((m) => m.pbrMetallicRoughness?.baseColorFactor?.join() === "1,0,0,1"));
  assert.equal(scenes[0]!.name, "Playground");

  const left = children(process.pid);
  await engine.close();
  await Promise.all(left.map(gone));
});
