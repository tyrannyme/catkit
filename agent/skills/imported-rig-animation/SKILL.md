---
name: imported-rig-animation
description: Key named clips such as idle, run and jump on a character that arrived already rigged - a Mixamo, Tripo, AccuRIG or VRoid GLB or FBX with its own armature - by keying its bones in blender_refine_model code. Use for any model whose skeleton CatKit did not build; catkit_add_clip cannot key its bones. Load character-animation too for what to key.
---

# Animating an imported rig

An imported character brings its own armature, skin weights and often clips.
`catkit_add_clip` keys only CatKit's own parts and skeleton: it refuses the
armature's bones, and keyed on the skinned mesh it wraps that mesh in a second rig
whose motion glTF ignores. Key the imported armature with Blender actions instead,
using the helper below in `blender_refine_model` `code`. Never call
`catkit_add_clip` or `catkit_add_skeleton` on an imported rig.

What CatKit does with them:

- Each NLA track on the armature exports as one glTF animation named after the
  track, and the create/refine result lists them as `rigClips`. An action on no
  track doesn't export. The import puts the clips it brought on tracks too, with
  none left active; delete the ones the user doesn't want (`remove_rig_clip`).
- A clip's action with a `catkit_loop` property exports with its loop flag, so the
  viewport repeats it and `play_model_clips` measures its seam. The helper sets it,
  and a GLB's flags come back on import.
- Refinements load the saved `.blend`, so clips survive later edits. Never
  `rebuild: true`: it starts from an empty scene without the import.
- The scene runs at the rate the imported clips were sampled at (Mixamo's 30 fps),
  or 24 fps for a GLB without clips. Keys snap to its whole frames; leave the rate.
- An action left active would pose the mesh that every report and preview
  measures. Every job starts with none active and the bones at rest, and the helper
  leaves them so.
- In a looping clip, a bone keyed over part of it holds its first pose until its
  first key and its last pose after its last, as in a clip that plays once.

## Read the rig first

Run this with `blender_query_model` before keying:

```python
rig = next(o for o in catkit_scene.objects if o.type == "ARMATURE")
bones = rig.data.bones
world = lambda b: rig.matrix_world @ b.head_local
print(rig.name, "scale", tuple(round(s, 4) for s in rig.scale), len(bones), "bones")
print("names", [b.name for b in bones][:4])
print("roots", [b.name for b in bones if not b.parent])
for b in bones:
    if not b.children or b.name.endswith(("Hips", "Arm", "UpLeg", "Head")):
        print(f"{b.name:32s} {tuple(round(v, 3) for v in world(b))}")
data = rig.animation_data
print("active", data and data.action and data.action.name)
print("tracks", [t.name for t in data.nla_tracks] if data else [])
top = max((o.matrix_world @ v.co).z for o in catkit_scene.objects if o.type == "MESH" for v in o.data.vertices)
neck = world(next(b for b in bones if b.name.endswith("Neck")))
print(f"height {top:.2f} m, head and ears {(top - neck.z) / top:.0%} of it")  # 30% or more: chibi
```

- **Names.** Mixamo bones are `mixamorig:Hips`, `Spine`, `Spine1`, `Spine2`,
  `Neck`, `Head`, `HeadTop_End`, then per side (`Left`, `Right`) `Shoulder`, `Arm`,
  `ForeArm`, `Hand`, `Hand{Thumb,Index,Middle,Ring,Pinky}{1-4}`, `UpLeg`, `Leg`,
  `Foot`, `ToeBase`, `Toe_End`. That is 65 bones (67 with `LeftEye`, `RightEye`).
  The prefix varies (`mixamorig1:`, `mixamorig` with no colon, none), so the helper
  looks bones up by their names without it. Tripo's `mixamo` rig option names its
  bones the Mixamo way.
- **Ends.** `HeadTop_End`, `Toe_End` and every `…4` finger bone are tips that
  deform nothing. The other 52 deform the mesh. In every clip each of them moves or
  holds a deliberate pose (character-animation): fingers may hold a fist, and an
  idle's toes stay flat on the ground, at rest, on purpose.
- **Rest pose.** Mixamo rests in a T-pose: arms straight out along ±X, palms down.
  Every clip needs a base pose that lowers the arms; without one the character runs
  with its arms out. An A-pose rig needs less.
- **Units and axes.** Mixamo armatures are often centimetres under a 0.01 object
  scale, and each export orients bones differently: one tested rig had bones along
  the limbs with the left leg's X axis mirrored, another kept every bone at the
  world's axes. So never write `pose_bone.location` or `rotation_quaternion` by
  hand. The helper converts metres and scene axes for each bone.
- **Proportions.** The last line says how much of the height is head (and ears).
  At 30% or more it's a chibi: use the run's chibi numbers and character-animation's
  chibi guidance.

## The helper

Save it once as a pack module with `pack_module` (name `rig_clips`), and import
what each clip's refinement needs from it. Poses work like `catkit_add_clip`'s:
relative to rest, `rotate` in degrees about the scene's axes (X the character's
left, −Y its front, Z up) at the bone's head, `move` in metres, and each bone
carried by its parent.

- `add_rig_clip(rig, name, keys, base=None, loop=False)` keys a whole clip and
  replaces one of the same name.
- `add_rig_keys(rig, name, keys, base=None)` adds or replaces only the bones in
  `keys` in an existing clip, such as bones added after it was made; the others keep
  their keys, and a looping clip stays cyclic. `base` applies under those bones'
  keys only.
- `leg_pose(rig, side, ankle, hips, foot=(0, 0, 0))` solves a leg: the thigh, knee
  and foot turns that put the ankle at a scene position under a Hips key, with the
  foot turned `foot` degrees from rest in scene axes. A foot that keeps its ankle
  and turn stays planted however the hips move. Use it for every clip where feet
  stand or step: run, walk, idle, landing, punch.
- `fit_hips(rig, hips, ankles)` lowers a Hips key on the frames where a leg can't
  reach its ankle, so solved feet land where asked instead of hanging short.
- `sole_roll(rig, side)` measures the foot on the skinned mesh and returns, for a
  heel strike's pitch, how far the ankle moves so the foot rocks on its own sole.

```python
"""Key clips on an imported armature: rig_bones, add_rig_clip, add_rig_keys, remove_rig_clip,
and leg_pose, fit_hips and sole_roll for feet that stay planted."""
import math
import re

import bpy
from bpy_extras import anim_utils
from mathutils import Euler, Vector


def short(name):
    """A bone's name without its rig prefix: "mixamorig1:Hips" and "mixamorigHips" -> "Hips"."""
    return re.sub(r"^.*:|^mixamorig\d*", "", name)


def _bones(rig):
    return {short(bone.name): bone.name for bone in rig.data.bones}


def _head(rig, bones, name):
    return rig.matrix_world @ rig.data.bones[bones[name]].head_local


def rig_bones(scene):
    """The one armature and its bones by short name."""
    rigs = [obj for obj in scene.objects if obj.type == "ARMATURE"]
    if len(rigs) != 1:
        raise RuntimeError(f"Expected one armature, found {[obj.name for obj in rigs]}")
    return rigs[0], _bones(rigs[0])


def turn(rotate):
    """A turn in degrees about the scene's X, Y and Z, as a 3x3 matrix."""
    return Euler([math.radians(a) for a in rotate]).to_matrix()


def remove_rig_clip(rig, name):
    data = rig.animation_data
    for track in [t for t in data.nla_tracks if t.name == name] if data else []:
        actions = {strip.action for strip in track.strips}
        data.nla_tracks.remove(track)
        for action in actions:
            if action and action.users == 0:
                bpy.data.actions.remove(action)


def rest_pose(rig):
    for pose_bone in rig.pose.bones:  # dropping an action leaves its last pose behind
        pose_bone.location = (0, 0, 0)
        pose_bone.rotation_quaternion = (1, 0, 0, 0)
        pose_bone.rotation_euler = (0, 0, 0)
        pose_bone.scale = (1, 1, 1)


def _key_bones(rig, keys, base, loop, length):
    """Key the active action: each bone's frames, over its base pose, in scene axes."""
    scene = rig.users_scene[0]
    fps = scene.render.fps / scene.render.fps_base
    for bone, frames in keys.items():
        if loop:  # cyclic curves repeat over their own keys: make each span the whole clip
            if round(frames[0][0] * fps) > 0:
                frames = [(0, frames[0][1]), *frames]
            if round(frames[-1][0] * fps) < round(length * fps):
                frames = [*frames, (length, frames[-1][1])]
        pose_bone = rig.pose.bones[bone]
        rest = rig.matrix_world.to_3x3() @ pose_bone.bone.matrix_local.to_3x3()
        axes, under = rest.normalized(), base.get(bone, {})
        pose_bone.rotation_mode = "QUATERNION"
        previous = None
        for seconds, pose in frames:
            q = (axes.inverted() @ turn(pose.get("rotate", (0, 0, 0)))
                 @ turn(under.get("rotate", (0, 0, 0))) @ axes).to_quaternion()
            if previous is not None and previous.dot(q) < 0:
                q.negate()  # the short way between neighbouring keys
            pose_bone.rotation_quaternion = previous = q
            pose_bone.location = rest.inverted() @ (
                Vector(pose.get("move", (0, 0, 0))) + Vector(under.get("move", (0, 0, 0))))
            for path in ("rotation_quaternion", "location"):
                pose_bone.keyframe_insert(path, frame=round(seconds * fps), group=bone)


def _cycle(action, slot):
    """Cyclic handles: no ease-out and ease-in at the seam."""
    for curve in anim_utils.action_get_channelbag_for_slot(action, slot).fcurves:
        if not any(modifier.type == "CYCLES" for modifier in curve.modifiers):
            curve.modifiers.new("CYCLES")
        curve.update()


def add_rig_clip(rig, name, keys, base=None, loop=False):
    """keys: {bone: [(seconds, {"rotate": (x, y, z), "move": (x, y, z)}), ...]}.
    base: {bone: pose} applied under every key, such as arms lowered from a T-pose.
    Replaces a clip of the same name."""
    remove_rig_clip(rig, name)
    base = base or {}
    length = max(frames[-1][0] for frames in keys.values())
    keys = {**{bone: [(0, {}), (length, {})] for bone in base}, **keys}
    data = rig.animation_data or rig.animation_data_create()
    data.action = action = bpy.data.actions.new(name)
    _key_bones(rig, keys, base, loop, length)
    slot = data.action_slot
    if loop:
        _cycle(action, slot)
    action["catkit_loop"] = loop  # the GLB's loop flag
    data.action = None
    track = data.nla_tracks.new()
    track.name = name
    strip = track.strips.new(name, round(action.frame_range[0]), action)
    strip.action_slot = slot
    track.mute = True
    rest_pose(rig)


def add_rig_keys(rig, name, keys, base=None):
    """Add or replace some bones' keys in the existing clip `name`, such as new tail bones;
    every other bone keeps its keys. Same keys as add_rig_clip, within the clip's length;
    base applies under the keys of the bones in `keys` only, never adding or replacing others."""
    data = rig.animation_data
    track = next((t for t in data.nla_tracks if t.name == name), None) if data else None
    if track is None or not track.strips or not track.strips[0].action:
        raise KeyError(f"No clip named {name}. Clips: {[t.name for t in data.nla_tracks] if data else []}")
    strip = track.strips[0]
    action, slot = strip.action, strip.action_slot
    scene = rig.users_scene[0]
    fps = scene.render.fps / scene.render.fps_base
    length = (strip.frame_end - strip.frame_start) / fps
    late = [bone for bone, frames in keys.items() if round(frames[-1][0] * fps) > round(length * fps)]
    if late:
        raise ValueError(f"Keys for {late} run past the clip's {length:.3f} s.")
    base = {bone: pose for bone, pose in (base or {}).items() if bone in keys}
    channels = anim_utils.action_get_channelbag_for_slot(action, slot)
    for curve in [c for c in channels.fcurves if any(c.data_path.startswith(f'pose.bones["{bone}"]') for bone in keys)]:
        channels.fcurves.remove(curve)
    loop = bool(action.get("catkit_loop"))
    data.action, data.action_slot = action, slot
    try:
        _key_bones(rig, keys, base, loop, length)
        if loop:
            _cycle(action, slot)
    finally:
        data.action = None
        rest_pose(rig)


def _aim_leg(rig, bones, side, ankle, hips):
    """Thigh and knee turns that point the leg at `ankle` under this hips pose: the thigh
    swings about X and leans about Y, so the leg still reaches it when the hips turn."""
    head = lambda name: _head(rig, bones, name)
    hip, knee, foot = head(f"{side}UpLeg"), head(f"{side}Leg"), head(f"{side}Foot")
    local = turn(hips.get("rotate", (0, 0, 0))).inverted() @ (
        ankle - head("Hips") - Vector(hips.get("move", (0, 0, 0)))) - (hip - head("Hips"))
    rest = foot - hip
    lean = math.atan2(-local.x, -local.z) - math.atan2(-rest.x, -rest.z)
    flat = lambda v: Vector((0, v.y, -math.hypot(v.x, v.z)))  # into the leg's own plane
    angle = lambda v: math.atan2(v.y, -v.z)  # 0 straight down, + toward the back
    a, b = (knee - hip).length, (foot - knee).length
    d = min(flat(local).length, (a + b) * 0.999)
    thigh = angle(flat(local)) - math.acos((a * a + d * d - b * b) / (2 * a * d))
    bend = math.pi - math.acos((a * a + b * b - d * d) / (2 * a * b))
    rest_thigh = angle(flat(knee - hip))
    knee_turn = bend - (angle(flat(foot - knee)) - rest_thigh)
    return (math.degrees(thigh - rest_thigh), math.degrees(lean), 0), (math.degrees(knee_turn), 0, 0)


def leg_pose(rig, side, ankle, hips, foot=(0, 0, 0)):
    """Turns for {side}UpLeg, {side}Leg and {side}Foot (by short name) that put the ankle at
    `ankle` (scene metres) under the Hips key `hips` ({"rotate", "move"}), with the foot turned
    `foot` degrees from rest in the scene's axes whatever the leg above it does: (pitch, 0, 0)
    lifts the heel, (0, 0, heading) turns the toes left. Feet that keep their ankle and turn
    stay planted however the hips move."""
    bones = _bones(rig)
    head = lambda name: _head(rig, bones, name)
    hip, knee, ankle_rest = head(f"{side}UpLeg"), head(f"{side}Leg"), head(f"{side}Foot")
    hips_turn = turn(hips.get("rotate", (0, 0, 0)))
    goal = Vector(ankle)
    for _ in range(3):  # corrected by where the ankle lands: legs that splay at rest need it
        thigh, knee_turn = _aim_leg(rig, bones, side, goal, hips)
        upper = hips_turn @ turn(thigh)
        reached = (head("Hips") + Vector(hips.get("move", (0, 0, 0))) + hips_turn @ (hip - head("Hips"))
                   + upper @ (knee - hip) + upper @ turn(knee_turn) @ (ankle_rest - knee))
        goal = goal + (Vector(ankle) - reached)
    chain = hips_turn @ turn(thigh) @ turn(knee_turn)
    foot_turn = (chain.inverted() @ turn(foot)).to_euler()
    return {f"{side}UpLeg": thigh, f"{side}Leg": knee_turn,
            f"{side}Foot": tuple(math.degrees(a) for a in foot_turn)}


def fit_hips(rig, hips, ankles, reach=0.995):
    """The Hips key `hips`, lowered on frames where a leg can't reach its ankle in `ankles`
    ({side: scene position}) at `reach` of its full length, so solved feet land where asked."""
    bones = _bones(rig)
    head = lambda name: _head(rig, bones, name)
    move, hips_turn = Vector(hips.get("move", (0, 0, 0))), turn(hips.get("rotate", (0, 0, 0)))
    drop = 0.0
    for side, ankle in ankles.items():
        knee = head(f"{side}Leg")
        length = reach * ((knee - head(f"{side}UpLeg")).length + (head(f"{side}Foot") - knee).length)
        hip = head("Hips") + move + hips_turn @ (head(f"{side}UpLeg") - head("Hips"))
        d = Vector(ankle) - hip
        across = math.hypot(d.x, d.y)
        if d.length > length > across:
            drop = max(drop, -d.z - math.sqrt(length * length - across * across))
    return {**hips, "move": (move.x, move.y, move.z - drop)}


def sole_roll(rig, side):
    """For a heel strike: a function of the foot's pitch (degrees, - lifts the toes) giving how
    far its ankle moves from rest so the foot rocks on its own sole. The sole point lowest at
    that pitch, read from the skinned mesh, sits on the ground where it rests: a flat heel
    turns on its back edge, a rocker sole rolls along its curve."""
    bones = _bones(rig)
    ankle = _head(rig, bones, f"{side}Foot")
    feet = {f"{side}Foot", f"{side}ToeBase", f"{side}Toe_End"}
    sole = []
    for obj in rig.users_scene[0].objects:
        if obj.type == "MESH" and any(m.type == "ARMATURE" and m.object == rig for m in obj.modifiers):
            names = {group.index: short(group.name) for group in obj.vertex_groups}
            sole += [obj.matrix_world @ v.co - ankle for v in obj.data.vertices
                     if v.groups and names[max(v.groups, key=lambda g: g.weight).group] in feet]
    if not sole:
        raise RuntimeError(f"No vertices are weighted mostly to {side}Foot or {side}ToeBase.")
    ground = min(p.z for p in sole)  # below the ankle

    def roll(pitch):
        pitched = turn((pitch, 0, 0))
        low = min(sole, key=lambda p: (pitched @ p).z)
        return Vector((low.x, low.y, ground)) - pitched @ low
    return roll
```

## Directions on a T-pose rig

In the scene's axes, relative to rest. A child's numbers are about its rest axes
carried by its parent, so a forearm bends about its T-pose axis whichever way the
upper arm points.

| Bone                     | + about X                      | + about Y             | + about Z                                  |
| ------------------------ | ------------------------------ | --------------------- | ------------------------------------------ |
| Hips, Spines, Neck, Head | leans forward                  | tilts to its left     | turns to its left                          |
| UpLeg                    | swings back (−X kicks forward) | foot toward its right | twists: toes turn left                     |
| Leg (knee)               | bends; never −                 | –                     | –                                          |
| Foot, ToeBase            | toes down                      | rolls the sole        | toes turn left                             |
| LeftArm, LeftShoulder    | twists (avoid)                 | lowers; −Y raises     | swings back; −Z forward                    |
| RightArm, RightShoulder  | twists (avoid)                 | raises; −Y lowers     | swings forward; −Z back                    |
| LeftForeArm              | twists (avoid)                 | bends down            | bends back; **−Z bends the elbow forward** |
| RightForeArm             | twists (avoid)                 | bends up              | **+Z bends the elbow forward**             |
| Left fingers (…1–3)      | –                              | curls (palm down)     | fans sideways                              |
| Right fingers (…1–3)     | –                              | uncurls; **−Y curls** | fans sideways                              |

A key's `rotate` turns after the base pose, so once `base` lowers an arm with Y, its
keys swing it with X: +X back, −X forward, for both arms. Probe any rig, or a bone
that isn't in the table, before keying (`blender_query_model`):

```python
import math
import re

from mathutils import Euler

rig = next(o for o in catkit_scene.objects if o.type == "ARMATURE")
words = (("left", "right"), ("back", "forward"), ("up", "down"))
for name in ("LeftArm", "LeftForeArm", "LeftUpLeg", "LeftFoot", "Spine"):
    bone = next(b for b in rig.data.bones if re.sub(r"^.*:|^mixamorig\d*", "", b.name) == name)
    tip = bone.children[0].head_local if bone.children else bone.tail_local
    v = rig.matrix_world.to_3x3() @ (tip - bone.head_local)
    for axis in range(3):
        d = Euler([math.radians(30) if i == axis else 0 for i in range(3)]).to_matrix() @ v - v
        i = max(range(3), key=lambda k: abs(d[k]))
        moves = "twists about its length" if d.length < 0.1 * v.length else "moves its tip " + words[i][d[i] < 0]
        print(name, "+" + "XYZ"[axis], moves)
```

## A run, keyed from foot positions

Planted feet must slide back at exactly the speed the game moves the character,
in a straight line, without turning. Solve each leg from where its ankle should be,
every frame, and each foot's turn from the whole chain above it, and the feet stay
planted with no IK in the game. This run is tested on a 1 m chibi and 1.8 m Mixamo
characters; its stride scales with leg length.

- **Proportions.** The chibi numbers (lean 14°, arm swing 55°, stride ±0.45 legs)
  read as a run at game size on a 1 m character, where the adult numbers (10°, 40°,
  ±0.4), right for 1.6–1.8 m, read as a jog. Set `CHIBI` from the rig read.
- **Heel strike.** The foot lands toes up (`STRIKE`) and rocks onto its sole about
  the sole point that touches the ground at each pitch, which `sole_roll` reads from
  the mesh. Don't pivot about the ankle (the heel sinks) or a fixed heel point: a
  rocker sole, curved up at the back, floats or sinks on one. Toe-off pivots on the
  toe joint, with the toes bent back to stay flat; a rig without toe bones rocks onto
  the tips of its sole instead.
- **Bounce.** The hips are lowest at mid-stance and highest mid-flight: twice a
  cycle, lagging half a stance (`DUTY / 2`). `fit_hips` drops them further where a
  leg can't reach, usually at contact.
- **Knees.** The swing knee folds to 120–135° as the heel kicks up. That's a run's
  drive, past character-animation's ~110° for held poses: check its frame.

```python
import math

from mathutils import Vector
from rig_clips import add_rig_clip, fit_hips, leg_pose, rig_bones, sole_roll, turn

rig, B = rig_bones(catkit_scene)
fps = catkit_scene.render.fps / catkit_scene.render.fps_base
head = lambda bone: rig.matrix_world @ rig.data.bones[B[bone]].head_local
LEG = (head("LeftUpLeg") - head("LeftFoot")).length
CHIBI = True                           # head 30-40% of the height: bigger angles read at game size
LEAN, SWING, STRIDE = (14, 55, 0.45) if CHIBI else (10, 40, 0.4)  # degrees, degrees, legs
CYCLE = 0.42                           # seconds for two steps
N = round(CYCLE * fps)                 # keys: one per frame
DUTY = 0.38                            # share of the cycle a foot is planted; < 0.5 flies
FRONT, BACK = -STRIDE * LEG, STRIDE * LEG  # planted toe travel; front is -Y
LIFT, STRIKE = 0.36 * LEG, 12          # swing ankle peak; toes up at heel strike, degrees
SPEED = (BACK - FRONT) / (DUTY * N / fps)
ROLL = {side: sole_roll(rig, side) for side in ("Left", "Right")}
print(f"run: {N / fps:.3f} s cycle; the game moves the character {SPEED:.2f} m/s at 1x playback")


def planted(t, side):
    """Ankle and sole pitch (+ heel up) at t of the stance; the foot slides back at SPEED."""
    sole = 35 * max(0.0, (t - 0.55) / 0.45) ** 2 - STRIKE * max(0.0, 1 - t / 0.15)
    slide = Vector((0, FRONT + (BACK - FRONT) * t, 0))
    if sole < 0 or f"{side}ToeBase" not in B:  # heel strike, or a foot without toe bones:
        return head(f"{side}Foot") + slide + ROLL[side](sole), sole  # rock on its own sole
    toe = head(f"{side}ToeBase")  # toe-off: heel up, pivoting on the toes, which stay flat
    return toe + slide + turn((sole, 0, 0)) @ (head(f"{side}Foot") - toe), sole


def foot_path(phase, side):
    """Ankle, sole pitch and toe bend; this foot lands at phase 0."""
    if phase < DUTY:
        ankle, sole = planted(phase / DUTY, side)
        return ankle, sole, -max(0.0, sole)  # toes stay flat while the heel peels
    t = (phase - DUTY) / (1 - DUTY)
    s = t * t * (3 - 2 * t)
    lift = LIFT * math.sin(math.pi * t ** 0.7)  # heel kicks up early, then the knee drives
    ankle = planted(1, side)[0].lerp(planted(0, side)[0], s) + Vector((0, 0, lift))
    return ankle, 35 - (35 + STRIKE) * s, -35 * (1 - s)  # toes relax from the push-off


def wave(phase, lag=0.0, twice=False):  # +1 when the left leg is furthest forward
    return math.cos(math.tau * (2 if twice else 1) * (phase - lag))


keys = {}
def key(bone, seconds, rotate=(0, 0, 0), move=(0, 0, 0)):
    keys.setdefault(B[bone], []).append((seconds, {"rotate": tuple(rotate), "move": tuple(move)}))

for f in range(N + 1):  # a key on every frame: the legs are solved, not eased
    phase, t = (f % N) / N, f / fps
    feet = {side: foot_path((phase + offset) % 1, side) for side, offset in (("Left", 0.0), ("Right", 0.5))}
    # Lowest at mid-stance, highest mid-flight: twice a cycle, lagging half a stance.
    hips = {"move": (0, 0, LEG * (-0.09 - 0.06 * wave(phase, DUTY / 2, twice=True))),
            "rotate": (LEAN, 0, -7 * wave(phase))}                # left hip forward
    hips = fit_hips(rig, hips, {side: foot[0] for side, foot in feet.items()})  # never overreach
    key("Hips", t, **hips)
    chest = 4.2 * wave(phase, 0.1)                       # counter-turn, a frame late
    for name in ("Spine", "Spine1", "Spine2"):
        key(name, t, rotate=(1, 0, chest))
    facing = -7 * wave(phase) + 3 * chest                # cancel it so the head looks ahead
    key("Neck", t, rotate=(-3, 0, -facing / 2))
    key("Head", t, rotate=(-LEAN + 2 * wave(phase, 0.25, twice=True), 0, -facing / 2))
    for side, sign in (("Left", 1), ("Right", -1)):
        ankle, sole, toe = feet[side]
        for bone, rotate in leg_pose(rig, side, ankle, hips, foot=(sole, 0, 0)).items():
            key(bone, t, rotate=rotate)                  # the foot keeps facing ahead
        if f"{side}ToeBase" in B:
            key(f"{side}ToeBase", t, rotate=(toe, 0, 0))
        swing = SWING * sign * wave(phase, 0.05)         # + back: opposite its leg, a bit late
        key(f"{side}Shoulder", t, rotate=(0, 0, sign * 0.2 * swing))
        key(f"{side}Arm", t, rotate=(swing, 0, 0))
        key(f"{side}ForeArm", t, rotate=(0, 0, -sign * 15 * (1 - sign * wave(phase, 0.1))))
        key(f"{side}Hand", t, rotate=(0, sign * 10 * wave(phase, 0.15), 0))

base = {}  # under every key: arms down from the T-pose, elbows bent, loose fists
for side, sign in (("Left", 1), ("Right", -1)):
    base[B[f"{side}Arm"]] = {"rotate": (0, sign * 70, 0)}
    base[B[f"{side}ForeArm"]] = {"rotate": (0, 0, -sign * 60)}
    for finger in ("Index", "Middle", "Ring", "Pinky"):
        for n in (1, 2, 3):
            base[B[f"{side}Hand{finger}{n}"]] = {"rotate": (0, sign * 55, 0)}
    for n in (1, 2, 3):
        base[B[f"{side}HandThumb{n}"]] = {"rotate": (0, sign * 15, -sign * 20)}
add_rig_clip(rig, "run", keys, base=base, loop=True)
```

For a pose-to-pose clip (jump, punch, land) give each bone a few keys at the
extremes instead and let the curves ease between them; `base` holds the arms and
hands. Wherever a foot stays on the ground through it, key that leg every frame
with `leg_pose` from the foot's fixed ankle, as the idle below does: hips eased
between a few keys would otherwise drag the feet with them. Key each clip in its
own refinement: `edits` to that script rerun it on the parent's scene, and
`add_rig_clip` with an existing name replaces that clip.

## An idle with planted feet

The weight shifts onto one leg, the free hip drops, the chest breathes and the head
looks around, while both feet stay exactly where they stand: each leg is solved
every frame from its foot's fixed ankle and heading. The toes hold their rest pose,
flat on the ground.

```python
import math

from mathutils import Vector
from rig_clips import add_rig_clip, leg_pose, rig_bones

rig, B = rig_bones(catkit_scene)
fps = catkit_scene.render.fps / catkit_scene.render.fps_base
head = lambda bone: rig.matrix_world @ rig.data.bones[B[bone]].head_local
LENGTH = 3.0                                   # seconds: two breaths, one slow sway
N = round(LENGTH * fps)
# Where each foot stands for the whole clip: ankle and heading (+ toes turn left).
FEET = {"Left": (head("LeftFoot"), 0), "Right": (head("RightFoot") + Vector((0, -0.02, 0)), -10)}


def ease(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def look(t):
    """Head turn, + to its left: ahead, left, right, ahead."""
    marks = [(0, 0), (0.45, 0), (0.85, 14), (1.35, 14), (1.75, -12), (2.3, -12), (2.7, 0), (3, 0)]
    for (t0, a0), (t1, a1) in zip(marks, marks[1:]):
        if t0 <= t <= t1:
            return a0 + (a1 - a0) * ease((t - t0) / (t1 - t0))
    return 0


keys = {}
def key(bone, seconds, rotate=(0, 0, 0), move=(0, 0, 0)):
    keys.setdefault(B[bone], []).append((seconds, {"rotate": tuple(rotate), "move": tuple(move)}))

for f in range(N + 1):  # per frame: the legs are solved from the feet
    t = f / fps
    breath = math.sin(math.tau * t / 1.5)       # + inhale
    sway = math.sin(math.tau * t / LENGTH)      # drift over the weight leg
    turn = look(t)
    hips = {"move": (0.016 + 0.004 * sway, 0, -0.010 - 0.002 * breath),  # weight over the left foot
            "rotate": (1.5, -4 - sway, 3 + 1.5 * sway)}                   # the free hip drops
    key("Hips", t, **hips)
    key("Spine", t, rotate=(-0.6 * breath, 2, -1.5))                     # the chest counters the hips
    key("Spine1", t, rotate=(-1.0 * breath, 1.5, -1 + 0.15 * turn))
    key("Spine2", t, rotate=(-1.6 * breath, 1, -0.5 + 0.2 * turn))
    key("Neck", t, rotate=(0.8 * breath, -1.5, 0.3 * turn))
    key("Head", t, rotate=(breath, -2 + 0.15 * turn, 0.45 * turn - 1.5))
    for side, sign in (("Left", 1), ("Right", -1)):
        ankle, heading = FEET[side]
        for bone, rotate in leg_pose(rig, side, ankle, hips, foot=(0, 0, heading)).items():
            key(bone, t, rotate=rotate)
        lag = math.sin(math.tau * (t - 0.12) / 1.5)  # the arms trail the breath
        key(f"{side}Shoulder", t, rotate=(0, -sign * 2 * breath, 0))
        key(f"{side}Arm", t, rotate=(1.5 * lag + (2 if side == "Left" else -1), 0, 0))
        key(f"{side}ForeArm", t, rotate=(0, 0, -sign * 2 * lag))
        key(f"{side}Hand", t, rotate=(0, sign * 3 * lag, 0))

base = {}  # arms relaxed at the sides, soft elbows, loosely curled hands
for side, sign in (("Left", 1), ("Right", -1)):
    base[B[f"{side}Arm"]] = {"rotate": (0, sign * 68, 0)}
    base[B[f"{side}ForeArm"]] = {"rotate": (0, 0, -sign * 22)}
    for i, finger in enumerate(("Index", "Middle", "Ring", "Pinky")):
        for n in (1, 2, 3):
            base[B[f"{side}Hand{finger}{n}"]] = {"rotate": (0, sign * (18 + 5 * i), 0)}
    for n in (1, 2, 3):
        base[B[f"{side}HandThumb{n}"]] = {"rotate": (0, sign * 8, -sign * 10)}
add_rig_clip(rig, "idle", keys, base=base, loop=True)
```

## Parts without bones

A Mixamo auto-rig gives a tail, ears, hair or a skirt no bones of their own: each
vertex follows the bones it's weighted to. Pick the part as a connected piece and
read which bones it rides first (`blender_query_model`):

```python
from rig_clips import rig_bones

rig, B = rig_bones(catkit_scene)
body = next(o for o in catkit_scene.objects if o.type == "MESH" and o.find_armature() == rig)
part = catkit_mesh_part(body, seed=(0.35, 0.29, 0.28))  # any point on the part, such as its tip
print(len(part), "vertices; they ride", part.weights())
```

`catkit_mesh_part(mesh, seed, within=None, weld=0.0001)` returns the piece of the
mesh joined to the vertex nearest `seed` (a scene point or a vertex index). Vertices
within `weld` metres count as joined, because Tripo's GLBs arrive split into a piece
per face. If the part is welded to the body, the piece is the whole body: pass
`within`, a function of a scene position, and the piece grows only through vertices
it accepts. Check the count before changing weights: a part over half the mesh is
the body, and handing it to a chain makes the body swing as a tail. Never pick a part by a position box alone: one around the tail takes the
skirt behind the hips too, and moving those vertices tears the skirt.

- **Ride along**, when the part is weighted to the bone it should follow, such as
  ears and hair to the head or a short tail to the hips: leave it, and let the head
  lag and bob so it moves with it. Weighted to a limb instead, as a tail tip on
  `LeftUpLeg` is, it swings with that thigh; give it bones (below).
- **A separate rigid piece** (a bell, a hair clip) can be its own object parented
  to a bone (`obj.parent = rig`, `obj.parent_type = "BONE"`, `obj.parent_bone =
name`). Don't cut skinned parts off the body for this.
- **Add bones** for a part that should swing, such as a tail or long hair, or that
  follows the wrong bone. This changes the rig, so ask the user first.
  `catkit_add_bone_chain` adds a chain and hands the part's vertices over to it by
  position along the chain (`blender_refine_model` `code`, before keying it):

```python
from rig_clips import rig_bones

rig, B = rig_bones(catkit_scene)
body = next(o for o in catkit_scene.objects if o.type == "MESH" and o.find_armature() == rig)
# Points along the part's centre line, from where it meets the body to its tip, read from
# the mesh with blender_query_model (scene metres).
POINTS = [(0.00, 0.01, 0.28), (0.09, 0.05, 0.28), (0.19, 0.11, 0.255), (0.30, 0.15, 0.27), (0.35, 0.29, 0.28)]
tail = catkit_mesh_part(body, seed=POINTS[-1])  # the piece the tip is on
print(len(tail), "tail vertices; they ride", tail.weights())
if len(tail) > len(body.data.vertices) / 2:  # welded to the body: the piece is the body
    raise RuntimeError(f"The tail piece has {len(tail)} of {len(body.data.vertices)} vertices; "
                       "cut it off with catkit_mesh_part's within.")
catkit_add_bone_chain(rig, B["Hips"], POINTS, mesh=body, name="Tail", weights="chain", part=tail)
```

`catkit_add_bone_chain(rig, parent_bone, points, mesh=None, name="Chain", names=None,
weights="auto", radius=None, part=None)` adds one bone per pair of `points` (scene
metres, so a rig in centimetres under a 0.01 scale works unchanged), the first parented
to `parent_bone`, and returns the bone names (`Tail1`, `Tail2`, `Tail3`; a name the rig
already has, with or without its prefix, gets `.001`). `mesh` is a mesh, a list, or
`None` for every mesh skinned to the rig.

- `weights="chain"` hands every vertex `part` picks wholly to the chain, by position
  along it, each blended from its bone to the next. Give it a `catkit_mesh_part`.
- `weights="auto"` instead takes the vertices within `radius` metres of the chain
  (default 0.3 of its length), blended with their old weights: the root stays with the
  parent, and the pull fades out toward `radius`. It suits a tail or ears without a
  `part` function; give `radius` for a thick or thin part.
- `weights="none"` adds the bones only.

Either way the vertices it touches end with at most four bones summing to 1, as glTF
holds, and no other vertex changes. The new bones don't exist in the clips already on
the rig: key them into those clips with `add_rig_keys`, each bone lagging the one
before it by 1–2 frames (2–4 on a chibi) and swinging 1.3× wider (character-animation).
Clips made later key them with `add_rig_clip` like any other bone.

```python
import math

from rig_clips import add_rig_keys, rig_bones

rig, B = rig_bones(catkit_scene)  # read again: B holds the new bones now
fps = catkit_scene.render.fps / catkit_scene.render.fps_base
TAIL = [B[f"Tail{i}"] for i in (1, 2, 3, 4)]
for clip, swing, lift in (("run", 8, 4), ("idle", 4, 2)):
    strip = rig.animation_data.nla_tracks[clip].strips[0]
    n = round(strip.frame_end - strip.frame_start)  # the clip's frames
    keys = {}
    for f in range(n + 1):
        for i, bone in enumerate(TAIL):  # each 2 frames behind the one before, 1.3x wider
            sway = math.cos(math.tau * (f - 2 * (i + 1)) / n)      # once a loop, with the hips' turn
            bob = math.cos(2 * math.tau * (f - 2 * (i + 1)) / n)   # twice, with the bounce or breath
            keys.setdefault(bone, []).append((f / fps, {"rotate": (lift * 1.3 ** i * bob, 0, swing * 1.3 ** i * sway)}))
    add_rig_keys(rig, clip, keys)  # the clip's other bones keep their keys
```

## Check the pose

`blender_query_model` evaluates clips without saving. Print what the eye can't
judge from frames: the skinned mesh against the ground, planted feet, the loop seam
and the bones that move. It reads the deformed mesh every frame, so it catches a
sole that sinks or floats a few millimetres, which the bones alone don't show.

```python
import math
import re

import numpy as np
from mathutils import Matrix

CLIPS = ["run"]  # the clips to check
rig = next(o for o in catkit_scene.objects if o.type == "ARMATURE")
short = lambda name: re.sub(r"^.*:|^mixamorig\d*", "", name)
B = {short(b.name): b.name for b in rig.data.bones}
fps = catkit_scene.render.fps / catkit_scene.render.fps_base
meshes = [o for o in catkit_scene.objects if o.type == "MESH"
          and any(m.type == "ARMATURE" and m.object == rig for m in o.modifiers)]
deforming, feet = set(), {"Left": [], "Right": []}  # feet: (mesh, vertex) each foot carries most
for n, obj in enumerate(meshes):
    names = {g.index: g.name for g in obj.vertex_groups}
    for v in obj.data.vertices:
        deforming |= {names[g.group] for g in v.groups if g.weight > 0 and names[g.group] in rig.data.bones}
        top = short(names[max(v.groups, key=lambda g: g.weight).group]) if v.groups else ""
        for s in feet:
            if top in (f"{s}Foot", f"{s}ToeBase", f"{s}Toe_End"):
                feet[s].append((n, v.index))


def skinned():
    """Every skinned mesh's vertices in scene metres, as the current frame deforms them."""
    graph, out = bpy.context.evaluated_depsgraph_get(), []
    for obj in meshes:
        evaluated = obj.evaluated_get(graph)
        mesh = evaluated.to_mesh()
        co = np.empty(len(mesh.vertices) * 3)
        mesh.vertices.foreach_get("co", co)
        evaluated.to_mesh_clear()
        m = np.array(evaluated.matrix_world)
        out.append(co.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3])
    return out


def knee(side):
    upper, lower = rig.pose.bones[B[f"{side}UpLeg"]], rig.pose.bones[B[f"{side}Leg"]]
    return math.degrees((upper.tail - upper.head).angle(lower.tail - lower.head))


ground = min(c[:, 2].min() for c in skinned())  # at rest, where every job starts
for track in rig.animation_data.nla_tracks:
    if track.name not in CLIPS:
        continue
    for b in rig.pose.bones:  # bones the clip doesn't key stay at rest, not in the last clip's pose
        b.matrix_basis = Matrix()
    rig.animation_data.action = action = track.strips[0].action
    first, last = (round(f) for f in action.frame_range)
    moving, posed, rows, knees = set(), set(), [], []
    for frame in range(first, last + 1):
        catkit_scene.frame_set(frame)
        basis = {b.name: b.matrix_basis.copy() for b in rig.pose.bones}
        posed |= {n for n, m in basis.items() if m.to_quaternion().angle > 0.02
                  or m.translation.length * rig.matrix_world.to_scale().x > 0.002}
        if frame == first:
            start, start_at = basis, {b.name: rig.matrix_world @ b.tail for b in rig.pose.bones}
        moving |= {n for n, m in basis.items() if (start[n].inverted() @ m).to_quaternion().angle > 0.02}
        verts = skinned()
        row = {"low": min(c[:, 2].min() for c in verts) - ground}
        for s in feet:
            sole = np.array([verts[n][i] for n, i in feet[s]])
            foot = rig.pose.bones[B[f"{s}Foot"]]  # its toe joint: ToeBase's head, or the foot's end
            toe = rig.matrix_world @ (rig.pose.bones[B[f"{s}ToeBase"]].head if f"{s}ToeBase" in B else foot.tail)
            ahead = toe - rig.matrix_world @ foot.head
            row[s] = (sole, int(sole[:, 2].argmin()), toe.x, math.degrees(math.atan2(ahead.x, -ahead.y)))
        rows.append(row)
        knees.append(max(knee("Left"), knee("Right")))
    gap = max((start_at[b.name] - rig.matrix_world @ b.tail).length for b in rig.pose.bones)
    deep = max(range(len(knees)), key=knees.__getitem__)
    print(f"{track.name}: {(last - first) / fps:.2f} s, {len(deforming & moving)} deforming bones move, "
          f"{len(deforming & posed - moving)} hold a pose, end-start gap {gap * 100:.1f} cm")
    print("  never off rest:", sorted(short(n) for n in deforming - posed) or "none")
    print(f"  deepest knee {knees[deep]:.0f} deg at {deep / fps:.2f} s")
    step = max(1, round(len(rows) / 24))  # long clips: every few frames
    show = lambda values: " ".join(values[::step])
    print(f"  every {step} frame(s) from {first}")
    print("  lowest mm   ", show([f"{r['low'] * 1000:+.0f}" for r in rows]))
    for s in feet:
        # The foot's lowest vertex, followed to the next frame: on the ground it moves at the clip's speed.
        slip = [(b[s][0][a[s][1]][1] - a[s][0][a[s][1]][1]) * fps for a, b in zip(rows, rows[1:])]
        print(f"  {s:5s} sole mm ", show([f"{(r[s][0][:, 2].min() - ground) * 1000:+.0f}" for r in rows]))
        print(f"  {s:5s} sole y/s", show([f"{v:+.2f}" for v in slip]))
        print(f"  {s:5s} toe x   ", show([f"{r[s][2]:+.3f}" for r in rows]))
        print(f"  {s:5s} heading ", show([f"{r[s][3]:+.0f}" for r in rows]))
    rig.animation_data.action = None
```

- `lowest mm` is the whole skinned mesh against the ground it stood on at rest:
  never below −3 on any frame.
- While a foot is planted its `sole mm` (its lowest point) stays within ±3 of 0,
  through the heel strike and toe-off too; in flight it's above.
- `sole y/s` follows the foot's lowest vertex to the next frame: on frames where the
  foot is down at both ends it matches the clip's speed (0 for an idle) within about
  15%; the frames where the heel rolls or the toes peel vary most.
- While planted, `toe x` holds within ±5 mm and `heading` holds.
- A loop's end-start gap is under 0.5 cm.
- `never off rest` lists deforming bones that neither move nor hold a pose. Each must
  be deliberate, such as an idle's flat toes; anything else is a forgotten bone.
- `deepest knee` gives the fold and its time. Over ~110° in a held pose or a
  landing, unfold it. In a run's swing, 120–135° is fine if the skinned knee holds
  its volume at that time: the calf may press into the thigh but not pass through
  it, and the clothes over the knee and seat stretch without tearing.

Then call `play_model_clips` and judge the frames from the front three-quarter and
the side.

### When clips can't be played

`play_model_clips`, and the review that marks an animated model ready, play the clips in
CatKit's viewport, in an open studio or a headless browser. Where there is neither, the
review comes back unavailable and `unplayed`, not revise: nothing is wrong with the model,
so don't revise it. Clips must be played before a model can be ready, so it stays in
progress whatever the agent setup says about unavailable reviews (unless the user skipped
review for the task); the error says what to install, and then review again. Meanwhile run
the pose check, whose numbers hold without the viewport, and tell the user the clips
haven't been played. If you can open
image files, render frames in `blender_query_model` to a folder you can read (its own
work folder is deleted after the job) and judge them as you would the playback:

```python
import os

from mathutils import Vector

CLIP, OUT, FRAMES = "run", "/tmp/catkit-frames", 4  # a folder you can open; frames to show
os.makedirs(OUT, exist_ok=True)
rig = next(o for o in catkit_scene.objects if o.type == "ARMATURE")
strip = rig.animation_data.nla_tracks[CLIP].strips[0]
rig.animation_data.action = strip.action
scene = catkit_scene
scene.render.engine, scene.cycles.samples = "CYCLES", 8
scene.render.resolution_x = scene.render.resolution_y = 384
scene.world = bpy.data.worlds.new("frames")
scene.world.color = (0.5, 0.5, 0.5)
scene.camera = camera = bpy.data.objects.new("frames", bpy.data.cameras.new("frames"))
sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
sun.rotation_euler = (0.7, 0.2, 0.6)
for obj in (camera, sun):
    scene.collection.objects.link(obj)
meshes = [o for o in scene.objects if o.type == "MESH"]
corners = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
centre = sum(corners, Vector()) / len(corners)
size = max((c - centre).length for c in corners)
start, end = round(strip.frame_start), round(strip.frame_end)
for i in range(FRAMES):
    frame = start + round(i * (end - start) / FRAMES)
    scene.frame_set(frame)
    for view, toward in (("side", (1, 0, 0.15)), ("front3q", (-0.6, -1, 0.3))):
        camera.location = centre + Vector(toward).normalized() * size * 2.6
        camera.rotation_euler = (centre - camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = f"{OUT}/{CLIP}-{frame:03d}-{view}.png"
        bpy.ops.render.render(write_still=True, scene=scene.name)
print("frames in", OUT, sorted(os.listdir(OUT)))
```
