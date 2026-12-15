---
name: character-animation
description: "Make character and creature clips that read and feel right in a game: key poses, timing, weight, arcs, overlap, loops, planted feet and export, as numbers for keying bones in code. Load it with the skill that keys the rig (skinned-animation, jointed-animation or imported-rig-animation) before making any clip, and with platformer-moveset for a player character."
---

# Character animation

The rig skills say how to key bones; this one says what to key. A clip that moves
11 of 65 bones looks stiff however good those 11 are. Every bone that deforms the
mesh, from the hips to the fingertips, either moves or holds a deliberate pose that
differs from rest.

## Plan each clip

- Write down its name, whether it **loops** (idle, walk, run, fall, swim), **plays
  once** (jump, attack, hurt, death) or is a **transition** (land, skid, start, stop),
  its length, and 2–4 key poses with their times. Put the list in the brief.
- Work **pose to pose**: key the extremes first, then a breakdown between each pair
  that sets the arc, then offsets for overlap. Generate per-frame keys only for what
  is computed (solved legs, cycles from a phase, follow-through on a chain).
- Read each key pose in silhouette from the side and the front: limbs clear of the
  torso by 10° or more, a clear line of action through the spine (a C or S curve),
  left and right not mirror twins. Offset the sides by 1–2 frames or 10% amplitude.
- At rest a Mixamo-style rig is in a T-pose: start every clip from a base pose with
  the arms down, so no frame shows the arms straight out by accident.

## The twelve principles as numbers

| Principle                    | In keys                                                                                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Squash and stretch           | Bones don't squash. Squash with the body: hips down 10–25% of leg length, knees 50–80°, spine curled 10–20°. Stretch: legs straight, spine arched back 5–10°, arms up. Keep volume: what shortens one way widens another. |
| Anticipation                 | A move the opposite way first, 10–30% of the action's size. Player input: 0–2 frames at 30 fps, or none (see game feel). Enemy wind-ups: 0.3–0.6 s, so the player can react.                                              |
| Staging                      | One idea per pose, clear from the side. Wrist, elbow and knee bends visible in silhouette.                                                                                                                                |
| Straight ahead, pose to pose | Pose to pose for the body; straight ahead (per-frame, computed) for tails, hair, ears and cloth.                                                                                                                          |
| Follow-through, overlap      | Each link of a chain lags its parent 1–3 frames (0.04–0.1 s), overshoots 10–20% past where the parent stops, and settles in 1–2 decaying swings (50%, then 25%).                                                          |
| Slow in, slow out            | Bezier keys ease at extremes on their own. Impacts and contacts don't ease: put the contact key one frame after a fast key so the last frame of travel is the largest.                                                    |
| Arcs                         | Hands, feet and the head travel on arcs. Rotate joints rather than moving bones; print a hand's position per frame and check its path curves without zigzags.                                                             |
| Secondary action             | Smaller motions that support the main one: the head looks where the body goes, the free hand balances. Never bigger than the main action.                                                                                 |
| Timing                       | Frames per action sets weight: light things change in 2–4 frames, heavy things in 8–16. See the walk table.                                                                                                               |
| Exaggeration                 | Game characters are seen small: push key angles 1.5–2× past reference; motions under 5° or 1 cm don't read. Chibi proportions take more (below).                                                                          |
| Solid drawing                | Keep volume at joints: knees and elbows under ~110° in held poses and landings, twists under 45° per bone. A run's swing knee may fold to 120–135° as the heel kicks up; check that frame for calf through thigh.         |
| Appeal                       | Asymmetric, readable poses; fewer, clearer keys over many small ones.                                                                                                                                                     |

## Body mechanics

- **Weight and balance.** The centre of gravity (near the hips) sits over the
  supporting foot when the character holds still. In a walk the hips shift 2–4% of
  height toward the planted foot and drop 3–6° on the swing side.
- **Walk.** Contact, down, passing, up for each step. The body is lowest at the down
  just after contact (weight lands, knee bends) and highest at the up (push-off).
  The arm swing is widest at the down. Arms swing opposite their legs; the chest
  counter-turns against the hips 1.5×.
- **Run.** Both feet leave the ground; each foot is planted for 30–40% of the cycle.
  Lowest at the down after contact, highest in flight. Lean 10–20° forward, elbows
  bent 70–90°, knee drive high, heel kicks up behind.
- **Timing at 24 fps per step** (Richard Williams): 4 frames a very fast run
  (6 steps/s); 6 a run or very fast walk; 8 a slow run or cartoon walk; 12 a
  natural walk (2 steps/s); 16 a stroll; 20 a tired walk; 24 a slow step. A cycle is
  two steps.
- **Successive breaking of joints.** Motion travels through a chain like a whip:
  hips, then spine, chest, shoulder, arm, forearm, hand, each 1–2 frames later, so
  each joint is dragged before it follows.
- **Timing versus spacing.** Timing is when keys fall; spacing is how far the body
  moves each frame between them. The same timing with close spacing near the keys
  eases; even spacing looks mechanical.
- **Holds.** Nothing stops dead: a held pose keeps 1–3° of drift and breathing.

## Game feel

- The player's input shows on the next frame. The game starts the physics at once
  and the clip catches up; skip anticipation, or make it the previous clip's last
  frames (a landing crouch is the next jump's wind-up).
- Weight goes into the recovery, not the start. Mark the frame after which the game
  may cancel into another move and say it in the brief: in Super Mario 64 a jump
  cancels a landing at once and the stick cancels it after 3 frames, though the
  landing clip itself runs 16.
- Readability beats subtlety. The key pose must read at 64–96 pixels tall, from the
  game camera behind and above the character.
- **Chibi** (head 30–40% of height, short limbs): faster cadence (a run at 0.3–0.45 s
  per cycle), wider leg angles, bigger arm swings and body bounce, the head doing
  little: keep head and neck turns within ±15° of the chest so the big head doesn't
  tear the neck, and let it lag and bob instead. An adult's numbers read as a jog on
  a chibi at game size: a 1 m chibi's run took a 14° lean, a 55° arm swing and a
  ±0.45 leg stride where a 1.7 m character's takes 10°, 40° and ±0.4.
  Ears, tails and hair with bones of their own lag 2–4 frames at 1.3× their parent's
  swing; without bones they follow whatever bones they're weighted to, which may be
  a thigh rather than the hips or head (imported-rig-animation shows how to check
  and when to add some).

## Clips for a game

- **In place.** Clips stay in place; the game moves the character. The hips bob and
  sway but end where they started. A move whose travel is part of the animation
  (ledge climb, a long recovery) ends with the hips offset; write the offset in the
  brief so the game moves the character by it when the clip ends. When the brief
  asks for root motion, the standard humanoid's `Root` carries the travel instead
  and planted feet stay still in the world (`humanoid-characters`).
- **Planted feet.** A planted foot slides backward at exactly the speed the game
  moves the character: speed = planted travel / planted time. A walk plants each
  foot 55–65% of the cycle, a run 30–40%. In a clip that stays in place (idle,
  landing, punch) a planted foot doesn't move at all, however the hips shift. Solve
  the legs from foot positions every frame (imported-rig-animation's run and idle),
  keep each planted foot's heading, let the heel strike rock on the sole rather
  than the ankle, and check the skinned sole against the ground and its speed per
  frame. Report the clip's speed with the clip: whatever engine the game
  uses plays it at rate = actual speed / clip speed and
  changes clip outside about 0.7–1.5×, with a gap between the switch-up and
  switch-down speeds so it doesn't flicker.
- **Loops.** The last key equals the first, or is a whole turn from it for a part that
  spins, and the motion flows through the seam.
  CatKit gives every looping clip cyclic curves (`catkit_add_clip` with `loop=True`
  and imported-rig-animation's helper alike), so sparse keys keep their speed
  through it instead of easing to a stop. Phase-match locomotion: left foot contact
  at phase 0 in walk and run alike, so the game can blend them in step.
- **Transitions.** Engines crossfade 0.1–0.2 s between locomotion clips and 0–0.05 s
  into attacks. Start and end one-shot clips near the poses they blend with (idle or
  run), so a crossfade never passes through an odd pose. A transition clip starts in
  the pose the previous clip ends in.
- **Curves and export.** Blender's glTF export samples every frame and writes linear
  keys (step where a channel holds), so Bezier eases survive as samples; glTF's
  cubic splines are not used. Rotations interpolate along the shortest path: keep
  each frame's change under 90°, and split a somersault into keys 90° or less apart.
- **Frame rate.** Keys snap to whole frames of the scene's rate and are stored in
  seconds, so a 30 or 60 fps game plays the same timing. CatKit's own models run at
  24 fps; an imported model at the rate its clips were sampled at. Leave it.
- **Twist.** glTF skins with linear blending: turning a bone about its own length
  (forearm, wrist, thigh) wrings the mesh into a candy wrapper and loses volume.
  Swing limbs; keep any twist under 30–45° per bone and share it along the chain.
- **Scale.** Scale bones only uniformly, and only bones without children; a scaled
  parent shears everything below it.

## Review

`play_model_clips` plays every clip and measures how far parts move and turn, the
lowest point (never below the ground) and each loop's seam, with frames from the
front three-quarter and the side. An animated model can't be ready until its clips
have played (unless the user skipped review). If they can't be played here, say so and use
the pose check and rendered frames meanwhile (imported-rig-animation). For clips on
an imported rig, print the rest with imported-rig-animation's pose check first:
the skinned mesh's lowest point every frame, the deforming bones that neither move
nor hold a pose, the deepest knee, and each planted foot's sole height, line,
heading and speed per frame. CatKit's own skeletons and parts don't exist as an armature in a
`blender_query_model` scene, so judge their clips from `play_model_clips` alone,
reading the side row for stride, lean and lift. Then judge the frames for what
numbers can't show: whether each clip reads as its name, the silhouette of each key
pose, the arcs, and weight in the landings.
