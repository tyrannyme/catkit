---
name: humanoid-characters
description: Rig a two-legged, two-armed character on CatKit's standard humanoid skeleton with catkit_add_humanoid, so its clips retarget in any engine, and give a pack's characters one shared set of clips from a pack module, with root motion when asked. Use for every humanoid character that will be animated, with skinned-animation and character-animation.
---

# Humanoid characters

Every humanoid in a pack stands on one skeleton: the bone names, hierarchy and rest
pose that Unity's humanoid, VRM and Godot's humanoid profile share. Engines retarget it
without setup, a buyer's own clips play on it, and the pack's characters share one set
of clips instead of each getting its own. Don't invent bones for a humanoid; a creature
that isn't one (quadruped, worm, bird) uses `skinned-animation`'s own skeleton.

## Fit the body and costume before sharing clips

- On a skinned figure, join the trouser legs into one waist. A pelvis box
  over two cylinders leaves shelves at the hips. Taper cuffs into shoes.
  Give bent elbows and knees enough cross-sections to hold volume and blend
  the weights through the bend. Watch the profile at maximum flexion.
- Follow the skull with hats and hair. Check the crown, nape and both temples
  from above and behind. A soft hat can have an uneven turned cuff and a crown
  that settles to one side. Fit hard uniform details to the underlying surface.
- Pose the palm, thumb and fingers around the prop. Inspect the far side of
  the grip as well as the printed front. Keep rigid parts aligned and attach
  them to the correct moving hand. Check that handles clear coats.
- Scrub the exported loop through both passing poses and the longest stride.
  Check the thigh against the whole coat, the shoulder against straps and hair,
  and the support sole against the ground. Adjust the garment and weights first.
  Preserve shared clip timing and the game's travel speed when refining a gait.

## The skeleton

`catkit_add_humanoid(joints, meshes=[...], attach={...})` in create/refine code builds
it for this character. `joints` gives each joint's position in scene metres, the left
side only (+X; the character faces −Y); the right side mirrors it:

```python
catkit_add_humanoid({
    "Hips": (0, 0, 0.95), "Spine": (0, 0, 1.05), "Chest": (0, 0, 1.25),
    "Neck": (0, 0, 1.48), "Head": (0, 0, 1.56), "HeadTop": (0, 0, 1.80),
    "LeftShoulder": (0.03, 0, 1.44), "LeftUpperArm": (0.18, 0, 1.44),
    "LeftLowerArm": (0.46, 0, 1.44), "LeftHand": (0.72, 0, 1.44), "LeftHandTip": (0.88, 0, 1.44),
    "LeftUpperLeg": (0.10, 0, 0.92), "LeftLowerLeg": (0.10, 0, 0.50), "LeftFoot": (0.10, 0.02, 0.08),
    "LeftToes": (0.10, -0.10, 0.02), "LeftToesTip": (0.10, -0.17, 0.02),
}, meshes=["Body"], attach={"Hat": "Head", "Sword": "RightHand"})
```

- Bones: Root (on the ground at the origin), Hips, Spine, Chest, Neck, Head, and
  Left/Right Shoulder, UpperArm, LowerArm, Hand, UpperLeg, LowerLeg, Foot, Toes: 22. Root
  carries everything and bends nothing.
- **Model the character in a T-pose**: standing on z = 0, facing −Y, legs straight
  down, arms straight out along ±X level with the shoulders, palms down, feet pointing
  forward, centred on the origin. Each joint sits inside the body at the centre of the
  bend: hips at the top of the thighs, knees, ankles, the ball of the foot (`Toes`),
  shoulders, elbows, wrists. A chibi is the same with short limbs and a big head.
- Each bone points exactly along its direction (spine up, arms out, legs down, feet
  forward) whatever the proportions, so every character's bones rest the same way and a
  clip made for one plays on another unchanged.
- Declare `acceptance.skeleton: "humanoid"` when you plan the model, before its concept
  image or first build. The checks after every build
  then hold it to the standard: missing or renamed bones, a wrong parent, or a rest pose
  off the T-pose are errors that keep it from ready. The pack check plays each humanoid's
  clips on the pack's other humanoids in Godot.
- Weights, mesh rules and attachments work as in `skinned-animation`: one joined
  manifold body in `meshes`, rigid pieces on a bone with `attach`. The T-pose keeps the
  arms clear of the torso, which automatic weights need.

## Turns from the T-pose

Poses are relative to rest, about the scene's axes, as in `skinned-animation`. At rest
the arms point out, so a clip lowers them first:

- Left arm (+X): +Y turns it down, −Y up. Right arm (−X): −Y down, +Y up.
- With the arm lowered, −X swings it forward and +X back, on both sides.
- Elbows bend forward with −Z on the left and +Z on the right.
- Legs, spine and head behave as in `skinned-animation`: +X swings a leg back, leans
  the spine forward; knees bend with +X.
- A lowered arm swinging is two turns in order; `turns` in the module below composes
  them into one `rotate`.

## One moveset for the pack

The pack's clips live once, in a pack module, and every humanoid runs it at the end of
its script. Keys are computed from the character's own skeleton: stride from leg length,
hips height from where the legs can reach, ankles placed with `catkit_leg_pose`, so the
same motion fits a tall adult and a chibi and the feet stay on the ground on both.

`catkit_leg_pose(side, ankle, hips=None, root=None, foot=(0, 0, 0))` returns the
`{side}UpperLeg`, `{side}LowerLeg` and `{side}Foot` poses that put the ankle (the
`Foot` joint) at a scene position under those Hips and Root poses, knee bending forward,
the foot turned `foot` degrees in the scene's axes. A foot that keeps its ankle and
turn stays planted however the body moves.

Save this with `pack_module` as `moveset` once, then end each humanoid's script with
`from moveset import add_moveset` and `add_moveset()`. Change a clip in the module and
rerun every character on it (`blender_refine_model` with `edits: []`), so they stay the
same. Add clips the brief asks for in the same way: computed from the skeleton, starting
and ending in the idle's pose.

```python
"""The pack's moveset: clips every character on the standard humanoid shares, keyed to
the proportions of the character whose script runs add_moveset()."""
import math

from mathutils import Matrix, Vector

FRAME = 1 / 24  # CatKit models run at 24 fps; keys on every frame keep planted feet still
ARMS_DOWN = 75  # degrees each arm turns down from the T-pose


def turns(*steps):
    """Turns about the scene's axes, in order, as one rotate: turns(("Y", 75), ("X", -20))."""
    matrix = Matrix.Identity(3)
    for axis, degrees in steps:
        matrix = Matrix.Rotation(math.radians(degrees), 3, axis) @ matrix
    return tuple(math.degrees(angle) for angle in matrix.to_euler("XYZ"))


def arm(side, swing=0.0, lift=0.0, elbow=12.0):
    """An arm lowered from the T-pose, raised `lift` degrees, swung `swing` forward."""
    s = 1 if side == "Left" else -1
    return {f"{side}UpperArm": {"rotate": turns(("Y", s * (ARMS_DOWN - lift)), ("X", -swing))},
            f"{side}LowerArm": {"rotate": (0, 0, -s * elbow)}}


def _skeleton():
    bones = catkit_skeleton()["bones"]
    head = lambda name: Vector(bones[name]["head"])
    legs = {side: (head(f"{side}LowerLeg") - head(f"{side}UpperLeg")).length
            + (head(f"{side}Foot") - head(f"{side}LowerLeg")).length for side in ("Left", "Right")}
    return head, legs["Left"]


def _clip(name, count, pose, loop):
    """Keys every frame from pose(i) -> {bone: pose}."""
    keys = {}
    for i in range(count + 1):
        for bone, value in pose(i).items():
            keys.setdefault(bone, []).append((i * FRAME, value))
    catkit_add_clip(name, keys, loop=loop)


def _hips_drop(head, leg, ankles, root_y):
    """How far the hips must come down for each leg to reach its ankle with a soft knee."""
    allowed = []
    for side, ankle in ankles.items():
        hip = head(f"{side}UpperLeg") + Vector((0, root_y, 0))
        across = (Vector(ankle).xy - hip.xy).length
        allowed.append(ankle[2] + math.sqrt(max(0.0, (0.97 * leg) ** 2 - across ** 2)) - hip.z)
    return min(0.0, *allowed)


def add_idle(seconds=2.0):
    """Breathing and a small weight shift, feet planted."""
    head, leg = _skeleton()
    count = round(seconds / FRAME)

    def pose(i):
        wave = math.sin(math.tau * i / count)
        hips = {"move": (0.012 * leg * wave, 0, -0.008 * leg * (1 - math.cos(math.tau * i / count)) / 2)}
        out = {"Hips": hips, "Chest": {"rotate": (2 * wave, 0, 0)}, "Head": {"rotate": (-2 * wave, 0, 3 * wave)},
               **arm("Left", swing=3 * wave), **arm("Right", swing=-3 * wave)}
        for side in ("Left", "Right"):
            out.update(catkit_leg_pose(side, head(f"{side}Foot"), hips=hips))
        return out
    _clip("idle", count, pose, loop=True)


def add_walk(seconds=1.0, stride=0.9, lift=0.12, swing=22.0, root_motion=True):
    """Two steps. The body travels stride x leg length per cycle toward -Y: carried by Root
    (root motion), or in place with the planted feet sliding back at that speed."""
    head, leg = _skeleton()
    travel, count = stride * leg, round(seconds / FRAME)

    def pose(i):
        p = i / count
        root_y = -travel * p if root_motion else 0.0
        ankles, pitches = {}, {}
        for side, phase in (("Left", 0.0), ("Right", 0.5)):
            q, rest = (p + phase) % 1, head(f"{side}Foot")
            if q < 0.6:  # planted from contact in front until it leaves behind
                y, z, pitch = -0.3 * travel + travel * q, rest.z, 0.0
            else:  # swinging forward, lifted
                s = (q - 0.6) / 0.4
                y = 0.3 * travel - 0.6 * travel * s * s * (3 - 2 * s)
                z, pitch = rest.z + lift * leg * math.sin(math.pi * s), 15 * math.sin(math.pi * s)
            ankles[side], pitches[side] = (rest.x, rest.y + y + root_y, z), pitch
        hips = {"move": (0, 0, _hips_drop(head, leg, ankles, root_y))}
        root = {"move": (0, root_y, 0)}
        out = {"Root": root, "Hips": hips, "Spine": {"rotate": (3, 0, 0)}, "Head": {"rotate": (-3, 0, 0)},
               **arm("Left", swing=-swing * math.cos(math.tau * p)),
               **arm("Right", swing=swing * math.cos(math.tau * p))}
        for side in ("Left", "Right"):
            out.update(catkit_leg_pose(side, ankles[side], hips=hips, root=root, foot=(pitches[side], 0, 0)))
        return out
    _clip("walk", count, pose, loop=True)


def add_wave(seconds=1.5):
    """Plays once: the right hand waves, then the arm comes back down to the idle's pose."""
    count = round(seconds / FRAME)

    def pose(i):
        t = i / count
        up = math.sin(math.pi * min(1.0, t / 0.25) / 2) if t < 0.75 else math.cos(math.pi * (t - 0.75) / 0.5)
        sway = math.sin(math.tau * 2.5 * min(1.0, max(0.0, (t - 0.2) / 0.55))) if 0.2 < t < 0.75 else 0.0
        right = arm("Right", lift=up * 125, elbow=12 * (1 - up))
        right["RightLowerArm"] = {"rotate": (0, up * (45 + 20 * sway), 12 * (1 - up))}
        return {**right, **arm("Left"), "Head": {"rotate": (0, -4 * up, 6 * up)},
                "Chest": {"rotate": (0, -3 * up, 0)}}
    _clip("wave", count, pose, loop=False)


def add_moveset(root_motion=True):
    add_idle()
    add_walk(root_motion=root_motion)
    add_wave()
```

- **Root motion**, when the brief asks for it (or for clips a game moves the character
  by): key `Root` with the travel, as the walk does. Only Root may end a loop somewhere
  else; every other bone loops as usual, and the checks compare a loop's poses relative
  to Root. Without root motion clips stay in place and a planted foot slides back at the
  speed the game moves the character; report that speed with the clip.
- The create/refine report lists each clip's `rootTravel`; `play_model_clips` and the
  timeline show how far Root goes, and releases record it.
- Keep the shared clips shared: a character that needs a different walk gets a new clip
  name from the module (`walk_heavy`), not a private change to `walk`.

## Review

Play the clips on every character with `play_model_clips` and compare them at the same
frames: same motion, feet planted on each, nothing through the ground. Then run the
pack check, which plays each humanoid's clips on another one in Godot.
