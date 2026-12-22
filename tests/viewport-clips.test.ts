import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  clipDefects,
  clipFrameRate,
  createClipPlayer,
  isGhost,
  playClipsThrough,
  setExpression,
  viewportClips,
  viewportExpressions,
} from "../src/renderer/viewport-clips.ts";
import { createModelWireframeOverlay } from "../src/renderer/viewport-model-wireframe.ts";

async function load(name: string): Promise<THREE.Group> {
  const bytes = fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset), "");
  gltf.scene.animations = gltf.animations;
  return gltf.scene;
}

const critter = () => load("jointed-critter.glb");

const legTip = (root: THREE.Object3D) => {
  root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(root.getObjectByName("leg_l")!, true).min.toArray();
};

test("the viewport reads each clip's name, length and loop flag", async () => {
  assert.deepEqual(viewportClips(await critter()), [
    { name: "die", seconds: 1, loop: false },
    { name: "hit", seconds: 0.4166666567325592, loop: false },
    { name: "walk", seconds: 1, loop: true },
  ]);
});

test("a model's expressions can be posed, and clips that only key them still count", async () => {
  const root = await load("expressive-head.glb");
  assert.deepEqual(viewportExpressions(root), ["blink", "smile"]);
  assert.deepEqual(viewportExpressions(await critter()), []);
  const head = root.getObjectByProperty("isSkinnedMesh", true) as THREE.SkinnedMesh;
  const blink = head.morphTargetDictionary!.blink!;
  setExpression(root, "blink", 1);
  assert.equal(head.morphTargetInfluences![blink], 1);
  setExpression(root, "missing", 1);

  const player = createClipPlayer(root);
  const clips = playClipsThrough(root, player, 2, () => {});
  assert.equal(head.morphTargetInfluences![blink], 0, "the playback starts and ends at rest");
  const named = Object.fromEntries(clips.map((clip) => [clip.name, clip]));
  assert.equal(named.blink!.expression, 1);
  assert.equal(named.blink!.move, 0);
  assert.equal(named.blink!.turn, 0);
  assert.deepEqual(named.blink!.defects, []);
  assert.equal(named.talk!.expression, 1);
  assert.equal(named.nod!.expression, 0);
  player.pose("blink", 0.0833);
  assert.ok(head.morphTargetInfluences![blink]! > 0.9, "the clip poses the weight");
  player.dispose();
});

test("a whole turn is measured as 360 degrees, and a half one back and forth as 180", () => {
  const spun = (degrees: number[]) => {
    const root = new THREE.Group();
    const wheel = new THREE.Mesh(new THREE.BoxGeometry());
    wheel.name = "wheel";
    // At rest it already stands turned.
    wheel.rotation.x = 2;
    root.add(wheel);
    const values = degrees.flatMap((angle) =>
      new THREE.Quaternion()
        .setFromEuler(wheel.rotation)
        .multiply(
          new THREE.Quaternion().setFromAxisAngle(
            new THREE.Vector3(0, 1, 0),
            THREE.MathUtils.degToRad(angle),
          ),
        )
        .toArray(),
    );
    root.animations = [
      new THREE.AnimationClip("spin", 1, [
        new THREE.QuaternionKeyframeTrack(
          "wheel.quaternion",
          degrees.map((_, index) => index / (degrees.length - 1)),
          values,
        ),
      ]),
    ];
    return playClipsThrough(root, createClipPlayer(root), 2, () => {})[0]!.turn;
  };
  assert.equal(spun([0, 90, 180, 270, 360]), 360);
  assert.equal(spun([0, -90, -180, -270]), 270);
  assert.equal(spun([0, 90, 180, 90, 0]), 180);
  assert.equal(spun([0, 30, 0, -30, 0]), 30);
});

test("a clip plays on the model, holds or loops, and stopping returns to rest", async () => {
  const root = await critter();
  const player = createClipPlayer(root);
  const rest = legTip(root);
  player.play("walk");
  assert.equal(player.update(0.25), true);
  assert.notDeepEqual(legTip(root), rest);
  assert.equal(player.update(2), true, "a looping clip keeps playing");
  player.play("hit");
  assert.equal(player.update(1), false, "a clip that plays once finishes");
  player.play(null);
  assert.deepEqual(legTip(root), rest);
  assert.throws(() => player.play("jump"), /no jump clip/);
});

test("a stretched parent neither opens a loop nor hides a real jump", () => {
  const root = new THREE.Group();
  root.scale.set(4, 1, 0.5);
  const vane = new THREE.Mesh(new THREE.BoxGeometry());
  vane.name = "Vane";
  root.add(vane);
  root.animations = [30, 35].map((end) => {
    const rotations = [30, 60, end].flatMap((degrees) =>
      new THREE.Quaternion()
        .setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(degrees))
        .toArray(),
    );
    const clip = new THREE.AnimationClip(String(end), 1, [
      new THREE.QuaternionKeyframeTrack("Vane.quaternion", [0, 0.5, 1], rotations),
    ]);
    clip.userData.loop = true;
    return clip;
  });

  const [closed, open] = playClipsThrough(root, createClipPlayer(root), 2, () => {});
  assert.deepEqual(closed!.loopGap, { move: 0, turn: 0 });
  assert.equal(closed!.turn, 60);
  assert.deepEqual(closed!.defects, []);
  assert.deepEqual(open!.loopGap, { move: 0, turn: 5 });
  assert.match(open!.defects.join(), /jumps each loop/);
});

test("playing clips through measures motion, loops and ground contact", async () => {
  const root = await critter();
  const player = createClipPlayer(root);
  const rest = legTip(root);
  const frames: string[] = [];
  const clips = playClipsThrough(root, player, 4, (clip, index, time) =>
    frames.push(`${clip}:${index}:${time.toFixed(2)}`),
  );
  assert.deepEqual(legTip(root), rest, "the model is back at rest");
  assert.deepEqual(frames, [
    "0:0:0.00",
    "0:1:0.33",
    "0:2:0.67",
    "0:3:1.00",
    "1:0:0.00",
    "1:1:0.14",
    "1:2:0.28",
    "1:3:0.42",
    "2:0:0.00",
    "2:1:0.25",
    "2:2:0.50",
    "2:3:0.75",
  ]);
  const [die, hit, walk] = clips;
  assert.equal(die!.turn, 90);
  assert.ok(hit!.move > 0.05);
  assert.deepEqual(walk!.loopGap, { move: 0, turn: 0 });
  assert.equal(walk!.turn, 30);
  for (const clip of clips) {
    assert.deepEqual(clip.unboundTracks, []);
    assert.deepEqual(clip.defects, [], clip.name);
    assert.ok(clip.lowest > -0.005, `${clip.name} stays on the ground`);
  }
});

test("skinned clips bend the mesh and are measured by their bones", async () => {
  const root = await load("skinned-worm.glb");
  const body = root.getObjectByName("body") as THREE.SkinnedMesh;
  assert.ok(body.isSkinnedMesh);
  const player = createClipPlayer(root);
  const top = () => {
    root.updateMatrixWorld(true);
    return new THREE.Box3().setFromObject(body, true).max;
  };
  const rest = top().clone();
  player.pose("sway", 0.5);
  // The worm tips sideways: glTF's X is Blender's.
  assert.ok(top().x > rest.x + 0.3, "the mesh bends");
  player.play(null);
  const [die, sway] = playClipsThrough(root, player, 2, () => {});
  assert.ok(Math.abs(top().x - rest.x) < 1e-4, "the model is back at rest");
  assert.equal(sway!.turn, 60);
  assert.deepEqual(sway!.loopGap, { move: 0, turn: 0 });
  assert.equal(die!.turn, 90);
  // Tipping over, the bent body's base edge dips 1 cm before the lift catches up.
  assert.equal(die!.lowest, -0.01);
  for (const clip of [die!, sway!]) assert.deepEqual(clip.defects, [], clip.name);
});

test("clip defects name what a person would see", () => {
  assert.deepEqual(
    clipDefects({
      name: "walk",
      seconds: 1,
      loop: true,
      tracks: 3,
      unboundTracks: ["tail.quaternion"],
      move: 0,
      turn: 0.1,
      lowest: -0.05,
      loopGap: { move: 0.02, turn: 0 },
      defects: [],
    }),
    [
      "walk animates parts the model does not have: tail.quaternion.",
      "walk does not move any part.",
      "walk loops but ends 2.0 cm and 0° away from where it starts, so it jumps each loop.",
      "walk takes a part 5.0 cm below the ground.",
    ],
  );
});

const close = (a: number[], b: number[]) =>
  a.every((value, index) => Math.abs(value - b[index]!) < 1e-5);

test("the timeline reads the clip's frame rate and key times", async () => {
  const root = await critter();
  const walk = root.animations.find((clip) => clip.name === "walk")!;
  assert.equal(clipFrameRate(walk), 24);
  assert.equal(clipFrameRate(new THREE.AnimationClip("odd", 1, [])), 24);
  const player = createClipPlayer(root);
  player.play("walk");
  const timeline = player.timeline();
  assert.equal(timeline.clip, "walk");
  assert.equal(timeline.length, 1);
  assert.equal(timeline.fps, 24);
  assert.equal(timeline.keys.length, 25);
  assert.equal(timeline.loop, true);
  assert.equal(timeline.playing, true);
  player.play(null);
  assert.equal(player.timeline().clip, null);
});

test("seeking poses the model at a time, playing or not, within the timeline", async () => {
  const root = await critter();
  const player = createClipPlayer(root);
  player.pose("walk", 0.3);
  const expected = legTip(root);
  player.play("walk");
  player.seek(0.3);
  assert.ok(close(legTip(root), expected));
  assert.equal(player.timeline().playing, true, "seeking keeps playing");
  player.seek(5);
  assert.equal(player.timeline().time, 1);
  player.seek(-1);
  assert.equal(player.timeline().time, 0);
});

test("stepping pauses and moves whole frames, wrapping only on a loop", async () => {
  const root = await critter();
  const player = createClipPlayer(root);
  player.play("walk");
  player.update(0.1);
  player.step(1);
  assert.equal(player.timeline().playing, false);
  assert.equal(player.timeline().time, 3 / 24, "from 2.4 frames to frame 3");
  player.seek(0);
  player.step(-1);
  assert.equal(player.timeline().time, 23 / 24, "a loop steps back to its last frame");
  player.play("hit");
  player.step(-1);
  assert.equal(player.timeline().time, 0, "a clip that plays once stops at its first frame");
  player.step(100);
  assert.equal(player.timeline().time, 10 / 24);
  player.pose("walk", 3 / 24);
  const expected = legTip(root);
  player.play("walk");
  player.step(3);
  assert.ok(close(legTip(root), expected));
});

test("speed scales playback, and play from the end of a clip starts it over", async () => {
  const root = await critter();
  const player = createClipPlayer(root);
  player.setSpeed(0.25);
  player.play("hit");
  player.update(0.4);
  assert.ok(Math.abs(player.timeline().time - 0.1) < 1e-9);
  player.setSpeed(2);
  assert.equal(player.update(1), false, "hit finishes");
  assert.equal(player.timeline().time, player.timeline().length);
  player.setPlaying(true);
  assert.equal(player.timeline().time, 0);
  player.setLoop(true);
  assert.equal(player.update(0.3), true, "a clip looped by hand keeps playing");
  assert.ok(Math.abs(player.timeline().time - (0.6 - player.timeline().length)) < 1e-9);
});

test("an agent's playback repeats a looping clip a set number of times", async () => {
  const root = await critter();
  const player = createClipPlayer(root);
  player.play("walk", 2);
  assert.equal(player.update(0.1), true);
  for (let index = 0; index < 18; index += 1) player.update(0.1);
  assert.equal(player.update(0.1), true, "second time round");
  assert.equal(player.update(0.1), false);
});

test("a blend crossfades the first clip into the second as it finishes", async () => {
  const root = await critter();
  const player = createClipPlayer(root);
  const at = (name: string, time: number) => {
    player.pose(name, time);
    return legTip(root);
  };
  const walkAt07 = at("walk", 0.7);
  const walkAt09 = at("walk", 0.9);
  const dieAt01 = at("die", 0.1);
  const dieEnd = at("die", 1);
  player.play("walk");
  player.blend("die", 0.2);
  const timeline = player.timeline();
  assert.equal(timeline.next, "die");
  assert.equal(timeline.fadeStart, 0.8);
  assert.ok(Math.abs(timeline.length - 1.8) < 1e-9);
  assert.equal(timeline.keys.length, 25 + 25, "both clips' keys");
  player.seek(0.7);
  assert.ok(close(legTip(root), walkAt07), "before the fade, only the first clip");
  player.seek(0.9);
  const blended = legTip(root);
  assert.ok(!close(blended, walkAt09) && !close(blended, dieAt01), "halfway, a mix of both");
  player.seek(1.8);
  assert.ok(close(legTip(root), dieEnd), "then only the second clip");
  // The transition repeats while looping, and plays once when it doesn't.
  player.seek(1.7);
  player.setPlaying(true);
  assert.equal(player.update(0.2), true);
  assert.ok(player.timeline().time < 0.2);
  player.setLoop(false);
  player.seek(1.7);
  assert.equal(player.update(0.2), false);
  player.blend(null);
  assert.equal(player.timeline().length, 1);
  player.blend("walk");
  assert.equal(player.timeline().next, null, "a clip doesn't blend into itself");
});

test("ghosts show the skinned model a few frames before and after, then go", async () => {
  const root = await load("skinned-worm.glb");
  const holder = new THREE.Group();
  holder.add(root);
  const player = createClipPlayer(root);
  const top = (object: THREE.Object3D) => {
    object.updateMatrixWorld(true);
    const mesh = object.getObjectByName("body") as THREE.SkinnedMesh;
    return new THREE.Box3().setFromObject(mesh, true).max.x;
  };
  player.pose("sway", 0.5 + 2 / 24);
  const ahead = top(root);
  player.play("sway");
  player.seek(0.5);
  player.setGhosts(true);
  assert.equal(player.timeline().ghosts, true);
  const ghosts = holder.children.filter((child) => child.userData.ghost);
  assert.equal(ghosts.length, 6);
  // Ghosts are -6, -4, -2, 2, 4 and 6 frames away; the fourth is two frames ahead.
  assert.ok(Math.abs(top(ghosts[3]!) - ahead) < 1e-5);
  assert.notEqual(top(ghosts[3]!), top(root));
  const material = (ghosts[0]!.getObjectByName("body") as THREE.Mesh).material as THREE.Material;
  assert.ok(material.transparent && material.opacity < 0.2);
  player.setGhosts(false);
  assert.deepEqual(holder.children, [root]);
});

test("a blend into a clip shorter than the fade lasts until the fade completes", async () => {
  const root = await critter();
  const player = createClipPlayer(root);
  player.pose("hit", 1);
  const hitEnd = legTip(root);
  player.play("walk");
  player.blend("hit", 0.5);
  const timeline = player.timeline();
  assert.equal(timeline.fadeStart, 0.5);
  assert.equal(timeline.length, 1, "the fade's end, not the 0.42 s clip's");
  player.seek(1);
  assert.ok(close(legTip(root), hitEnd), "the end is all the second clip");
});

test("the crossfade can start anywhere in the first clip", async () => {
  const root = await critter();
  const player = createClipPlayer(root);
  player.pose("walk", 0.2);
  const walkAt02 = legTip(root);
  player.pose("die", 1);
  const dieEnd = legTip(root);
  player.play("walk");
  player.blend("die", 0.2);
  player.setBlendStart(0.3);
  const timeline = player.timeline();
  assert.equal(timeline.blendStart, 0.3);
  assert.equal(timeline.fadeStart, 0.3);
  assert.ok(Math.abs(timeline.length - 1.3) < 1e-9);
  // Walk's keys count until its fade ends at 0.5 s; die's start at 0.3 s.
  assert.ok(timeline.keys.includes(0.4583) && timeline.keys.includes(0.5));
  assert.ok(!timeline.keys.includes(0.5417), "walk's key after its fade is gone");
  player.seek(0.2);
  assert.ok(close(legTip(root), walkAt02));
  player.seek(1.3);
  assert.ok(close(legTip(root), dieEnd));
  player.setBlendStart(5);
  assert.equal(player.timeline().blendStart, 1, "within the first clip");
  player.setBlendStart(null);
  assert.equal(player.timeline().fadeStart, 0.8);
  player.setBlendStart(0.25);
  player.blend(null);
  assert.equal(player.timeline().blendStart, null, "no blend, no start");
  player.blend("die");
  player.setBlendStart(0.25);
  player.play("hit");
  assert.equal(player.timeline().blendStart, null, "another clip starts over");
  // With no blend target, a start isn't kept for a target chosen later.
  player.play("walk");
  player.setBlendStart(0.3);
  player.blend("die");
  assert.equal(player.timeline().blendStart, null, "no stale start");
});

test("ghosts leave out the wireframe and hidden parts, keep cutouts, and aren't wireframed", async () => {
  const root = await load("skinned-worm.glb");
  const holder = new THREE.Group();
  holder.add(root);
  const body = root.getObjectByName("body") as THREE.SkinnedMesh;
  // A hair card: a cutout texture.
  const card = new THREE.Mesh(
    new THREE.PlaneGeometry(0.1, 0.1),
    new THREE.MeshStandardMaterial({ map: new THREE.Texture(), alphaTest: 0.5 }),
  );
  card.name = "card";
  const hiddenPart = new THREE.Mesh(
    new THREE.BoxGeometry(),
    new THREE.MeshStandardMaterial({ visible: false }),
  );
  hiddenPart.name = "hidden";
  body.parent!.add(card, hiddenPart);
  const wireframe = createModelWireframeOverlay(holder);
  const player = createClipPlayer(root);
  player.play("sway");
  player.setGhosts(true);
  const ghosts = holder.children.filter((child) => child.userData.ghost);
  const names: string[] = [];
  ghosts[0]!.traverse((object) => names.push(object.name));
  assert.ok(!names.includes("Model wireframe"), "the overlay isn't copied");
  const ghostCard = ghosts[0]!.getObjectByName("card") as THREE.Mesh;
  const cardMaterial = ghostCard.material as THREE.MeshBasicMaterial;
  assert.equal(cardMaterial.alphaTest, 0.5);
  assert.ok(cardMaterial.map);
  const ghostHidden = ghosts[0]!.getObjectByName("hidden") as THREE.Mesh;
  assert.equal((ghostHidden.material as THREE.Material).visible, false);
  assert.ok(isGhost(ghostCard) && !isGhost(card));
  // Past ghosts are a lighter grey than future ones.
  const tone = (ghost: THREE.Object3D) =>
    (
      (ghost.getObjectByName("body") as THREE.Mesh).material as THREE.MeshBasicMaterial
    ).color.getHex();
  assert.ok(tone(ghosts[0]!) > tone(ghosts[5]!));
  wireframe.dispose();
  // Turning the wireframe on with ghosts showing draws it over the model only.
  const again = createModelWireframeOverlay(holder);
  assert.ok(again.overlays.length > 0);
  assert.ok(again.overlays.every((overlay) => !isGhost(overlay)));
  again.dispose();
  player.setGhosts(false);
});

test("a root-motion walk travels, and its loop is measured relative to Root", async () => {
  const root = await load("humanoid-adult.glb");
  const walk = viewportClips(root).find((clip) => clip.name === "walk")!;
  assert.ok(Math.abs(walk.rootTravel! - 0.756) < 0.001, `${walk.rootTravel}`);
  assert.equal(viewportClips(root).find((clip) => clip.name === "idle")!.rootTravel, undefined);
  const player = createClipPlayer(root);
  const played = playClipsThrough(root, player, 2, () => {});
  const measured = played.find((clip) => clip.name === "walk")!;
  assert.ok(Math.abs(measured.rootTravel! - 0.756) < 0.001, `${measured.rootTravel}`);
  // Root ends 0.76 m on, but every pose relative to it is where it started: no jump.
  assert.ok(
    measured.loopGap!.move < 0.005 && measured.loopGap!.turn < 2,
    JSON.stringify(measured.loopGap),
  );
  assert.deepEqual(measured.defects, []);
  assert.equal(played.find((clip) => clip.name === "idle")!.rootTravel, undefined);
  // The timeline shows how far Root has gone.
  player.pose("walk", 0.5);
  assert.ok(Math.abs(player.timeline().travel! - 0.378) < 0.005, `${player.timeline().travel}`);
  player.play(null);
  assert.ok(player.timeline().travel! < 1e-6);
  // A model without a Root bone has no travel to show.
  assert.equal(createClipPlayer(await critter()).timeline().travel, null);
});

test("a rig that only names its top bone Root must end its loops where they start", async () => {
  // An imported rig: Root on top, but not the standard skeleton's bones under it.
  const root = await load("humanoid-adult.glb");
  root.getObjectByName("Head")!.name = "Skull";
  for (const clip of root.animations)
    for (const track of clip.tracks) track.name = track.name.replace(/^Head\./, "Skull.");
  assert.equal(viewportClips(root).find((clip) => clip.name === "walk")!.rootTravel, undefined);
  const walk = playClipsThrough(root, createClipPlayer(root), 2, () => {}).find(
    (clip) => clip.name === "walk",
  )!;
  assert.equal(walk.rootTravel, undefined);
  assert.ok(Math.abs(walk.loopGap!.move - 0.756) < 0.005, JSON.stringify(walk.loopGap));
  assert.ok(walk.defects.length > 0);
});
