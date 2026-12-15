import assert from "node:assert/strict";
import { test } from "node:test";
import { clipVideoTimes, holdVideoSeconds, loopVideoSeconds } from "../src/renderer/clip-video.ts";

test("a looping clip repeats whole cycles for at least three seconds, without the closing frame", () => {
  const times = clipVideoTimes({ length: 16 / 24, fps: 24, loop: true });
  // 16 frames a cycle; five cycles reach three seconds.
  assert.equal(times.length, 16 * Math.ceil(loopVideoSeconds / (16 / 24)));
  assert.deepEqual(times.slice(0, 3), [0, 1 / 24, 2 / 24]);
  assert.equal(times[15], 15 / 24);
  assert.equal(times[16], 0);
  assert.ok(!times.includes(16 / 24));
  // A long loop plays once.
  assert.equal(clipVideoTimes({ length: 4, fps: 24, loop: true }).length, 96);
});

test("a clip that plays once ends on its last pose and holds it", () => {
  const times = clipVideoTimes({ length: 0.5, fps: 24, loop: false });
  const hold = Math.round(holdVideoSeconds * 24);
  assert.equal(times.length, 13 + hold);
  assert.equal(times[12], 0.5);
  assert.deepEqual(times.slice(-hold), Array(hold).fill(0.5));
});
