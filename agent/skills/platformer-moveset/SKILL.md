---
name: platformer-moveset
description: Plan and key a 3D platformer hero's moveset in the manner of Super Mario 64 (runs, jumps, attacks, ledge grabs, swims, hurt and victory) with lengths, key poses, cancel frames and loops. Use with character-animation for any player character in a 3D platformer.
---

# Platformer moveset

A platformer hero's clips serve the controls. The game moves the character and
decides when each clip starts; the clip has to show the move on its first frame,
match the physics it rides on and give way when the player acts again. The numbers
marked SM64 come from the Super Mario 64 decompilation, which runs at 30 fps
(frames ÷ 30 = seconds); treat them as a tested baseline, not a copy target.

## Shape of the set

- Keep clips in place and loop only what repeats. Split anything airborne into a
  rising clip that plays once and holds its last pose, and a fall the game picks by
  vertical speed; the landing is its own transition. The game, not the clip,
  decides airtime.
- Give every clip the whole body: hips, the three spine bones, neck and head, both
  arms down to the fingers, both legs down to the toes. A held fist or splayed hand
  counts; a T-posed hand doesn't.
- Write each clip's cancel frame in the brief: the frame from which the game may
  leave it. Landings and recoveries are long for the eye and short for the hands.
- Name clips plainly in snake_case (`idle`, `run`, `jump`, `jump_land`,
  `ground_pound_start`). Tell the user which ones loop.

## Physics the clips ride on (SM64)

- Gravity 4 units per frame²; a jump released while rising fast is cut short, so
  hold-to-jump-higher works. Long jumps fall at half gravity.
- Airtime on flat ground: single jump 22 frames (0.73 s) standing, 26–28 running;
  double 27 (0.9 s); triple 36 (1.2 s); backflip, side flip and wall kick 32
  (1.07 s); long jump 31 (1.03 s).
- Jump chains: a second jump pressed within about 4 frames of landing becomes a
  double jump, and a third a triple jump if the hero is running fast.
- Landings show a 16-frame clip, but the jump button cancels one at once and the
  stick after 3 frames.
- Walk and run clips play faster as the hero speeds up: SM64 advances its 77-frame
  walk and 72-frame run by speed ÷ 4 frames per frame, so the run cycle shortens to
  9 frames (0.3 s) at top speed, and it switches walk to run above one speed and
  back below a lower one.

## The clips

| Clip               | Type         | Length                          | Key poses (time)                                                                          | Notes                                                                                                            |
| ------------------ | ------------ | ------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| idle               | loop         | 2–4 s                           | weight on one leg, chest breathes 2–4°; head looks left, right, ahead (1 s each in SM64)  | Feet stay planted as the hips shift. Long idles become a variant clip: look around, scratch, yawn, sleep.        |
| walk               | loop         | 0.8–1.0 s at its authored speed | contact, down, passing, up per step                                                       | Arms opposite legs, hips sway 2–4% of height. Report its speed.                                                  |
| run                | loop         | 0.3–0.45 s                      | contact, down (lowest), push-off, flight (highest)                                        | Lean 10–20°, elbows 70–90°, both feet off ~25% of the cycle. Report its speed.                                   |
| skid               | held pose    | 1–2 keys                        | body leaning back 15–25°, front leg braced straight, back knee bent, arms out for balance | SM64 holds one frame while the hero decelerates, then plays a 17-frame stop (0.57 s) that the stick cancels.     |
| turn               | once         | 0.5–0.6 s                       | skid pose facing the old way, a pivot on the front foot, settle facing the new way        | The game turns the character; the clip shows the pivot. SM64: held pose, then 17 frames.                         |
| jump               | once, hold   | 0.3–0.4 s                       | launch stretch (0), tuck at the apex (0.25), legs reaching down (0.4)                     | SM64: 12 frames, then holds through the rest of the airtime. No crouch before it.                                |
| fall               | loop or hold | 0.4–0.6 s                       | arms up and out, legs apart, slow flail                                                   | Picked when falling without a jump.                                                                              |
| jump_land          | transition   | 0.3–0.5 s                       | squash on frame 1 (hips down 15–25% of leg length, knees 50–80°, arms down), recover      | SM64: 16 frames; cancel at 3 frames for the stick, 0 for jump.                                                   |
| double_jump        | once, hold   | 0.2–0.3 s                       | bigger stretch, one arm thrown up, legs split                                             | SM64: a 6-frame rise, then a fall pose. Clearly different from jump.                                             |
| triple_jump        | once         | 1.2 s                           | forward somersault: launch, tuck, 360° roll over 0.6–0.8 s, open out for the landing      | SM64: 36 frames, the whole airtime. Key the roll every ≤ 90°.                                                    |
| triple_jump_land   | transition   | 0.6–1.0 s                       | deep squash, arms out, rise with a flourish                                               | SM64: 32 frames; also the backflip's landing.                                                                    |
| long_jump          | once, hold   | 0.5–0.8 s                       | low launch, body pitched 50–70° forward, arms reaching ahead, legs trailing               | SM64: 23 frames fast, 15 slow; it starts from a crouching slide.                                                 |
| backflip           | once         | 1.1 s                           | crouch, spring up arching back, tuck, 360° backward roll, open for the landing            | SM64: 33 frames from a crouch, rising high and drifting back.                                                    |
| side_flip          | once         | 0.8 s                           | sideways spin from the turn pose                                                          | SM64: 24 frames, jumped out of a turn.                                                                           |
| crouch_start       | transition   | 0.2 s                           | knees 90°, hips down 30–40% of leg length, head down                                      | SM64: 6 frames, then the crouch loop.                                                                            |
| crouch             | loop         | 1–2 s                           | held crouch with breathing                                                                | Leaves through a short stand-up clip.                                                                            |
| punch              | once         | 0.15–0.2 s                      | lead arm fully extended, shoulder forward 20°, hips turned 30–45°                         | SM64: 5 frames, hitting from frame 2; a second press in its last 2 frames chains.                                |
| punch_2            | once         | 0.13–0.2 s                      | the other arm, mirrored                                                                   | SM64: 4 frames.                                                                                                  |
| kick               | once         | 0.8–0.9 s                       | spin kick: leg out from the start, recover slowly                                         | SM64: 26 frames, hitting on frames 0–7. Startup 1–2 frames for every attack.                                     |
| ground_pound_start | once         | 0.5 s                           | curl into a ball and roll forward 360°, ending seated in the air                          | SM64: the hero rises slightly and spins for 15 frames, then drops at full speed.                                 |
| ground_pound       | held pose    | 1 key                           | seated, knees up, arms tucked                                                             | Held while falling.                                                                                              |
| ground_pound_land  | transition   | 0.2 s, then 0.5 s               | impact squash on frame 1, a wobble, then sit up and stand                                 | SM64: 6 frames, then a 17-frame recovery; nothing cancels it.                                                    |
| wall_hold          | held pose    | 1 key                           | back against the wall, knees bent, arms up                                                | Shown for the 1–5 frames the player has to press jump (SM64: 2, or 5 after a bonk).                              |
| wall_kick          | once, hold   | 0.5–0.6 s                       | push off with one leg, arms swing up, turn away from the wall                             | SM64: 17 frames; the game turns the hero 180°.                                                                   |
| ledge_hang         | loop         | 1.5–2 s                         | hands on the ledge above the head, body hanging, legs swaying                             | SM64: 50-frame loop; jump climbs at once, the stick only after 10 frames.                                        |
| ledge_climb        | once         | 0.5 s fast, 1.1 s slow          | pull up, knee onto the ledge, stand                                                       | SM64: 16 or 34 frames. Hands stay fixed on the ledge; the hips end up and forward, so give the game that offset. |
| swim               | loop         | 0.3–0.5 s per stroke            | breaststroke: arms sweep out and back, legs kick together; body horizontal                | SM64 restarts the stroke every 9 frames while the button is pressed.                                             |
| swim_kick          | loop         | 0.4–0.8 s                       | flutter kick, legs alternating ±20–30°, arms by the sides                                 | Held button.                                                                                                     |
| hurt               | once         | 0.4–0.7 s                       | recoil within 2–3 frames (spine back 20–30°, head lags, arms flung), stumble, recover     | SM64 knockback slides for 20–22 frames, then 1 s of invulnerability.                                             |
| death              | once, hold   | 1.5–3 s                         | stagger, spin or fall, bounce, settle; end lying on the ground                            | SM64 fades out 80 frames (2.7 s) after a standing death.                                                         |
| victory            | once, hold   | 2–3 s                           | spin or hop to face the camera, strike a pose by 1.3 s, hold                              | SM64: the pose lands at 40 frames, the level exits at 80.                                                        |

## Keep it feeling like the controls

- Show the move on the first frame: the jump's launch stretch, the punch's
  extended arm by frame 2. Anticipation for player moves is 0–2 frames.
- Exaggerate: SM64-style heroes are small on screen. Somersaults, big arm throws and
  deep landings read; 5° does not. A chibi takes even bigger poses and quicker
  cycles (character-animation).
- Make the moves different in silhouette: jump, double jump and triple jump must be
  told apart at a glance.
- Every landing squashes on its first frame and is cancellable soon after; every
  hit reacts on its first frame.
