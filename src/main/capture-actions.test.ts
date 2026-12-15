import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { captureActions, captureFileName, type CaptureDesk } from "./capture-actions.ts";
import { createPack, getPack, removeCapture, saveCapture, saveFilm } from "./store.ts";

let dataDirectory: string;
let previousDirectory: string | undefined;

beforeEach(() => {
  previousDirectory = process.env.CATKIT_DATA_DIR;
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-capture-actions-"));
  process.env.CATKIT_DATA_DIR = dataDirectory;
});

afterEach(() => {
  if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
  else process.env.CATKIT_DATA_DIR = previousDirectory;
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

/** A desk that records what the actions asked Electron to do. */
function fakeDesk(saveTarget: string | null = null) {
  const calls: Array<[string, unknown]> = [];
  const desk: CaptureDesk = {
    writeImage(file) {
      calls.push(["image", file]);
      return true;
    },
    writeText(text) {
      calls.push(["text", text]);
    },
    showItemInFolder(file) {
      calls.push(["show", file]);
    },
    async saveAs(options) {
      calls.push(["saveAs", options.defaultPath]);
      return saveTarget;
    },
  };
  return { desk, calls };
}

function packWithCaptures() {
  const pack = createPack("Capture actions");
  saveCapture(pack.id, Buffer.from("first").toString("base64"));
  const saved = saveCapture(pack.id, Buffer.from("second").toString("base64"));
  const [first, second] = saved.captures as [string, string];
  const file = (relative: string) => path.join(dataDirectory, "packs", pack.id, relative);
  return { packId: pack.id, first, second, file };
}

test("Show in folder reveals the capture's own file", () => {
  const { packId, first, file } = packWithCaptures();
  const { desk, calls } = fakeDesk();
  captureActions(desk).show(packId, first);
  const sceneId = getPack(packId).scenes[0]!.id;
  const film = { name: "Pass", sceneId, shotId: "pass", seconds: 4 };
  const { path: saved } = saveFilm(packId, Buffer.from("film"), "gif", film);
  captureActions(desk).show(packId, saved);
  assert.deepEqual(calls, [
    ["show", file(first)],
    ["show", file(saved)],
  ]);
  assert.throws(() => captureActions(desk).show(packId, "films/other.gif"), /Film not found/);
});

test("copying puts the image file or the absolute paths on the clipboard", () => {
  const { packId, first, second, file } = packWithCaptures();
  const { desk, calls } = fakeDesk();
  const actions = captureActions(desk);
  actions.copyImage(packId, first);
  assert.deepEqual(actions.copyPaths(packId, [second, first]), [file(second), file(first)]);
  assert.deepEqual(calls, [
    ["image", file(first)],
    ["text", `${file(second)}\n${file(first)}`],
  ]);
  const unreadable = captureActions({ ...desk, writeImage: () => false });
  assert.throws(() => unreadable.copyImage(packId, first), /could not be read as an image/);
});

test("Save as copies the image under the capture's name, and a cancel saves nothing", async () => {
  const { packId, first } = packWithCaptures();
  const target = path.join(dataDirectory, "out", "Hero.png");
  fs.mkdirSync(path.dirname(target));
  const saving = fakeDesk(target);
  assert.equal(await captureActions(saving.desk).saveAs(packId, first, "Market · Hero"), target);
  assert.deepEqual(saving.calls, [["saveAs", "Market · Hero.png"]]);
  assert.equal(fs.readFileSync(target, "utf8"), "first");
  const cancelled = fakeDesk(null);
  assert.equal(await captureActions(cancelled.desk).saveAs(packId, first, "Hero"), null);
});

test("a clip video saves as WebM under the model and clip, and a cancel saves nothing", async () => {
  const target = path.join(dataDirectory, "Hero - walk.webm");
  const saving = fakeDesk(target);
  const bytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal(await captureActions(saving.desk).saveVideo(bytes, "Hero Boy Body - walk"), target);
  assert.deepEqual(saving.calls, [["saveAs", "Hero Boy Body - walk.webm"]]);
  assert.deepEqual(new Uint8Array(fs.readFileSync(target)), bytes);
  const cancelled = fakeDesk(null);
  assert.equal(await captureActions(cancelled.desk).saveVideo(bytes, "Hero - walk"), null);
});

test("actions refuse paths that are not in the Captures tray", () => {
  const { packId, first, second, file } = packWithCaptures();
  const { desk, calls } = fakeDesk();
  const actions = captureActions(desk);
  fs.rmSync(file(second));
  assert.throws(() => actions.show(packId, second), /image file is missing/);
  assert.throws(() => actions.show(packId, "../pack.json"), /Capture not found/);
  assert.throws(() => actions.copyPaths(packId, ["references/x.png"]), /Capture not found/);
  removeCapture(packId, first);
  assert.throws(() => actions.show(packId, first), /Capture not found/);
  assert.deepEqual(calls, []);
});

test("capture names become portable PNG file names", () => {
  assert.equal(captureFileName("Market · Capture 3"), "Market · Capture 3.png");
  assert.equal(captureFileName('a/b\\c:d*e?"f"<g>|h'), "a b c d e f g h.png");
  assert.equal(captureFileName("  trailing dots... "), "trailing dots.png");
  assert.equal(captureFileName(""), "capture.png");
  assert.equal(captureFileName("CON"), "capture.png");
  assert.equal(captureFileName("x".repeat(300)).length, 104);
});
