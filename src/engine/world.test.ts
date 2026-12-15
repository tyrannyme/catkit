import assert from "node:assert/strict";
import fs from "node:fs";
import { test, type TestContext } from "node:test";
import { encodePng, imageSize } from "../../agent/lib/image-limits.ts";
import { testEngine } from "../../tests/fake-worker.ts";
import { getPack } from "../main/store.ts";
import type {
  PlaygroundInput,
  PlaygroundShotCommand,
  ShotSubject,
} from "../shared/playground-agent.ts";
import type { Renderer } from "./renderer.ts";

const picture = (width: number, height: number) =>
  Buffer.from(encodePng(new Uint8Array(width * height * 4).fill(90), { width, height })).toString(
    "base64",
  );

/** A renderer that draws every shot as a plain picture of the right size. */
function fakeRenderer() {
  const fake: { drawn: PlaygroundShotCommand[]; subject: ShotSubject; fails?: string } = {
    drawn: [],
    subject: {
      copies: 0,
      onScreen: { width: 40, height: 60, center: [320, 180], cut: false },
    },
  };
  const renderer: Renderer = {
    plain: false,
    async playground({ packId, ...input }: PlaygroundInput) {
      if (fake.fails) throw new Error(fake.fails);
      assert.ok("sceneId" in input && input.command.type === "shot", "only shots are drawn here");
      const { command, sceneId } = input;
      fake.drawn.push(command);
      const { width, height, camera, subject } = command;
      return {
        packId,
        sceneId,
        camera,
        width,
        height,
        ...(subject && { subject: fake.subject }),
        base64: picture(width, height),
      };
    },
    turnaround: async () => new Uint8Array(),
    showcase: async () => new Uint8Array(),
    film: async () => assert.fail("no film here"),
    close: async () => undefined,
  };
  return { fake, renderer };
}

async function night(t: TestContext) {
  const { fake, renderer } = fakeRenderer();
  const engine = testEngine(t, { renderer });
  const { packId } = await engine.ok("create_pack", { name: "Night" });
  await engine.ok("plan_models", {
    packId,
    models: ["Torch", "Crate"].map((name) => ({ name, brief: `A ${name}` })),
  });
  const game = (shot: object = {}, more: object = {}) =>
    engine.ok("set_playground_camera", {
      packId,
      shot: { name: "Game", width: 640, height: 360, ...shot },
      ...more,
    });
  const images = async (name: string, input: object) => {
    const reply = await engine.call(name, { packId, ...input });
    assert.ok(reply.ok && "result" in reply, JSON.stringify(reply));
    const { data, images: files = [] } = reply.result;
    return {
      data: data as Record<string, any>,
      sizes: files.map(({ path }) => {
        const { width, height } = imageSize(fs.readFileSync(path))!;
        return [width, height];
      }),
    };
  };
  return { ...engine, fake, packId: packId as string, game, images };
}

const build = { modelId: "Torch", note: "First", code: "box()" };

test("a saved shot can be the pack's world, which every build is then shown in", async (t) => {
  const { fake, ok, packId, game, images } = await night(t);
  const before = getPack(packId).scenes[0]!;
  assert.equal((await images("blender_create_model", build)).sizes.length, 1, "no world yet");

  const saved = await game({ worldAt: [2, 0, 1] }, { position: [0, 2, 6], target: [0, 1, 0] });
  assert.deepEqual(saved.shot.camera.position, [0, 2, 6]);
  assert.deepEqual(saved.world, { at: [2, 0, 1] });
  const { shots, ...scene } = getPack(packId).scenes[0]!;
  assert.deepEqual(scene, before, "the scene's own camera stays");
  assert.equal(shots!.length, 1);

  const edits = [{ oldText: "box()", newText: "box(1)" }];
  const { data, sizes } = await images("blender_refine_model", {
    modelId: "Torch",
    note: "Larger",
    edits,
  });
  // The preview first, then the world at the size the game shows.
  assert.deepEqual(sizes, [
    [64, 64],
    [640, 360],
  ]);
  assert.deepEqual(data.world, {
    scene: before.name,
    shot: "Game",
    onScreen: [40, 60],
    center: [320, 180],
    copies: 0,
  });
  assert.match(data.worldPicture, /^The second image/);
  assert.equal(typeof data.timingMs.world, "number");
  assert.deepEqual(fake.drawn.at(-1)!.subject!.position, [2, 0, 1]);

  const looked = await images("blender_inspect_model", { modelId: "Torch", view: "world" });
  assert.deepEqual(looked.sizes, [[640, 360]]);
  const again = [{ oldText: "box(1)", newText: "box(2)" }];
  const without = await images("blender_refine_model", {
    modelId: "Torch",
    note: "Larger still",
    edits: again,
    world: false,
  });
  assert.equal(without.sizes.length, 1);

  assert.equal((await ok("update_pack", { packId, world: null })).world, null);
  const { id: sceneId } = before;
  const world = { sceneId: before.name, shotId: "game" };
  assert.deepEqual((await ok("update_pack", { packId, world })).world, {
    scene: before.name,
    shot: "Game",
    at: [0, 0, 0],
  });
  assert.equal(getPack(packId).world!.sceneId, sceneId);
  assert.equal((await ok("pack_context", { packId })).world.shot, "Game");
});

test("a model too small, cut off or out of sight is pointed out, and fails nothing", async (t) => {
  const { fake, game, images } = await night(t);
  await game({ worldAt: [0, 0, 0] });
  await images("blender_create_model", build);
  const notes = async (subject: ShotSubject) => {
    fake.subject = subject;
    const { data } = await images("blender_inspect_model", { modelId: "Torch", view: "world" });
    return data.world.notes as string[];
  };
  const onScreen = { width: 9, height: 12, center: [5, 6] as [number, number], cut: true };
  const [small, cut] = await notes({ copies: 2, onScreen });
  assert.match(small!, /Only 9 × 12 pixels/);
  assert.match(cut!, /cuts it off/);
  assert.match((await notes({ copies: 1 }))[0]!, /Out of the Game shot/);
  assert.equal(
    await notes({ copies: 1, onScreen: { ...onScreen, height: 40, cut: false } }),
    undefined,
  );
});

test("a world that can't be drawn never costs the build", async (t) => {
  const { fake, game, images, packId, fails } = await night(t);
  const none = await fails("blender_inspect_model", { packId, modelId: "Torch", view: "world" });
  assert.match(none.message, /needs a selected GLB|no world/);
  await game({ worldAt: [0, 0, 0] });
  fake.fails = "No browser found.";
  const { data, sizes } = await images("blender_create_model", build);
  assert.equal(sizes.length, 1);
  assert.match(data.worldError, /The model is saved\. No browser found\./);
  assert.equal(getPack(packId).models.find(({ name }) => name === "Torch")!.revisions.length, 1);
});

test("many builds can be shown in the world instead of on the grey stage", async (t) => {
  const { game, images, fails, packId } = await night(t);
  const models = ["Torch", "Crate"].map((model) => ({ model, code: "box()" }));
  const early = await fails("build_models", { packId, models, world: true });
  assert.match(early.message, /no world/);
  assert.equal(getPack(packId).models[0]!.revisions.length, 0, "refused before any build");
  await game({ worldAt: [0, 0, 0] });
  const { data, sizes } = await images("build_models", { models, world: true });
  assert.equal(data.built, 2);
  assert.deepEqual(data.models[0].onScreen, [40, 60]);
  assert.deepEqual(data.sheets, ["World pictures by number: 1-2"]);
  assert.deepEqual(sizes, [[1280, 360]]);
});

test("a capture takes a shot at its size, and a removed shot takes the world with it", async (t) => {
  const { fake, ok, fails, game, images, packId } = await night(t);
  await game({ worldAt: [0, 0, 0] });
  const { data, sizes } = await images("capture_playground", { shot: "game" });
  assert.deepEqual(sizes, [[640, 360]]);
  assert.equal(data.shot, "Game");
  assert.equal(fake.drawn.at(-1)!.trace, true);
  assert.deepEqual(getPack(packId).captures, [data.path]);
  assert.match((await fails("capture_playground", { packId, shot: "Menu" })).message, /No shot/);

  const removed = await ok("set_playground_camera", {
    packId,
    shot: { name: "Game", remove: true },
  });
  assert.match(removed.note, /no longer show one/);
  const pack = getPack(packId);
  assert.equal(pack.world, undefined);
  assert.equal(pack.scenes[0]!.shots, undefined);
});
