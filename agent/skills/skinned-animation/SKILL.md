---
name: skinned-animation
description: Give a creature or character one bending mesh on a bone skeleton, with named clips such as walk, idle, attack, hit and die. Use when limbs, tails, tentacles or spines must bend with the surface; for rigid parts that only turn at joints use jointed-animation.
---

# Skinned animation

A skinned model is one soft mesh deformed by a skeleton: a lizard whose tail curls,
a humanoid whose knees bend, a tentacle, a blob that wobbles. Use it when the
surface must bend. If parts can stay solid (robots, toys, flapping wings, a
squashing slime) use `jointed-animation`: simpler, and it cannot tear. The two mix:
a rigid accessory rides a bone with `attach` and can be keyed as a jointed part.
A humanoid (two arms, two legs, a head) stands on CatKit's standard skeleton: load
`humanoid-characters` and build it with `catkit_add_humanoid` instead of placing bones.
A character that arrived with its own armature (Mixamo, Tripo) uses
`imported-rig-animation` instead. For what to key (timing, weight, arcs, overlap,
planted feet) load `character-animation`.

## Place the bones

- Bones are metres in Blender's axes: X right, −Y front, Z up; `_l` bones sit at
  +X. A bone's **head is its pivot**, at the centre of the bend (the knee, not the
  middle of the thigh); its tail points at the next joint. Bones are ≥ 2 cm long,
  uniquely named, with one root (`hips`, or `root` for a blob).
- A limb is a chain, each tail at its child's head. Limbs branch from the bone they
  grow from. Heat weights follow the head–tail segment, so a bone must run along the
  part it moves: a foot needs a bone through the foot, or the shin drags it.
- Bone counts, no finger, toe, face or twist bones unless asked: blob 2–4; biped
  12–15 (hips, spine, head, 2 × arm, forearm, thigh, shin, foot); quadruped 16–20
  (hips, 2 spine, neck, head, 4 × upper, lower, paw, 3 tail); bird or bat 8–12;
  tentacle or tail 4–8 bones of equal length. Stay under 25 and 4 influences per
  vertex (glTF stores 4).
- **Rest pose**: a biped in an A-pose (arms 20–30° off the torso, legs slightly
  apart), elbows and knees straight or bent 5–10° the way they will flex, 2 cm or
  more of air between arm and torso or weights leak across. Hind legs of
  quadrupeds zigzag: hip, knee forward, hock back, paw. Put shoulders and hips
  inside the body, not at the surface. Feet rest at z = 0.
- Mirror left and right exactly (negate X). Bone roll does not matter: poses rotate
  about the scene's axes, not the bone's. A bone's direction only sets which
  vertices it claims.
- Wings: shoulder, elbow, tip, along ±X. Tails and tentacles follow the mesh's centre
  line, one bone per bend.

A face that changes expression uses morph targets rather than face bones: load
`facial-expressions`.

## Build the mesh for bending

- Join everything that bends into one **manifold** mesh at final size: merge by
  distance, normals outward, scale and rotation applied, limbs unioned into the
  torso, no interior or loose faces. Build at metre scale; stay under ~5k triangles.
- Edge rings run **across** the limb, perpendicular to the bone: one at every joint
  and one each side (≥ 3 over a knee or elbow), ≥ 2 per bone elsewhere, ≥ 6 sides
  round a limb. A long span between rings bends as a straight crease; curling tails
  and bends past 90° need more rings.
- A bent joint loses volume: the inside collapses, the outside pinches. Give knees and
  elbows a rounded bulge, keep bends under ~110°, and rest the joint slightly bent.
- Twisting a limb about its **own axis** wrings it into a candy wrapper. Swing limbs
  about X and Y. If a twist is needed keep it under ~45° and key the neighbouring
  bone for half.
- Eyes, hats, horns, weapons and other rigid pieces stay separate objects carried by
  a bone: `attach={"eye_l": "head", "sword": "hand_r"}`. Their children come along.
  A mesh that should bend but must not get heat weights, such as a sleeve or a
  separate shell, goes in `meshes` with its own vertex groups named after bones (see
  below).

## When automatic weights fail

Symptoms: "failed to find solution for one or more bones", a bone that moves nothing,
one limb dragging the body. Heat weights ray-cast from each bone to the surface it
can see, so they fail on:

- Several shells, overlapping parts, interior faces, non-manifold edges, flipped
  normals: join and union them, or hand-weight the extra pieces as above.
- Unapplied scale, or a mesh tiny or dense next to the skeleton: apply transforms.
- A bone head outside the mesh, or no surface near a bone: move it inside.
- A limb pressed against the body, or two bones through one thin part: open a gap.
- Tails, tentacles and blobs are easiest to weight yourself, by position along the
  chain; this never fails:

```python
def weight_chain(obj, joints, along=lambda p: p.z):  # joints: [(bone, position)], ascending
    groups = [obj.vertex_groups.new(name=bone) for bone, _ in joints]
    for v in obj.data.vertices:
        s = along(v.co)
        i = max((n for n, (_, at) in enumerate(joints) if at <= s), default=0)
        j = min(i + 1, len(joints) - 1)
        t = 0 if i == j else min(1, max(0, (s - joints[i][1]) / (joints[j][1] - joints[i][1])))
        t = t * t * (3 - 2 * t)
        groups[i].add([v.index], 1 - t, "REPLACE")
        if t: groups[j].add([v.index], t, "REPLACE")
```

## Describe the skeleton and clips

Inside `blender_create_model` or `blender_refine_model` code, after the mesh exists:
`catkit_add_skeleton(bones, meshes=[...], attach={...})`. Keys, loops, names and
saving work as in jointed-animation, with bone names for part names. Poses are
relative to rest, rotating about the scene's axes at the bone's head; a child adds
to its parent's motion; scale must be uniform.

- Skinned meshes and attached objects have no parent, and skinned meshes no
  children: the skeleton carries them. No object may share a bone's name.
- The skeleton is saved with the model like clips: `catkit_skeleton()` returns it,
  calling `catkit_add_skeleton` again replaces it and `catkit_remove_skeleton()`
  deletes it. Automatic weights are remade from the current shape every job, so
  reshaping the mesh needs no rebinding; vertex groups you made are kept.
- The create/refine report warns about vertices no bone moves and about meshes that
  are neither skinned nor attached. Fix both before playing the clips.

- Signs (hanging bone, character facing −Y): **+X swings it back, −X forward**; on
  an upward bone (spine, neck) +X leans forward. +Z turns left (toward +X). Y tips a
  bone sideways: −Y raises the left arm outward, +Y the right. Knees take +X only,
  elbows −X only. Confirm with `play_model_clips`.
- Squash and stretch cannot use non-uniform scale: `move` upper bones down or up and
  let the mesh between compress. Uniform scale is fine for breathing.
- Keys snap to whole frames (Blender's 24 fps unless the scene says otherwise), so
  space them at least 0.05 s apart, ideally a whole number of frames.
- Between two keys a bone takes the short way round, so split a turn of more than
  180° into several keys.
- Clips stay in place; the game moves the node. Key `hips` for bob and drop, not
  travel. Travel belongs on the standard humanoid's `Root` (root motion, see
  `humanoid-characters`), only when the brief asks for it.

Biped walk, 16 frames (⅔ s) in 8 keys, two frames apart: contact, down, passing, up,
then the same for the other leg.

```python
import math

catkit_add_skeleton({
    "hips":      {"head": (0, 0, 0.50), "tail": (0, 0, 0.58)},
    "spine":     {"head": (0, 0, 0.58), "tail": (0, 0, 0.74), "parent": "hips"},
    "head":      {"head": (0, 0, 0.74), "tail": (0, 0, 0.90), "parent": "spine"},
    "arm_l":     {"head": (0.15, 0, 0.72), "tail": (0.20, 0, 0.57), "parent": "spine"},
    "forearm_l": {"head": (0.20, 0, 0.57), "tail": (0.24, 0, 0.43), "parent": "arm_l"},
    "arm_r":     {"head": (-0.15, 0, 0.72), "tail": (-0.20, 0, 0.57), "parent": "spine"},
    "forearm_r": {"head": (-0.20, 0, 0.57), "tail": (-0.24, 0, 0.43), "parent": "arm_r"},
    "thigh_l":   {"head": (0.08, 0, 0.50), "tail": (0.08, 0, 0.27), "parent": "hips"},
    "shin_l":    {"head": (0.08, 0, 0.27), "tail": (0.08, 0, 0.04), "parent": "thigh_l"},
    "foot_l":    {"head": (0.08, 0, 0.04), "tail": (0.08, -0.10, 0.03), "parent": "shin_l"},
    "thigh_r":   {"head": (-0.08, 0, 0.50), "tail": (-0.08, 0, 0.27), "parent": "hips"},
    "shin_r":    {"head": (-0.08, 0, 0.27), "tail": (-0.08, 0, 0.04), "parent": "thigh_r"},
    "foot_r":    {"head": (-0.08, 0, 0.04), "tail": (-0.08, -0.10, 0.03), "parent": "shin_r"},
}, meshes=["body"])  # body: one joined manifold mesh, legs 0.46 m, standing on z = 0

T, N = 2 / 3, 8
THIGH = [-20, -10, 0, 10, 20, 8, -8, -18]  # left leg; contact, down, passing, up, then swing
SHIN = [3, 12, 3, 3, 20, 40, 36, 12]       # knee flexion: most in the swing, foot clears 3-6 cm
SOLE = [-12, 0, 0, 0, 20, 8, 0, -8]        # foot pitch in the world: flat while planted
HIPS_Z = [-0.024, -0.004, 0, -0.009] * 2   # drop (m) where the legs reach furthest, ankles stay on z = 0.04
YAW = [-6 * math.cos(math.tau * i / N) for i in range(N)]  # left hip forward at contact

def keys(pose, shift=0):  # N + 1 keys; the last equals the first, so it loops
    return [(i * T / N, pose((i + shift) % N)) for i in range(N + 1)]

def side(s, shift):  # the right leg runs half a cycle behind the left
    return {
        f"thigh_{s}": keys(lambda i: {"rotate": (THIGH[i], 0, 0)}, shift),
        f"shin_{s}": keys(lambda i: {"rotate": (SHIN[i], 0, 0)}, shift),
        f"foot_{s}": keys(lambda i: {"rotate": (SOLE[i] - THIGH[i] - SHIN[i], 0, 0)}, shift),
        f"arm_{s}": keys(lambda i: {"rotate": (-0.9 * THIGH[i], 0, 0)}, shift),  # opposite to its leg
    }

catkit_add_clip("walk", {
    "hips": keys(lambda i: {"move": (0, 0, HIPS_Z[i]), "rotate": (0, 0, YAW[i])}),
    "spine": keys(lambda i: {"rotate": (0, 0, -1.7 * YAW[i])}),  # chest counter-turns
    "head": keys(lambda i: {"rotate": (0, 0, 0.7 * YAW[i])}),    # head keeps facing forward
    **side("l", 0), **side("r", 4),
}, loop=True)
```

## Motion that reads

- **walk**: ⅔–1 s per two steps (0.5 small, 1.2 heavy). Thigh ±20–30°, knee 0–5° at
  contact up to 35–50° in the swing, hips bob 1–3% of height twice a cycle and yaw
  ±5–8° with the chest turning 1.5× against them, arms opposite their legs. Planted
  feet stay flat and still: keep each ankle on the ground (hips drop by leg length ×
  (1 − cos thigh)); swing feet clear it by 3–8% of height. Quadrupeds step hind-left,
  front-left, hind-right, front-right, a quarter cycle apart, spine swaying ±3–6°.
- **run**: 0.5 s, lean 10–15° forward, thigh ±35–50°, knees up to 100°, elbows bent
  70–90°, both feet off the ground ~25% of the cycle, hips bob 4–6%.
- **idle**: a 1.5–3 s loop. Chest breathes 2–4° and hips ±5–10 mm, head counter-turns,
  weight shifts, tail or ears lag. Small motion is fine here; elsewhere keep ≥ 5°.
- **attack**: anticipation 0.15–0.25 s (pull back 10–20°, crouch 3–5%), strike in
  0.05–0.1 s with overshoot, follow-through and recovery 0.2–0.4 s; 0.6–1.0 s total.
  Lead with hips, then spine, arm, hand, each 1–2 frames later.
- **hit**: recoil within 0.1 s (spine away 15–25°, hips back 2–4 cm, head lags), settle
  with 10–20% overshoot, at rest in 0.3–0.5 s.
- **die**: the hit recoil, knees buckle, hips drop, torso follows, limbs and tail lag,
  settling with a 5–10% bounce in 0.8–1.5 s. Rotation pivots at the bone's head, so
  after turning `hips` 90° also `move` it down until the lowest part rests on z = 0.
- **tails, ears, tentacles**: each segment lags its parent 0.05–0.1 s and swings 1.3×
  wider; sway over 2–3 s, and after a stop 1–2 decaying swings (50%, 25%). Wings flap
  about Y, mirrored; down fast (40%), up slow (60%), tips 1–2 frames late.

## Review

`play_model_clips` plays every clip and reports the lowest point, loop jump and parts
below the ground. Look at every frame for what it cannot measure: tears, collapsed
knees, candy-wrapper twist, sliding feet, accessories left behind. Fix weights or the
rest pose with a refinement before setting the model ready.
