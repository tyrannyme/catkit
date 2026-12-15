"""Animation clips: rigid parts moved at joints, and meshes bent by a skeleton.

Asset code describes clips with catkit_add_clip and a skeleton with
catkit_add_skeleton. Both are saved on the scene, and before export the job builds
a hidden armature: one bone per part at its origin, each part parented to its bone,
the skeleton's bones with the skinned meshes bound to them, and one action per clip
on its own NLA track. The rig is derived, so every job takes it apart first and the
asset code always sees plain parented parts and unbound meshes.
"""

import contextlib
import json
import math
import re
import struct

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector, kdtree

CATKIT_RIG_PROPERTY = "catkit_rig"
CATKIT_CLIPS_PROPERTY = "catkit_clips"
CATKIT_SKELETON_PROPERTY = "catkit_skeleton"
# On an action keyed on an armature the asset brought: whether its clip loops.
CATKIT_LOOP_PROPERTY = "catkit_loop"
# On a skinned mesh: "auto" when the rig made its weights, "hand" when its own vertex groups are them.
CATKIT_SKIN_PROPERTY = "catkit_skin"
_CLIP_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,39}$")
_CHANNELS = ("move", "rotate", "scale")
# An expression moves a vertex if it takes it this far, in metres.
_EXPRESSION_MOVED = 0.0001
# Fewer moved vertices than this can't bend paint or a lid cleanly.
_EXPRESSION_FEW = 12


def catkit_saved_clips(scene):
    """The clips saved on the scene, by name."""
    try:
        clips = json.loads(scene.get(CATKIT_CLIPS_PROPERTY) or "{}")
    except (TypeError, ValueError):
        return {}
    return clips if isinstance(clips, dict) else {}


def catkit_saved_skeleton(scene):
    """The skeleton saved on the scene, or None."""
    try:
        skeleton = json.loads(scene.get(CATKIT_SKELETON_PROPERTY) or "null")
    except (TypeError, ValueError):
        return None
    return skeleton if isinstance(skeleton, dict) and skeleton.get("bones") else None


def _vector(value, label, scale=False):
    if scale and isinstance(value, (int, float)):
        value = (value, value, value)
    if not isinstance(value, (list, tuple)) or len(value) != 3:
        raise ValueError(f"{label} must be three numbers" + (" or one number." if scale else "."))
    numbers = [float(item) for item in value]
    if not all(math.isfinite(item) for item in numbers):
        raise ValueError(f"{label} must be finite.")
    if scale and any(item <= 0 for item in numbers):
        raise ValueError(f"{label} must be positive.")
    return numbers


def _pose(pose, label):
    if not isinstance(pose, dict):
        raise ValueError(f"{label} must be a dict with move, rotate and/or scale.")
    unknown = sorted(set(pose) - set(_CHANNELS))
    if unknown:
        raise ValueError(f"{label} has unknown channels {unknown}; use move, rotate and scale.")
    return {channel: _vector(value, f"{label} {channel}", scale=channel == "scale")
            for channel, value in pose.items()}


_REST = {"move": [0.0, 0.0, 0.0], "rotate": [0.0, 0.0, 0.0], "scale": [1.0, 1.0, 1.0]}


def _channel(pose, channel):
    return pose.get(channel, _REST[channel])


def _expression_keys(name, expressions):
    """Check a clip's expression keys: {expression: [(seconds, weight), ...]}."""
    if not isinstance(expressions, dict):
        raise ValueError(f"Clip {name}: expressions must be {{expression name: [(seconds, weight), ...]}}.")
    checked = {}
    for expression, frames in expressions.items():
        label = f"Clip {name}, expression {expression}"
        if not isinstance(frames, (list, tuple)) or len(frames) < 2:
            raise ValueError(f"{label} needs at least two (seconds, weight) keys.")
        keys = []
        for frame in frames:
            if not isinstance(frame, (list, tuple)) or len(frame) != 2:
                raise ValueError(f"{label}: each key is (seconds, weight).")
            time, weight = float(frame[0]), float(frame[1])
            if not math.isfinite(time) or time < 0:
                raise ValueError(f"{label}: key times must be seconds from 0.")
            if keys and time <= keys[-1][0]:
                raise ValueError(f"{label}: key times must increase.")
            if not 0 <= weight <= 1:
                raise ValueError(f"{label}: weights run from 0 to 1.")
            keys.append([time, weight])
        checked[expression] = keys
    return checked


def _turns(frames):
    """How many whole turns a part makes about each axis from its first key to its last, or
    None when it ends in another pose."""
    change = [last - first for first, last in zip(_channel(frames[0][1], "rotate"), _channel(frames[-1][1], "rotate"))]
    turns = [round(angle / 360) for angle in change]
    return turns if all(abs(angle - 360 * turn) < 1e-3 for angle, turn in zip(change, turns)) else None


def _stepped(numbers, frames):
    """Keys for a turning bone, at most a quarter turn apart: a bone's rotation is a quaternion,
    which takes the short way between two keys and can't tell a whole turn from none."""
    steps = [(numbers[0], frames[0])]
    for start, end, (_, pose), (time, following) in zip(numbers, numbers[1:], frames, frames[1:]):
        widest = max(abs(b - a) for a, b in zip(_channel(pose, "rotate"), _channel(following, "rotate")))
        count = min(end - start, math.ceil(widest / 90)) or 1
        for step in range(1, count):
            part = round((end - start) * step / count) / (end - start)
            between = {channel: [a + (b - a) * part for a, b in zip(_channel(pose, channel), _channel(following, channel))]
                       for channel in _CHANNELS}
            steps.append((start + round((end - start) * step / count), (time, between)))
        steps.append((end, (time, following)))
    return [number for number, _ in steps], [frame for _, frame in steps]


def catkit_clip_spec(name, keys, loop=False, expressions=None):
    """Check one clip and return it in the saved form."""
    if not isinstance(name, str) or not _CLIP_NAME.match(name):
        raise ValueError(
            f"Clip name {name!r} must start with a letter and use up to 40 letters, digits, _ or -.")
    if not isinstance(loop, bool):
        raise ValueError(f"Clip {name}: loop must be True or False.")
    checked_expressions = _expression_keys(name, expressions or {})
    if not isinstance(keys, dict) or not (keys or checked_expressions):
        raise ValueError(f"Clip {name} needs keys: {{part name: [(seconds, pose), ...]}}.")
    parts = {}
    for part, frames in keys.items():
        label = f"Clip {name}, part {part}"
        if not isinstance(part, str) or not part:
            raise ValueError(f"Clip {name}: part names must be object names.")
        if not isinstance(frames, (list, tuple)) or len(frames) < 2:
            raise ValueError(f"{label} needs at least two (seconds, pose) keys.")
        checked = []
        for frame in frames:
            if not isinstance(frame, (list, tuple)) or len(frame) != 2:
                raise ValueError(f"{label}: each key is (seconds, pose).")
            time = float(frame[0])
            if not math.isfinite(time) or time < 0:
                raise ValueError(f"{label}: key times must be seconds from 0.")
            if checked and time <= checked[-1][0]:
                raise ValueError(f"{label}: key times must increase.")
            checked.append([time, _pose(frame[1], f"{label} at {time:g} s")])
        parts[part] = checked
    length = max(frames[-1][0] for frames in [*parts.values(), *checked_expressions.values()])
    if length <= 0:
        raise ValueError(f"Clip {name} must last longer than 0 seconds.")
    if loop:
        for part, frames in parts.items():
            first, last = frames[0][1], frames[-1][1]
            # The standard humanoid's Root may travel through a loop: root motion. catkit_rig
            # refuses a travelling Root on any other skeleton.
            channels = [channel for channel in ("move", "scale") if not (part == "Root" and channel == "move")]
            if any(abs(a - b) > 1e-4 for channel in channels
                   for a, b in zip(_channel(first, channel), _channel(last, channel))) or _turns(frames) is None:
                raise ValueError(
                    f"Clip {name} loops, so {part} must end in the pose it starts in, "
                    "or a whole turn (360 degrees) from it.")
        for expression, frames in checked_expressions.items():
            if abs(frames[0][1] - frames[-1][1]) > 1e-4:
                raise ValueError(
                    f"Clip {name} loops, so expression {expression} must end at the weight it starts at.")
    return {"loop": loop, "keys": parts, **({"expressions": checked_expressions} if checked_expressions else {})}


def catkit_skeleton_spec(bones, meshes, attach=None, standard=None):
    """Check a skeleton and return it in the saved form."""
    if not isinstance(bones, dict) or not bones:
        raise ValueError("catkit_add_skeleton needs bones: {name: {head, tail, parent}}.")
    checked = {}
    for name, bone in bones.items():
        if not isinstance(name, str) or not _CLIP_NAME.match(name):
            raise ValueError(
                f"Bone name {name!r} must start with a letter and use up to 40 letters, digits, _ or -.")
        if not isinstance(bone, dict) or not {"head", "tail"} <= set(bone):
            raise ValueError(f"Bone {name} needs a head and a tail: {{\"head\": (x, y, z), \"tail\": (x, y, z)}}.")
        unknown = sorted(set(bone) - {"head", "tail", "parent"})
        if unknown:
            raise ValueError(f"Bone {name} has unknown keys {unknown}; use head, tail and parent.")
        head = _vector(bone["head"], f"Bone {name} head")
        tail = _vector(bone["tail"], f"Bone {name} tail")
        if (Vector(tail) - Vector(head)).length < 0.001:
            raise ValueError(f"Bone {name} must be at least 1 mm long from head to tail.")
        parent = bone.get("parent")
        if parent is not None and parent not in bones:
            raise ValueError(f"Bone {name}'s parent {parent!r} is not a bone. Bones: {sorted(bones)[:40]}")
        checked[name] = {"head": head, "tail": tail, **({"parent": parent} if parent else {})}
    for name in checked:
        seen = {name}
        parent = checked[name].get("parent")
        while parent:
            if parent in seen:
                raise ValueError(f"Bone {name} is its own ancestor; bone parents must form a tree.")
            seen.add(parent)
            parent = checked[parent].get("parent")
    if isinstance(meshes, str) or not isinstance(meshes, (list, tuple)) or not meshes \
            or not all(isinstance(mesh, str) and mesh for mesh in meshes):
        raise ValueError("catkit_add_skeleton needs meshes: a list of the mesh object names it bends.")
    attach = attach or {}
    if not isinstance(attach, dict) or not all(isinstance(key, str) and key for key in attach):
        raise ValueError("attach must map object names to bone names.")
    for obj, bone in attach.items():
        if bone not in checked:
            raise ValueError(f"attach puts {obj} on {bone!r}, which is not a bone. Bones: {sorted(checked)[:40]}")
        if obj in meshes:
            raise ValueError(f"{obj} is both a skinned mesh and attached to a bone; it can only be one.")
    return {"bones": checked, "meshes": sorted(set(meshes)), "attach": dict(sorted(attach.items())),
            **({"standard": standard} if standard else {})}


# CatKit's standard humanoid skeleton: the names and hierarchy Unity's humanoid, VRM 1.0 and
# Godot's SkeletonProfileHumanoid share (without their optional UpperChest, eyes, jaw and
# fingers), so clips retarget in any engine. Each bone: its parent and the direction it points
# at rest, on Blender's axes, in a T-pose facing -Y. Every bone points its way exactly, whatever
# the character's proportions, so every character's bones have the same rest rotations and one
# character's clip plays on another unchanged. Root sits on the ground at the origin, deforms
# nothing and may carry root motion.
HUMANOID = "humanoid"
HUMANOID_BONES = {
    "Root": (None, (0, -1, 0)),
    "Hips": ("Root", (0, 0, 1)),
    "Spine": ("Hips", (0, 0, 1)),
    "Chest": ("Spine", (0, 0, 1)),
    "Neck": ("Chest", (0, 0, 1)),
    "Head": ("Neck", (0, 0, 1)),
}
for _side, _x in (("Left", 1), ("Right", -1)):
    HUMANOID_BONES.update({
        f"{_side}Shoulder": ("Chest", (_x, 0, 0)),
        f"{_side}UpperArm": (f"{_side}Shoulder", (_x, 0, 0)),
        f"{_side}LowerArm": (f"{_side}UpperArm", (_x, 0, 0)),
        f"{_side}Hand": (f"{_side}LowerArm", (_x, 0, 0)),
        f"{_side}UpperLeg": ("Hips", (0, 0, -1)),
        f"{_side}LowerLeg": (f"{_side}UpperLeg", (0, 0, -1)),
        f"{_side}Foot": (f"{_side}LowerLeg", (0, -1, 0)),
        f"{_side}Toes": (f"{_side}Foot", (0, -1, 0)),
    })
# The joints catkit_add_humanoid takes: each bone's head (the left side's, mirrored to the
# right), and the ends of the head, hand and toes. Each bone reaches the next joint here.
_HUMANOID_REACH = {
    "Hips": "Spine", "Spine": "Chest", "Chest": "Neck", "Neck": "Head", "Head": "HeadTop",
    "LeftShoulder": "LeftUpperArm", "LeftUpperArm": "LeftLowerArm", "LeftLowerArm": "LeftHand",
    "LeftHand": "LeftHandTip", "LeftUpperLeg": "LeftLowerLeg", "LeftLowerLeg": "LeftFoot",
    "LeftFoot": "LeftToes", "LeftToes": "LeftToesTip",
}
HUMANOID_JOINTS = (*_HUMANOID_REACH, "HeadTop", "LeftHandTip", "LeftToesTip")


def catkit_humanoid_bones(joints):
    """The standard humanoid's bones for a character whose joints are at these scene positions."""
    if not isinstance(joints, dict):
        raise ValueError(f"catkit_add_humanoid needs joints: {{name: (x, y, z)}} for {', '.join(HUMANOID_JOINTS)}.")
    unknown = sorted(set(joints) - set(HUMANOID_JOINTS))
    if any(name.startswith("Right") for name in unknown):
        raise ValueError("Give the Left joints only; the Right side mirrors them across X = 0.")
    if unknown:
        raise ValueError(f"Unknown joints {unknown}. Joints: {', '.join(HUMANOID_JOINTS)}.")
    missing = [name for name in HUMANOID_JOINTS if name not in joints]
    if missing:
        raise ValueError(f"catkit_add_humanoid is missing joints {missing}.")
    at = {name: Vector(_vector(value, f"Joint {name}")) for name, value in joints.items()}
    for name, point in at.items():
        if name.startswith("Left") and point.x <= 0:
            raise ValueError(f"Joint {name} must be on the character's left, at X > 0 (it faces -Y).")
    if at["Hips"].z <= 0:
        raise ValueError("Joint Hips must be above the ground (Z > 0).")
    for name in list(at):
        if name.startswith("Left"):
            at["Right" + name[4:]] = Vector((-at[name].x, at[name].y, at[name].z))
    reach = {**_HUMANOID_REACH,
             **{"Right" + bone[4:]: "Right" + end[4:] for bone, end in _HUMANOID_REACH.items() if bone.startswith("Left")}}
    bones = {}
    for name, (parent, direction) in HUMANOID_BONES.items():
        head = Vector((0, 0, 0)) if name == "Root" else at[name]
        length = 0.25 * at["Hips"].z if name == "Root" else max(0.01, (at[reach[name]] - head).length)
        bones[name] = {"head": tuple(head), "tail": tuple(head + Vector(direction) * length),
                       **({"parent": parent} if parent else {})}
    return bones


def catkit_clip_helpers(scene):
    """The functions asset code uses to read and change the scene's clips and skeleton."""

    def spot(name, at, out=(0, -1, 0), part=None):
        """A mount in Blender coordinates, local to its optional carrying part."""
        forward = Vector(out)
        if not forward.length:
            raise ValueError("Give the spot a nonzero outward direction.")
        forward.normalize()
        up = Vector((0, 0, 1)) if abs(forward.z) < 0.999999 else Vector((0, 1, 0))
        right = up.cross(forward).normalized()
        obj = bpy.data.objects.new("socket_" + name, None)
        scene.collection.objects.link(obj)
        obj.parent = scene.objects[part] if isinstance(part, str) else part
        obj.location = at
        obj.rotation_mode = "QUATERNION"
        obj.rotation_quaternion = Matrix((right, -forward, forward.cross(right))).transposed().to_quaternion()
        return obj

    def save(clips):
        if clips:
            scene[CATKIT_CLIPS_PROPERTY] = json.dumps(clips, sort_keys=True)
        elif CATKIT_CLIPS_PROPERTY in scene:
            del scene[CATKIT_CLIPS_PROPERTY]

    def add_clip(name, keys=None, loop=False, expressions=None):
        """Add or replace a clip: keys is {part or bone: [(seconds, {"rotate", "move", "scale"}), ...]},
        as differences from rest. A loop ends as it starts, or a whole turn (360) from it."""
        clips = catkit_saved_clips(scene)
        clips[name] = catkit_clip_spec(name, {} if keys is None else keys, loop, expressions)
        save(clips)

    def remove_clip(name):
        """Remove a clip."""
        clips = catkit_saved_clips(scene)
        if name not in clips:
            raise KeyError(f"No clip named {name}. Clips: {sorted(clips)}")
        del clips[name]
        save(clips)

    def add_skeleton(bones, meshes, attach=None):
        """Give the model a skeleton: bones is {name: {"head", "tail", "parent"}}, meshes the objects
        whose vertex groups follow them and attach {part: bone} what rides on one bone whole."""
        scene[CATKIT_SKELETON_PROPERTY] = json.dumps(catkit_skeleton_spec(bones, meshes, attach), sort_keys=True)

    def add_humanoid(joints, meshes, attach=None):
        """Give a character the standard humanoid skeleton, from the scene position of each joint."""
        spec = catkit_skeleton_spec(catkit_humanoid_bones(joints), meshes, attach, standard=HUMANOID)
        scene[CATKIT_SKELETON_PROPERTY] = json.dumps(spec, sort_keys=True)

    def remove_skeleton():
        """Remove the skeleton, leaving its meshes."""
        if CATKIT_SKELETON_PROPERTY in scene:
            del scene[CATKIT_SKELETON_PROPERTY]

    def leg_pose(side, ankle, hips=None, root=None, foot=(0, 0, 0)):
        return catkit_leg_pose(catkit_saved_skeleton(scene), side, ankle, hips, root, foot)

    def clips():
        """The model's saved clips by name, with their keys and whether they loop."""
        return catkit_saved_clips(scene)

    def skeleton():
        """The model's saved skeleton: its bones, meshes and attached parts."""
        return catkit_saved_skeleton(scene)

    def expressions():
        """The model's expressions, with the meshes and vertices each one moves."""
        return catkit_expression_report(scene)[0]

    return {
        "catkit_spot": spot,
        "catkit_add_clip": add_clip,
        "catkit_remove_clip": remove_clip,
        "catkit_clips": clips,
        "catkit_add_skeleton": add_skeleton,
        "catkit_add_humanoid": add_humanoid,
        "catkit_leg_pose": leg_pose,
        "catkit_remove_skeleton": remove_skeleton,
        "catkit_skeleton": skeleton,
        "catkit_add_expression": catkit_add_expression,
        "catkit_remove_expression": catkit_remove_expression,
        "catkit_add_vertices": catkit_add_vertices,
        "catkit_expressions": expressions,
        "catkit_expression_spots": lambda: catkit_expression_spots(scene),
        "catkit_show_expression": lambda name: catkit_show_expression(scene, name),
        "catkit_add_bone_chain": catkit_add_bone_chain,
        "catkit_mesh_part": catkit_mesh_part,
    }


def _turn(rotate):
    return Euler([math.radians(angle) for angle in rotate], "XYZ").to_matrix()


def _degrees(matrix):
    return tuple(round(math.degrees(angle), 4) for angle in matrix.to_euler("XYZ"))


def catkit_leg_pose(skeleton, side, ankle, hips=None, root=None, foot=(0, 0, 0)):
    """Poses for {side}UpperLeg, {side}LowerLeg and {side}Foot of the standard humanoid that put
    the ankle (the Foot joint) at a scene position under these Hips and Root poses, the knee
    bending forward, with the foot turned `foot` degrees from rest in the scene's axes whatever
    the leg above it does. A foot that keeps its ankle and turn stays planted however the body
    moves. An ankle more than a centimetre beyond the leg's reach is refused, since the foot
    would stop short of it."""
    if not skeleton or skeleton.get("standard") != HUMANOID:
        raise RuntimeError("catkit_leg_pose needs the standard humanoid skeleton: call catkit_add_humanoid first.")
    if side not in ("Left", "Right"):
        raise ValueError('side must be "Left" or "Right".')
    hips, root = _pose(hips or {}, "hips"), _pose(root or {}, "root")
    bones = skeleton["bones"]
    head = lambda name: Vector(bones[name]["head"])
    root_turn = _turn(_channel(root, "rotate"))
    hips_turn = root_turn @ _turn(_channel(hips, "rotate"))
    # A child turns and moves with its parent; `move` is in its parent's posed axes.
    hips_at = head("Root") + Vector(_channel(root, "move")) + root_turn @ (
        head("Hips") - head("Root") + Vector(_channel(hips, "move")))
    hip, knee, ankle_rest = head(f"{side}UpperLeg"), head(f"{side}LowerLeg"), head(f"{side}Foot")
    hip_at = hips_at + hips_turn @ (hip - head("Hips"))
    # Solve in the hips' own axes, where the rest leg hangs as built.
    goal = hips_turn.inverted() @ (Vector(_vector(tuple(ankle), "ankle")) - hip_at)
    upper, lower = (knee - hip).length, (ankle_rest - knee).length
    if goal.length > upper + lower + 0.01:
        raise ValueError(
            f"{side} ankle {tuple(round(value, 3) for value in ankle)} is {goal.length:.3f} m from the hip, "
            f"but the leg is {upper + lower:.3f} m long. Lower or move the hips, or bring the ankle nearer.")
    reach = min(max(goal.length, abs(upper - lower) + 1e-4), (upper + lower) * 0.9999)
    along = goal.normalized()
    # The knee bends forward; with the ankle straight ahead of the hip, as in a high kick, up.
    forward = Vector((0, -1, 0))
    forward = forward - along * forward.dot(along)
    if forward.length < 1e-4:
        forward = Vector((0, 0, 1)) - along * along.z
    forward.normalize()
    bend = math.acos(max(-1, min(1, (upper * upper + reach * reach - lower * lower) / (2 * upper * reach))))
    knee_at = upper * (math.cos(bend) * along + math.sin(bend) * forward)
    thigh = (knee - hip).normalized().rotation_difference(knee_at.normalized()).to_matrix()
    shin_rest = (ankle_rest - knee).normalized()
    shin = shin_rest.rotation_difference(thigh.inverted() @ (along * reach - knee_at).normalized()).to_matrix()
    foot_turn = (hips_turn @ thigh @ shin).inverted() @ _turn(_vector(tuple(foot), "foot"))
    return {f"{side}UpperLeg": {"rotate": _degrees(thigh)}, f"{side}LowerLeg": {"rotate": _degrees(shin)},
            f"{side}Foot": {"rotate": _degrees(foot_turn)}}


def _as_meshes(mesh):
    meshes = list(mesh) if isinstance(mesh, (list, tuple)) else [mesh]
    if not meshes or any(getattr(item, "type", None) != "MESH" for item in meshes):
        raise ValueError("Expressions go on mesh objects: pass a mesh or a list of meshes.")
    return meshes


def _deform_spec(deform, label):
    """Check one soft region of an expression."""
    if not isinstance(deform, dict) or not {"at", "radius"} <= set(deform):
        raise ValueError(f"{label} needs at and radius, with move and/or scale.")
    unknown = sorted(set(deform) - {"at", "radius", "move", "scale", "core", "mirror"})
    if unknown:
        raise ValueError(f"{label} has unknown keys {unknown}; use at, radius, move, scale, core and mirror.")
    if not {"move", "scale"} & set(deform):
        raise ValueError(f"{label} changes nothing: give it a move or a scale.")
    radius = deform["radius"]
    radius = (radius, radius, radius) if isinstance(radius, (int, float)) else radius
    radius = _vector(radius, f"{label} radius")
    if any(value <= 0 for value in radius):
        raise ValueError(f"{label} radius must be positive.")
    core = float(deform.get("core", 0.5))
    if not 0 <= core < 1:
        raise ValueError(f"{label} core must be from 0 up to 1.")
    scale = deform.get("scale", 1.0)
    scale = (scale, scale, scale) if isinstance(scale, (int, float)) else scale
    region = {
        "at": _vector(deform["at"], f"{label} at"), "radius": radius, "core": core,
        "move": _vector(deform.get("move", (0, 0, 0)), f"{label} move"),
        "scale": _vector(scale, f"{label} scale"),
    }
    if not deform.get("mirror"):
        return [region]
    flip = lambda vector: [-vector[0], vector[1], vector[2]]
    return [region, {**region, "at": flip(region["at"]), "move": flip(region["move"])}]


def _region_offset(point, region):
    """How far a point in the scene moves: fully inside the core, easing to nothing at the radius."""
    distance = math.sqrt(sum(((point[axis] - region["at"][axis]) / region["radius"][axis]) ** 2
                             for axis in range(3)))
    if distance >= 1:
        return None
    core = region["core"]
    edge = (distance - core) / (1 - core) if distance > core else 0
    weight = 1 - edge * edge * (3 - 2 * edge)
    return Vector(tuple(
        weight * (region["move"][axis] + (point[axis] - region["at"][axis]) * (region["scale"][axis] - 1))
        for axis in range(3)))


def catkit_add_expression(mesh, name, deforms):
    """Add or replace a shape key that moves soft regions of a mesh, at rest until a clip keys it.

    Each region is a dict in the scene's metres: at, radius (one number or X, Y, Z), move
    and/or scale about at, core (the share of the radius that moves fully, 0.5 by default)
    and mirror (also the same region across X). Vertices carry their UVs along, so painted
    features move with them. Returns the vertices moved by mesh."""
    if not isinstance(name, str) or not _CLIP_NAME.match(name):
        raise ValueError(f"Expression name {name!r} must start with a letter and use up to 40 letters, digits, _ or -.")
    if name == "Basis":
        raise ValueError("Basis is the rest shape, not an expression.")
    meshes = _as_meshes(mesh)
    regions = [region for index, deform in enumerate([deforms] if isinstance(deforms, dict) else deforms)
               for region in _deform_spec(deform, f"Expression {name}, region {index + 1}")]
    if not regions:
        raise ValueError(f"Expression {name} needs at least one region.")
    moved = {}
    for obj in meshes:
        _modifiers_keep_keys(obj)
        world = obj.matrix_world
        inverse = world.inverted().to_3x3()
        rest = obj.data.shape_keys.key_blocks[0].data if obj.data.shape_keys else None
        points = [(rest[index].co if rest else vertex.co) for index, vertex in enumerate(obj.data.vertices)]
        shifts = {}
        for index, point in enumerate(points):
            scene_point = world @ point
            offsets = [offset for offset in (_region_offset(scene_point, region) for region in regions)
                       if offset is not None]
            if offsets and any(offset.length > _EXPRESSION_MOVED for offset in offsets):
                shifts[index] = inverse @ sum(offsets, Vector((0, 0, 0)))
        if not shifts:
            # A repeat call replaces the expression, on the meshes it no longer reaches too.
            _remove_key(obj, name)
            continue
        if not obj.data.shape_keys:
            obj.shape_key_add(name="Basis", from_mix=False)
        blocks = obj.data.shape_keys.key_blocks
        block = blocks.get(name) or obj.shape_key_add(name=name, from_mix=False)
        block.relative_key = blocks[0]
        block.value = 0
        for index, point in enumerate(points):
            block.data[index].co = point + shifts[index] if index in shifts else point
        moved[obj.name] = len(shifts)
    if not moved:
        names = ", ".join(obj.name for obj in meshes)
        raise ValueError(f"Expression {name} moves no vertices of {names}: its regions miss the mesh, "
                         f"or it changes less than {_EXPRESSION_MOVED * 1000:g} mm.")
    return moved


def _remove_key(obj, name):
    """Take a shape key off a mesh, and the rest shape once no others are left. False if it has none."""
    block = obj.data.shape_keys.key_blocks.get(name) if obj.data.shape_keys else None
    if block is None:
        return False
    obj.shape_key_remove(block)
    keys = obj.data.shape_keys
    if keys and len(keys.key_blocks) == 1:
        obj.shape_key_remove(keys.key_blocks[0])
    return True


def catkit_remove_expression(mesh, name):
    """Remove an expression from a mesh or meshes."""
    for obj in _as_meshes(mesh):
        if not _remove_key(obj, name):
            raise KeyError(f"{obj.name} has no expression named {name}.")


def catkit_add_vertices(mesh, at, radius, cuts=1):
    """Subdivide a mesh's edges inside a region, so an expression has vertices to move there.

    Paint can only bend where vertices are: close an eye with too few around it and the
    lid shears. UVs and weights are interpolated, so paint stays put. Call it before
    adding the mesh's expressions. Returns the vertices added."""
    obj = _as_meshes(mesh)[0]
    if obj.data.shape_keys:
        raise RuntimeError(f"Add vertices to {obj.name} before its expressions: the new vertices have no place in them yet.")
    if not 1 <= int(cuts) <= 4:
        raise ValueError("cuts must be from 1 to 4.")
    region = _deform_spec({"at": at, "radius": radius, "move": (0, 0, 0)}, "catkit_add_vertices")[0]
    world = obj.matrix_world
    inside = lambda vertex: _region_offset(world @ vertex.co, {**region, "core": 0}) is not None
    bm = bmesh.new()
    try:
        bm.from_mesh(obj.data)
        edges = [edge for edge in bm.edges if all(inside(vertex) for vertex in edge.verts)]
        if not edges:
            raise ValueError(f"catkit_add_vertices found no edge of {obj.name} inside the region.")
        before = len(bm.verts)
        bmesh.ops.subdivide_edges(bm, edges=edges, cuts=int(cuts), use_grid_fill=True)
        bmesh.ops.triangulate(bm, faces=[face for face in bm.faces if len(face.verts) > 4])
        added = len(bm.verts) - before
        bm.to_mesh(obj.data)
    finally:
        bm.free()
    obj.data.update()
    return added


def _modifiers_keep_keys(obj):
    """glTF export bakes a modifier stack into a new mesh, which has no shape keys."""
    stack = [modifier.name for modifier in obj.modifiers if modifier.type != "ARMATURE"]
    if stack:
        raise RuntimeError(
            f"{obj.name} has the modifiers {', '.join(stack)}, and exporting them would lose its expressions. "
            "Call catkit_apply_modifiers on it, after catkit_soften and the like, before catkit_add_expression.")


def catkit_check_expression_modifiers(scene):
    for obj in scene.objects:
        if obj.type == "MESH" and obj.data.shape_keys and len(obj.data.shape_keys.key_blocks) > 1:
            _modifiers_keep_keys(obj)


def catkit_expression_facts(scene):
    """Each expression: its meshes, the vertices it moves, how far, and where, in the scene's metres."""
    bpy.context.view_layer.update()
    found = {}
    for obj in scene.objects:
        keys = obj.data.shape_keys if obj.type == "MESH" else None
        if not keys:
            continue
        world = obj.matrix_world
        turn = world.to_3x3()
        for block in keys.key_blocks[1:]:
            rest = (block.relative_key or keys.key_blocks[0]).data
            fact = found.setdefault(block.name, {"name": block.name, "meshes": [], "vertices": 0, "reach": 0.0,
                                                 "points": [], "normal": Vector((0, 0, 0))})
            moved = 0
            for index, shaped in enumerate(block.data):
                offset = turn @ (shaped.co - rest[index].co)
                if offset.length <= _EXPRESSION_MOVED:
                    continue
                moved += 1
                fact["reach"] = max(fact["reach"], offset.length)
                # Where it starts and ends: a patch opens from a thin band.
                fact["points"] += [world @ rest[index].co, world @ shaped.co]
                fact["normal"] += turn @ obj.data.vertices[index].normal
            if moved:
                fact["meshes"].append(obj.name)
                fact["vertices"] += moved
    return [fact for _, fact in sorted(found.items())]


def catkit_expression_report(scene):
    """The expressions for the job's report, and warnings about ones that can't read."""
    facts = catkit_expression_facts(scene)
    warnings = []
    for fact in facts:
        if not fact["vertices"]:
            warnings.append(f"Expression {fact['name']} moves nothing: its shape is the rest shape.")
        elif fact["vertices"] < _EXPRESSION_FEW:
            warnings.append(
                f"Expression {fact['name']} moves only {fact['vertices']} vertices, too few to bend paint or a "
                "lid cleanly. Add some there with catkit_add_vertices before adding the expression.")
    return [{"name": fact["name"], "meshes": fact["meshes"], "vertices": fact["vertices"],
             "reach": round(fact["reach"], 4)} for fact in facts], warnings


def catkit_restore_skinned_names(path, scene):
    """Give skinned meshes with animated expressions their names back after a GLB import.

    The importer treats such a node as animated, so it leaves an empty with the node's
    name behind and names the mesh, moved under the armature, after its mesh data."""
    with open(path, "rb") as stream:
        data = stream.read()
    if data[:4] != b"glTF":
        return
    document = json.loads(data[20:20 + struct.unpack_from("<I", data, 12)[0]])
    meshes = document.get("meshes", [])
    for node in document.get("nodes", []):
        if "skin" not in node or "mesh" not in node or not node.get("name"):
            continue
        left = scene.objects.get(node["name"])
        if left is None or left.type != "EMPTY" or left.children:
            continue
        # Blender adds its own .001 to a name already taken, and the name may have one already.
        data_name = re.compile(re.escape(meshes[node["mesh"]].get("name", "")) + r"(\.\d{3})?")
        moved = next((obj for obj in scene.objects if obj.type == "MESH" and obj.parent and obj.parent.type == "ARMATURE"
                      and data_name.fullmatch(obj.data.name) and data_name.fullmatch(obj.name)), None)
        if moved is None:
            continue
        bpy.data.objects.remove(left, do_unlink=True)
        moved.name = node["name"]


def catkit_expression_spots(scene):
    """Close-ups for reviewing expressions: the rest pose, then each at full weight, one camera for all."""
    facts = [fact for fact in catkit_expression_facts(scene) if fact["vertices"]][:8]
    if not facts:
        return []
    points = [point for fact in facts for point in fact["points"]]
    low = Vector(tuple(min(point[axis] for point in points) for axis in range(3)))
    high = Vector(tuple(max(point[axis] for point in points) for axis in range(3)))
    center = (low + high) / 2
    facing = sum((fact["normal"] for fact in facts), Vector((0, 0, 0)))
    facing = facing.normalized() if facing.length > 1e-6 else Vector((0, -1, 0))
    # A 35 mm lens sees about its distance across; this leaves the regions' surroundings in frame.
    distance = max(max(high - low), 0.02) * 1.55
    camera = center + (facing + Vector((0, 0, 0.12))).normalized() * distance
    return [{"kind": "expression", "parts": [name], "location": list(center), "camera": list(camera)}
            for name in ["rest", *(fact["name"] for fact in facts)]]


def catkit_show_expression(scene, name):
    """Poses one expression at full weight, and the others at rest; None or "rest" for none."""
    for obj in scene.objects:
        keys = obj.data.shape_keys if obj.type == "MESH" else None
        if keys:
            for block in keys.key_blocks[1:]:
                block.value = 1 if block.name == name else 0
    bpy.context.view_layer.update()


def catkit_rest_expressions(scene):
    """Every expression at rest, with no clip active: the shape every report measures."""
    for obj in scene.objects:
        keys = obj.data.shape_keys if obj.type == "MESH" else None
        if not keys or not keys.animation_data:
            continue
        keys.animation_data.action = None
        for track in keys.animation_data.nla_tracks:
            track.mute = True
        for block in keys.key_blocks[1:]:
            block.value = 0


@contextlib.contextmanager
def catkit_follow_expression_tracks(scene):
    """While it runs, shape keys take their values from whichever track is unmuted.

    The glTF export unmutes one track at a time and reads each key's value after a frame
    change, but the animation system still evaluates the tracks as they were last synced,
    so the first clip comes out flat and a later one can read another clip's keys. The
    export reads the values this writes after each frame change instead."""
    from bpy_extras import anim_utils

    meshes = [obj.data.shape_keys for obj in scene.objects if obj.type == "MESH" and obj.data.shape_keys
              and obj.data.shape_keys.animation_data and obj.data.shape_keys.animation_data.nla_tracks]

    def follow(current, _depsgraph=None):
        for keys in meshes:
            for track in keys.animation_data.nla_tracks:
                if track.mute:
                    continue
                for strip in track.strips:
                    bag = anim_utils.action_get_channelbag_for_slot(strip.action, strip.action_slot) \
                        if strip.action else None
                    frame = current.frame_current - strip.frame_start + strip.action_frame_start
                    for curve in bag.fcurves if bag else []:
                        name = curve.data_path.partition('["')[2].rpartition('"]')[0]
                        if name in keys.key_blocks and curve.data_path.endswith(".value"):
                            keys.key_blocks[name].value = curve.evaluate(frame)

    if not meshes:
        yield
        return
    bpy.app.handlers.frame_change_post.append(follow)
    try:
        yield
    finally:
        bpy.app.handlers.frame_change_post.remove(follow)
        catkit_rest_expressions(scene)


def _remove_expression_tracks(scene):
    """Clips' tracks are rebuilt each job, like the rig. A GLB import brings them back too."""
    clips = catkit_saved_clips(scene)
    for obj in scene.objects:
        keys = obj.data.shape_keys if obj.type == "MESH" else None
        if not keys or not keys.animation_data:
            continue
        for track in list(keys.animation_data.nla_tracks):
            actions = [strip.action for strip in track.strips if strip.action]
            if track.name in clips or any(action.get(CATKIT_RIG_PROPERTY) for action in actions):
                keys.animation_data.nla_tracks.remove(track)
                for action in actions:
                    if action.users == 0:
                        bpy.data.actions.remove(action)


def _add_expression_tracks(scene, name, clip, fps, last):
    """One muted track per mesh's shape keys, named after the clip: the export merges tracks by name."""
    expressions = clip.get("expressions")
    if not expressions:
        return
    meshes = [obj for obj in scene.objects if obj.type == "MESH" and obj.data.shape_keys]
    known = {block.name for obj in meshes for block in obj.data.shape_keys.key_blocks[1:]}
    missing = sorted(set(expressions) - known)
    if missing:
        raise RuntimeError(f"Clip {name} keys expressions {missing}, which no mesh has. "
                           f"Expressions: {sorted(known)[:40]}")
    for obj in meshes:
        keys = obj.data.shape_keys
        keyed = [expression for expression in expressions if expression in keys.key_blocks]
        if not keyed:
            continue
        animation = keys.animation_data_create()
        action = bpy.data.actions.new(f"{name} (CatKit clip)")
        action[CATKIT_RIG_PROPERTY] = True
        animation.action = action
        for expression in keyed:
            block = keys.key_blocks[expression]
            frames = expressions[expression]
            numbers = [round(time * fps) for time, _ in frames]
            if len(set(numbers)) < len(numbers):
                raise RuntimeError(
                    f"Clip {name}, expression {expression}: keys must be at least one frame (1/{fps:g} s) apart.")
            # A strip starts at its action's first key, so a curve must span the whole clip,
            # or keys that begin late would play early and shorten it.
            if numbers[0] > 0:
                numbers, frames = [0, *numbers], [frames[0], *frames]
            if numbers[-1] < last:
                numbers, frames = [*numbers, last], [*frames, frames[-1]]
            for frame, (_, weight) in zip(numbers, frames):
                block.value = weight
                block.keyframe_insert("value", frame=frame)
            block.value = 0
        slot = animation.action_slot
        if clip["loop"]:
            catkit_cycle_curves(action, slot)
        animation.action = None
        track = animation.nla_tracks.new()
        track.name = name
        strip = track.strips.new(name, 0, action)
        strip.action_slot = slot
        strip.name = name
        track.mute = True

def _rest(rig):
    for bone in rig.pose.bones:
        bone.location = (0, 0, 0)
        bone.rotation_quaternion = (1, 0, 0, 0)
        bone.rotation_euler = (0, 0, 0)
        bone.scale = (1, 1, 1)
    bpy.context.view_layer.update()


def _rigs(scene):
    return [obj for obj in scene.objects if obj.type == "ARMATURE" and obj.get(CATKIT_RIG_PROPERTY)]


def _unbind(scene, rig):
    """Return skinned meshes to plain meshes, keeping only weights the asset code made."""
    skeleton = set((catkit_saved_skeleton(scene) or {}).get("bones", {}))
    bones = {bone.name for bone in rig.data.bones}
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        bound = [modifier for modifier in obj.modifiers if modifier.type == "ARMATURE" and modifier.object == rig]
        if not bound and CATKIT_SKIN_PROPERTY not in obj:
            continue
        for modifier in bound:
            obj.modifiers.remove(modifier)
        # Automatic weights are remade from the current shape each job; a GLB import
        # also adds empty groups for the joints of jointed parts.
        auto = obj.get(CATKIT_SKIN_PROPERTY) != "hand"
        for group in list(obj.vertex_groups):
            if group.name in bones and (auto or group.name not in skeleton):
                obj.vertex_groups.remove(group)
        if CATKIT_SKIN_PROPERTY in obj:
            del obj[CATKIT_SKIN_PROPERTY]


def catkit_unrig(scene):
    """Remove CatKit rigs, returning each part to its parent part at the same rest place."""
    _remove_expression_tracks(scene)
    catkit_rest_expressions(scene)
    for rig in _rigs(scene):
        if rig.animation_data:
            rig.animation_data.action = None
            for track in rig.animation_data.nla_tracks:
                track.mute = True
        # Bones keep the last evaluated pose after their action goes; read parts at rest.
        _rest(rig)
        _unbind(scene, rig)
        joints = {obj.parent_bone: obj for obj in rig.children if obj.parent_type == "BONE"}
        for bone in rig.data.bones:
            part = joints.get(bone.name)
            if part is None:
                continue
            ancestor = bone.parent
            while ancestor is not None and ancestor.name not in joints:
                ancestor = ancestor.parent
            world = part.matrix_world.copy()
            part.parent = joints[ancestor.name] if ancestor is not None else None
            part.parent_type = "OBJECT"
            part.matrix_world = world
        for child in rig.children:
            world = child.matrix_world.copy()
            child.parent = None
            child.matrix_world = world
        actions = {strip.action for track in (rig.animation_data.nla_tracks if rig.animation_data else [])
                   for strip in track.strips if strip.action}
        data = rig.data
        bpy.data.objects.remove(rig, do_unlink=True)
        if data.users == 0:
            bpy.data.armatures.remove(data)
        for action in actions:
            if action.users == 0:
                bpy.data.actions.remove(action)
    bpy.context.view_layer.update()


def _clip_bounds(obj):
    """World bounds, padded so parts lying on a surface count as on it."""
    corners = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
    low = [min(c[axis] for c in corners) for axis in range(3)]
    high = [max(c[axis] for c in corners) for axis in range(3)]
    pad = max(0.005, 0.05 * max(b - a for a, b in zip(low, high)))
    return [value - pad for value in low], [value + pad for value in high]


def _clip_share_within(obj, bounds):
    """The share of the part's vertices within the bounds."""
    points = [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]
    if not points:
        return 0.0
    return sum(all(bounds[0][axis] <= point[axis] <= bounds[1][axis] for axis in range(3))
               for point in points) / len(points)


def catkit_left_behind(scene):
    """Parts that sit on a part the clips move without being its children, so they stay behind."""
    clips = catkit_saved_clips(scene)
    moving = {part for clip in clips.values() for part, frames in clip["keys"].items()
              if any(pose for _, pose in frames)}
    meshes = [obj for obj in scene.objects if obj.type == "MESH"]
    warnings = []
    for name in sorted(moving):
        mover = scene.objects.get(name)
        if mover is None or mover.type != "MESH":
            continue
        carried = {mover, *mover.children_recursive}
        ancestors = set()
        parent = mover.parent
        while parent is not None:
            ancestors.add(parent)
            parent = parent.parent
        outer = _clip_bounds(mover)
        stranded = sorted(obj.name for obj in meshes
                          if obj not in carried and obj not in ancestors
                          and _clip_share_within(obj, outer) >= 0.6)
        if stranded:
            one = len(stranded) == 1
            warnings.append(
                f"Clips move {name}, but {', '.join(stranded[:8])} {'sits' if one else 'sit'} on it "
                f"without being {'its child' if one else 'its children'}, so "
                f"{'it stays' if one else 'they stay'} behind when it moves. "
                f"Parent {'it' if one else 'them'} to {name}.")
    skeleton = catkit_saved_skeleton(scene)
    if skeleton and moving & set(skeleton["bones"]):
        following = set(skeleton["meshes"])
        for name in skeleton["attach"]:
            obj = scene.objects.get(name)
            if obj is not None:
                following |= {obj.name, *(child.name for child in obj.children_recursive)}
        still = sorted(obj.name for obj in meshes if obj.name not in following)
        if still:
            one = len(still) == 1
            warnings.append(
                f"{', '.join(still[:8])} {'is' if one else 'are'} neither skinned nor attached to a bone, so "
                f"{'it stays' if one else 'they stay'} still while the skeleton moves. Add "
                f"{'it' if one else 'them'} to the skeleton's meshes, attach {'it' if one else 'them'} to a "
                "bone, or join into a skinned mesh.")
    return warnings


def _skeleton_objects(scene, skeleton):
    """Check the skeleton's meshes and attached objects against the scene."""
    for name in skeleton["meshes"]:
        obj = scene.objects.get(name)
        if obj is None or obj.type != "MESH":
            raise RuntimeError(f"The skeleton bends {name}, which is not a mesh object in catkit_scene.")
        if obj.parent is not None:
            raise RuntimeError(
                f"{name} is skinned, so it cannot be parented to {obj.parent.name}; "
                "the skeleton's root bone moves it.")
        if obj.children:
            raise RuntimeError(
                f"{', '.join(sorted(child.name for child in obj.children)[:8])} "
                f"{'is a child' if len(obj.children) == 1 else 'are children'} of skinned mesh {name} and "
                "would not follow its bones. Attach them to a bone with catkit_add_skeleton(..., "
                "attach={object: bone}), or join them into the skinned mesh.")
    for name in skeleton["attach"]:
        obj = scene.objects.get(name)
        if obj is None or obj.type not in {"MESH", "EMPTY"}:
            raise RuntimeError(f"The skeleton attaches {name}, which is not a mesh or empty object in catkit_scene.")
        if obj.parent is not None:
            raise RuntimeError(
                f"{name} is attached to bone {skeleton['attach'][name]}, so it cannot also be parented "
                f"to {obj.parent.name}.")


def _bind(rig, obj, bones):
    """Bind a mesh to the skeleton: its own vertex groups named after bones, or automatic weights."""
    if any(group.name in bones for group in obj.vertex_groups):
        obj[CATKIT_SKIN_PROPERTY] = "hand"
        obj.modifiers.new("CatKit skin", "ARMATURE").object = rig
    else:
        obj[CATKIT_SKIN_PROPERTY] = "auto"
        for other in bpy.context.view_layer.objects:
            other.select_set(False)
        obj.select_set(True)
        rig.select_set(True)
        bpy.context.view_layer.objects.active = rig
        bpy.ops.object.parent_set(type="ARMATURE_AUTO")
        rig.select_set(False)
        obj.select_set(False)
        # glTF skinned meshes ignore their parents' transforms, so validators want them at the root.
        world = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = world
    # Weights must reach every vertex, or it stays put while the mesh around it moves.
    # A bone that bends nothing, such as the standard humanoid's Root, moves no vertex.
    deforming = {bone.name for bone in rig.data.bones if bone.use_deform}
    indices = {obj.vertex_groups[name].index for name in bones
               if name in obj.vertex_groups and name in deforming}
    loose = sum(1 for vertex in obj.data.vertices
                if sum(item.weight for item in vertex.groups if item.group in indices) <= 1e-4)
    if loose:
        return (f"{loose} of {obj.name}'s {len(obj.data.vertices)} vertices have no bone weight and stay put "
                "while the skeleton moves the rest. Automatic weights fail on separate pieces, overlapping or "
                "inside faces and holes; join and close the mesh, put the bones inside it, or give those "
                "vertices weights in vertex groups named after bones.")
    return None


def _scene_pose(rest, values):
    """A pose in the scene's axes at the bone's head, as the bone's own location and rotation."""
    turn = Euler([math.radians(angle) for angle in _channel(values, "rotate")], "XYZ").to_matrix()
    inverse = rest.inverted()
    return inverse @ Vector(_channel(values, "move")), (inverse @ turn @ rest).to_quaternion()


def catkit_rig(scene, warnings=None):
    """Build the rig, bind the skinned meshes and add one muted NLA track per clip. Returns the clip summary."""
    clips = catkit_saved_clips(scene)
    skeleton = catkit_saved_skeleton(scene)
    if not clips and not skeleton:
        return []
    skeleton = skeleton or {"bones": {}, "meshes": [], "attach": {}}
    _skeleton_objects(scene, skeleton)
    skinned = set(skeleton["meshes"])
    parts = [obj for obj in scene.objects if obj.type in {"MESH", "EMPTY"} and obj.name not in skinned
             and not (obj.type == "EMPTY" and obj.name.startswith("socket_"))]
    names = {obj.name for obj in parts}
    clash = sorted({obj.name for obj in scene.objects} & set(skeleton["bones"]))
    if clash:
        raise RuntimeError(f"{clash[0]} names both an object and a bone; rename one so clips can tell them apart.")
    for name, clip in clips.items():
        missing = sorted(set(clip["keys"]) - names - set(skeleton["bones"]))
        if missing:
            raise RuntimeError(
                f"Clip {name} keys {missing}, which are not mesh or empty objects in catkit_scene"
                + (" or bones of its skeleton" if skeleton["bones"] else "") + ". "
                f"Parts: {sorted(names)[:40]}" + (f"; bones: {sorted(skeleton['bones'])[:40]}" if skeleton["bones"] else ""))
        for part, frames in clip["keys"].items():
            if part in skeleton["bones"] and any(len(set(_channel(pose, "scale"))) > 1 for _, pose in frames):
                raise RuntimeError(f"Clip {name}, bone {part}: bones scale evenly; give scale one number.")
        if clip["loop"] and _root_travel(clip).length > 1e-4 and skeleton.get("standard") != HUMANOID:
            raise RuntimeError(
                f"Clip {name} loops, so Root must end in the pose it starts in. Only the standard "
                "humanoid's Root bone (catkit_add_humanoid) may travel through a loop as root motion.")
    bpy.context.view_layer.update()
    points = [obj.matrix_world.translation for obj in parts] or [Vector(bone["head"]) for bone in skeleton["bones"].values()]
    height = max(point.z for point in points) - min(point.z for point in points)
    length = max(0.01, height * 0.1)

    data = bpy.data.armatures.new("CatKit rig")
    rig = bpy.data.objects.new("CatKit rig", data)
    rig[CATKIT_RIG_PROPERTY] = True
    scene.collection.objects.link(rig)
    data.display_type = "STICK"
    rig.show_in_front = True
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    bones = {}
    try:
        skeleton_bones = {}
        for name, spec in skeleton["bones"].items():
            bone = data.edit_bones.new(name)
            bone.head = spec["head"]
            bone.tail = spec["tail"]
            bone.roll = 0
            # The standard humanoid's Root carries the body and its root motion; it bends nothing.
            bone.use_deform = not (skeleton.get("standard") == HUMANOID and name == "Root")
            skeleton_bones[name] = bone
        for name, spec in skeleton["bones"].items():
            if spec.get("parent"):
                skeleton_bones[name].parent = skeleton_bones[spec["parent"]]
        for part in parts:
            if f"{part.name}_joint" in skeleton_bones:
                raise RuntimeError(f"Bone {part.name}_joint has the name of part {part.name}'s joint; rename the bone.")
            bone = data.edit_bones.new(f"{part.name}_joint")
            head = part.matrix_world.translation.copy()
            # Bones point along +Y with no roll, so joint axes are the scene's axes.
            bone.head = head
            bone.tail = head + Vector((0, length, 0))
            bone.roll = 0
            # Joints carry rigid parts; only the skeleton bends meshes.
            bone.use_deform = False
            bones[part.name] = bone
        for part in parts:
            ancestor = part.parent
            while ancestor is not None and ancestor.name not in bones:
                ancestor = ancestor.parent
            if ancestor is not None:
                bones[part.name].parent = bones[ancestor.name]
            elif part.name in skeleton["attach"]:
                bones[part.name].parent = skeleton_bones[skeleton["attach"][part.name]]
        joint_names = {name: bone.name for name, bone in bones.items()}
        joint_names.update({name: name for name in skeleton_bones})
    finally:
        bpy.ops.object.mode_set(mode="OBJECT")
    for part in parts:
        world = part.matrix_world.copy()
        part.parent = rig
        part.parent_type = "BONE"
        part.parent_bone = joint_names[part.name]
        part.matrix_world = world
    bpy.context.view_layer.update()
    for name in skeleton["meshes"]:
        warning = _bind(rig, scene.objects[name], skeleton["bones"])
        if warning and warnings is not None:
            warnings.append(warning)
    bpy.context.view_layer.update()

    fps = scene.render.fps / scene.render.fps_base
    animation = rig.animation_data_create()
    summary = []
    for name in sorted(clips):
        clip = clips[name]
        action = bpy.data.actions.new(f"{name} (CatKit clip)")
        animation.action = action
        asked = max(frames[-1][0] for frames in [*clip["keys"].values(), *clip.get("expressions", {}).values()])
        last = round(asked * fps)
        _add_expression_tracks(scene, name, clip, fps, last)
        for part, frames in clip["keys"].items():
            pose = rig.pose.bones[joint_names[part]]
            # Skeleton bones lie along the limb, so a pose in the scene's axes becomes
            # one in the bone's. Joints already use the scene's axes.
            rest = rig.data.bones[pose.name].matrix_local.to_3x3().normalized() if part in skeleton["bones"] else None
            pose.rotation_mode = "XYZ" if rest is None else "QUATERNION"
            # Exporters sample whole frames, so keys sit on them.
            numbers = [round(time * fps) for time, _ in frames]
            if len(set(numbers)) < len(numbers):
                raise RuntimeError(
                    f"Clip {name}, part {part}: keys must be at least one frame (1/{fps:g} s) apart.")
            if clip["loop"]:
                # Cyclic curves repeat over their own keys, so each spans the whole clip,
                # holding its first pose until its first key and its last after its last.
                if numbers[0] > 0:
                    numbers, frames = [0, *numbers], [frames[0], *frames]
                if numbers[-1] < last:
                    numbers, frames = [*numbers, last], [*frames, frames[-1]]
            spins = max(abs(angle - first) for _, pose in frames
                        for first, angle in zip(_channel(frames[0][1], "rotate"), _channel(pose, "rotate"))) > 359.9
            if spins:
                for start, end, (time, before), (_, after) in zip(numbers, numbers[1:], frames, frames[1:]):
                    speed = max(abs(b - a) for a, b in zip(_channel(before, "rotate"), _channel(after, "rotate"))) / (end - start)
                    # From half a turn a frame on, it looks like turning the other way.
                    if speed >= 180:
                        raise RuntimeError(
                            f"Clip {name}, part {part} turns {speed:.0f} degrees a frame after {time:g} s; "
                            f"the most is 179. A frame is 1/{fps:g} s: give the turn more time.")
                if rest is not None:
                    numbers, frames = _stepped(numbers, frames)
            previous = None
            for frame, (_, values) in zip(numbers, frames):
                pose.scale = _channel(values, "scale")
                if rest is None:
                    pose.location = _channel(values, "move")
                    pose.rotation_euler = Euler([math.radians(angle) for angle in _channel(values, "rotate")], "XYZ")
                    paths = ("location", "rotation_euler", "scale")
                else:
                    pose.location, turn = _scene_pose(rest, values)
                    # Keep neighbouring keys on the same side, so each turn takes the short way.
                    if previous is not None and previous.dot(turn) < 0:
                        turn.negate()
                    pose.rotation_quaternion = previous = turn
                    paths = ("location", "rotation_quaternion", "scale")
                for path in paths:
                    pose.keyframe_insert(path, frame=frame)
            pose.location = (0, 0, 0)
            pose.rotation_euler = (0, 0, 0)
            pose.rotation_quaternion = (1, 0, 0, 0)
            pose.scale = (1, 1, 1)
        slot = animation.action_slot
        travel = _root_travel(clip)
        if clip["loop"] and clip["keys"]:
            ongoing = [f'pose.bones["{joint_names[part]}"].rotation_euler'
                       for part, frames in clip["keys"].items() if any(_turns(frames))]
            if travel.length > 1e-4:
                ongoing.append('pose.bones["Root"].location')
            catkit_cycle_curves(action, slot, ongoing)
        animation.action = None
        if clip["keys"]:
            track = animation.nla_tracks.new()
            track.name = name
            strip = track.strips.new(name, 0, action)
            strip.action_slot = slot
            strip.name = name
            # Muted tracks keep the rest pose in the scene; exporters still read their strips.
            track.mute = True
        else:
            # Only expressions move: their tracks are on the shape keys.
            bpy.data.actions.remove(action)
        summary.append({
            "name": name, "loop": clip["loop"],
            "seconds": round(last / fps, 4),
            **({"asked": f"{asked:g} s. Keys sit on whole frames, {fps:g} a second: set "
                         "catkit_scene.render.fps to a rate it fits, such as 30 or 60, for its exact length."}
               if abs(asked - last / fps) > 5e-4 else {}),
            "parts": sorted(clip["keys"]),
            **({"expressions": sorted(clip["expressions"])} if clip.get("expressions") else {}),
            **({"rootTravel": [round(value, 4) for value in travel]} if travel.length > 1e-4 else {}),
        })
    _rest(rig)
    return summary


def _root_travel(clip):
    """How far a clip moves the Root bone from its first key to its last, in the scene's metres."""
    frames = clip["keys"].get("Root")
    if not frames:
        return Vector((0, 0, 0))
    return Vector(_channel(frames[-1][1], "move")) - Vector(_channel(frames[0][1], "move"))


def catkit_cycle_curves(action, slot, ongoing=()):
    """Give a looping clip cyclic curves: Bezier handles at its first and last keys then
    follow the motion through the seam instead of easing to a stop at it. The curves with a
    path in `ongoing`, root motion and whole turns, repeat with their offset, so they keep going."""
    from bpy_extras import anim_utils

    channels = anim_utils.action_get_channelbag_for_slot(action, slot)
    for curve in channels.fcurves if channels else []:
        cycles = next((modifier for modifier in curve.modifiers if modifier.type == "CYCLES"), None)
        if cycles is None:
            cycles = curve.modifiers.new("CYCLES")
        if curve.data_path in ongoing:
            cycles.mode_before = cycles.mode_after = "REPEAT_OFFSET"
        curve.update()


def catkit_imported_armatures(scene):
    """Armatures the asset brought, such as an imported Mixamo rig: every armature but CatKit's."""
    return [obj for obj in scene.objects if obj.type == "ARMATURE" and not obj.get(CATKIT_RIG_PROPERTY)]


def catkit_rest_armatures(scene):
    """Leave no clip active on an armature the asset brought, and its bones at rest.

    The glTF importer leaves its first clip active, which poses the mesh every report
    measures. Clips belong on NLA tracks, where the export reads them; an active action
    that is on none moves onto one named after it."""
    for rig in catkit_imported_armatures(scene):
        _track_active_action(rig)
        _rest(rig)


def _track_active_action(obj):
    """Move an object's active action onto an NLA track named after it, unless one has it."""
    data = obj.animation_data
    if not (data and data.action):
        return
    if not any(strip.action == data.action for track in data.nla_tracks for strip in track.strips):
        slot = data.action_slot
        track = data.nla_tracks.new()
        track.name = data.action.name
        strip = track.strips.new(data.action.name, round(data.action.frame_range[0]), data.action)
        strip.action_slot = slot
        track.mute = True
    data.action = None


def catkit_track_active_actions(scene):
    """Before a by-track export: an action asset code left active, on no track, would be left
    out of the GLB, so it moves onto a track. Poses stay as they are; CatKit's rig is skipped."""
    for obj in scene.objects:
        if not obj.get(CATKIT_RIG_PROPERTY):
            _track_active_action(obj)


def catkit_restore_loops(path, scene):
    """Put each imported clip's loop flag, from its glTF animation's extras, back on its
    track's action, which the importer leaves without it."""
    with open(path, "rb") as stream:
        data = stream.read()
    if data[:4] != b"glTF":
        return
    length = struct.unpack_from("<I", data, 12)[0]
    loops = {animation.get("name"): (animation.get("extras") or {}).get("loop")
             for animation in json.loads(data[20:20 + length]).get("animations", [])}
    for rig in catkit_imported_armatures(scene):
        for track in rig.animation_data.nla_tracks if rig.animation_data else []:
            if isinstance(loops.get(track.name), bool):
                for strip in track.strips:
                    if strip.action:
                        strip.action[CATKIT_LOOP_PROPERTY] = loops[track.name]


_BONE_PREFIX = re.compile(r"^.*:|^mixamorig\d*")
_WEIGHT_MODES = ("auto", "chain", "none")


def _short_bone(name):
    """A bone's name without its rig prefix: "mixamorig1:Hips" and "mixamorigHips" -> "Hips"."""
    return _BONE_PREFIX.sub("", name)


def _find_bone(rig, name):
    """A bone by its exact name, else by its name without the rig prefix."""
    if name in rig.data.bones:
        return name
    found = [bone.name for bone in rig.data.bones if _short_bone(bone.name) == _short_bone(name)]
    if len(found) == 1:
        return found[0]
    raise RuntimeError(
        f"{rig.name} has no bone {name!r}. Bones: {[bone.name for bone in rig.data.bones][:12]}...")


def _smooth(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def _to_chain(position, joints, lengths):
    """The nearest point of a polyline to `position`: (distance, segment, how far along that
    segment 0 to 1, arc length from the start, whether it is before the start)."""
    best = None
    for i, (a, b) in enumerate(zip(joints, joints[1:])):
        raw = (position - a).dot(b - a) / (b - a).length_squared
        t = max(0.0, min(1.0, raw))
        distance = (a.lerp(b, t) - position).length
        if best is None or distance < best[0]:
            best = (distance, i, t, sum(lengths[:i]) + t * lengths[i], i == 0 and raw < 0)
    return best


def catkit_add_bone_chain(rig, parent_bone, points, mesh=None, name="Chain", names=None,
                          weights="auto", radius=None, part=None):
    """Add bones for a tail, ears or hair to an imported rig, and weight the mesh to them.

    points: scene-metre positions along the part's centre line, from where it meets the body;
    N points make N-1 bones, each from one point to the next, the first parented to
    parent_bone (its exact name, or without the rig prefix: "Hips"). Positions are read in
    the scene, so a rig in centimetres under a 0.01 object scale works unchanged.
    mesh: a mesh object, a list of them, or None for every mesh skinned to the rig.
    name / names: the bones are called name1, name2, ..., or names. A name already on the
    rig, with or without its prefix, gets a .001 suffix, so a bone is never replaced; the
    names actually used are returned, in order.
    weights: "auto" hands the vertices near the chain to its bones by position along it,
    blended with their old weights: none right at the root, which stays with parent_bone,
    and fading out toward radius. "chain" hands every picked vertex wholly to the chain.
    "none" adds the bones only. Touched vertices end with at most 4 influences summing to 1.
    radius: how far from the chain a vertex still follows it, in metres; default 0.3 of the
    chain's length. Without it, part picks the vertices.
    part: optional function of a vertex's scene position returning whether it belongs to the part.
    """
    if rig.type != "ARMATURE" or rig.get(CATKIT_RIG_PROPERTY):
        raise RuntimeError(f"{rig.name} is not an imported armature.")
    if weights not in _WEIGHT_MODES:
        raise ValueError(f"weights is one of {_WEIGHT_MODES}, not {weights!r}.")
    joints = [Vector(point) for point in points]
    if len(joints) < 2 or len(joints) > 65:
        raise ValueError("points needs 2 to 65 positions: one bone per pair.")
    lengths = [(b - a).length for a, b in zip(joints, joints[1:])]
    if not all(math.isfinite(value) for point in joints for value in point):
        raise ValueError("points must be finite numbers.")
    if min(lengths) < 0.001:
        raise ValueError("Every point must be at least 1 mm from the next, or its bone has no length.")
    if names is not None and len(names) != len(lengths):
        raise ValueError(f"names needs {len(lengths)} names, one per bone.")
    parent = _find_bone(rig, parent_bone)
    if mesh is None:
        meshes = [obj for obj in rig.users_scene[0].objects if obj.type == "MESH" and _skinned_to(obj, rig)]
    else:
        meshes = list(mesh) if isinstance(mesh, (list, tuple)) else [mesh]
    for obj in meshes:
        if obj.type != "MESH" or not _skinned_to(obj, rig):
            raise RuntimeError(f"{obj.name} is not a mesh skinned to {rig.name}.")
    if weights != "none" and not meshes:
        raise RuntimeError(f"No mesh is skinned to {rig.name}; pass weights=\"none\" to add the bones only.")

    # Leftover vertex groups count as taken too, or a new bone would inherit their weights.
    taken = {_short_bone(bone.name) for bone in rig.data.bones}
    taken |= {_short_bone(group.name) for obj in meshes for group in obj.vertex_groups}
    used = []
    for i in range(len(lengths)):
        wanted = names[i] if names is not None else f"{name}{i + 1}"
        candidate, n = wanted, 0
        while _short_bone(candidate) in taken:
            n += 1
            candidate = f"{wanted}.{n:03d}"
        taken.add(_short_bone(candidate))
        used.append(candidate)

    view_layer = bpy.context.view_layer
    active, hidden = view_layer.objects.active, rig.hide_viewport
    if active and active.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    rig.hide_viewport = False
    view_layer.objects.active = rig
    inverse = rig.matrix_world.inverted()
    try:
        bpy.ops.object.mode_set(mode="EDIT")
        previous = rig.data.edit_bones[parent]
        for i, (start, end) in enumerate(zip(joints, joints[1:])):
            bone = rig.data.edit_bones.new(used[i])
            bone.head, bone.tail, bone.parent = inverse @ start, inverse @ end, previous
            used[i] = bone.name
            previous = bone
    finally:
        bpy.ops.object.mode_set(mode="OBJECT")
        rig.hide_viewport = hidden
        if active and active.name in view_layer.objects:
            view_layer.objects.active = active
    for pose_bone in (rig.pose.bones[bone] for bone in used):
        pose_bone.rotation_mode = "QUATERNION"

    if weights != "none":
        for obj in meshes:
            _weight_chain(rig, obj, used, joints, lengths, weights, radius, part)
    return used


def _position_key(position):
    return (round(position[0], 6), round(position[1], 6), round(position[2], 6))


class CatkitMeshPart:
    """One connected piece of a mesh: call it with a vertex's scene position to ask whether
    the vertex is in the piece, as catkit_add_bone_chain's part does. len() counts its
    vertices, indices lists them and weights() gives the bones they're skinned to."""

    def __init__(self, mesh, indices, positions):
        self.mesh, self.indices = mesh, sorted(indices)
        self._keys = {_position_key(positions[i]) for i in indices}

    def __call__(self, position):
        return _position_key(position) in self._keys

    def __len__(self):
        return len(self.indices)

    def weights(self):
        """Each vertex group's share of the piece's weight, largest first, such as
        {"mixamorig:Hips": 0.7, "mixamorig:LeftUpLeg": 0.3}: the bones it rides."""
        names = {group.index: group.name for group in self.mesh.vertex_groups}
        totals = {}
        for i in self.indices:
            for group in self.mesh.data.vertices[i].groups:
                if group.weight > 0:
                    totals[names[group.group]] = totals.get(names[group.group], 0.0) + group.weight
        whole = sum(totals.values()) or 1.0
        return {name: round(weight / whole, 3) for name, weight in
                sorted(totals.items(), key=lambda item: -item[1])}


def catkit_mesh_part(mesh, seed, within=None, weld=0.0001):
    """The connected piece of `mesh` around `seed`: a tail, an ear, a strap.

    seed: a scene position (the nearest vertex starts the piece) or a vertex index.
    Vertices joined by an edge belong together, and so do vertices within `weld` metres of
    each other, so a mesh split into a piece per face (Tripo's GLBs) joins up where its
    pieces touch. within: optional function of a scene position; the piece grows only
    through vertices it accepts, which cuts a part that is joined to the body, such as a
    tail welded on, without taking the body's nearby vertices that aren't connected to it.
    Positions are read at rest. Returns a CatkitMeshPart, which works as part= for
    catkit_add_bone_chain.
    """
    if mesh.type != "MESH" or not mesh.data.vertices:
        raise RuntimeError(f"{mesh.name} is not a mesh with vertices.")
    world = mesh.matrix_world
    positions = [world @ vertex.co for vertex in mesh.data.vertices]
    if isinstance(seed, int):
        if not 0 <= seed < len(positions):
            raise ValueError(f"seed {seed} is not a vertex of {mesh.name}; it has {len(positions)}.")
        start = seed
    else:
        point = Vector(seed)
        start = min(range(len(positions)), key=lambda i: (positions[i] - point).length_squared)
    inside = (lambda i: True) if within is None else (lambda i: bool(within(positions[i])))
    if not inside(start):
        raise ValueError(f"The seed vertex at {tuple(round(v, 3) for v in positions[start])} is outside within.")
    tree = kdtree.KDTree(len(positions))
    for i, position in enumerate(positions):
        tree.insert(position, i)
    tree.balance()
    edges = {}
    for edge in mesh.data.edges:
        a, b = edge.vertices
        edges.setdefault(a, []).append(b)
        edges.setdefault(b, []).append(a)
    piece, frontier = {start}, [start]
    while frontier:
        i = frontier.pop()
        near = [j for _, j, _ in tree.find_range(positions[i], weld)] if weld > 0 else []
        for j in edges.get(i, []) + near:
            if j not in piece and inside(j):
                piece.add(j)
                frontier.append(j)
    return CatkitMeshPart(mesh, piece, positions)


def _skinned_to(obj, rig):
    """Whether an Armature modifier binds the mesh to this rig, whichever rig is selected."""
    return any(modifier.type == "ARMATURE" and modifier.object == rig for modifier in obj.modifiers)


def _weight_chain(rig, obj, chain, joints, lengths, mode, radius, part):
    """Move the weight of the vertices that follow the chain onto its bones."""
    if radius is None and part is None:
        radius = 0.3 * sum(lengths)
    total = sum(lengths)
    first = lengths[0]
    bones = {bone.name for bone in rig.data.bones}
    groups = [obj.vertex_groups.get(bone) or obj.vertex_groups.new(name=bone) for bone in chain]
    names = {group.index: group.name for group in obj.vertex_groups}
    world = obj.matrix_world
    for vertex in obj.data.vertices:
        position = world @ vertex.co
        if part is not None and not part(position):
            continue
        distance, i, t, along, behind = _to_chain(position, joints, lengths)
        if radius is not None and distance > radius:
            continue
        if mode == "chain":
            influence = 1.0
        else:
            # Right at the root the vertex stays with the parent bone; the chain takes over
            # within the first segment, and its pull fades from 0.6 to 1 radius out.
            influence = 0.0 if behind else _smooth(along / first)
            if radius is not None and part is None:
                influence *= 1.0 - _smooth((distance / radius - 0.6) / 0.4)
        if influence <= 0:
            continue
        old = {names[g.group]: g.weight for g in vertex.groups if names.get(g.group) in bones}
        old_total = sum(old.values())
        blend = _smooth(t) if i + 1 < len(chain) else 0.0  # handed to the next bone by its head
        new = {chain[i]: (1 - blend) * influence}
        if blend:
            new[chain[i + 1]] = blend * influence
        if old_total > 0 and influence < 1:
            for bone, weight in old.items():
                new[bone] = new.get(bone, 0) + weight / old_total * (1 - influence)
        # glTF holds 4 joints a vertex: keep the strongest and make them sum to 1.
        kept = sorted(new.items(), key=lambda item: -item[1])[:4]
        kept_total = sum(weight for _, weight in kept)
        for bone in old:
            if bone not in dict(kept):
                obj.vertex_groups[bone].remove([vertex.index])
        for bone, weight in kept:
            obj.vertex_groups[bone].add([vertex.index], weight / kept_total, "REPLACE")


def catkit_armature_clips(scene):
    """Clips on armatures the asset brought, such as an imported Mixamo rig: one per NLA
    track, named after it. loop comes from the action's catkit_loop property, None without one."""
    fps = scene.render.fps / scene.render.fps_base
    clips = []
    for obj in catkit_imported_armatures(scene):
        for track in obj.animation_data.nla_tracks if obj.animation_data else []:
            strips = [strip for strip in track.strips if strip.action]
            if not strips:
                continue
            loop = strips[0].action.get(CATKIT_LOOP_PROPERTY)
            clips.append({
                "name": track.name, "loop": None if loop is None else bool(loop), "rig": obj.name,
                "seconds": round((max(strip.frame_end for strip in strips)
                                  - min(strip.frame_start for strip in strips)) / fps, 4),
            })
    return sorted(clips, key=lambda clip: (clip["name"], clip["rig"]))


def catkit_glb_frame_rate(path, rates=(24, 25, 30, 48, 50, 60, 120)):
    """The lowest common frame rate every animation key time of a GLB falls on, or None.

    Blender's importer turns key times into frames at the scene's rate, and the
    exporter samples whole frames, so a 30 fps clip in a 24 fps scene ends between
    frames and comes back a fraction of a frame short or long, opening its loop."""
    with open(path, "rb") as stream:
        data = stream.read()
    if data[:4] != b"glTF":
        return None
    length = struct.unpack_from("<I", data, 12)[0]
    document = json.loads(data[20:20 + length])
    binary = 20 + length + 8
    times = set()
    for animation in document.get("animations", []):
        for sampler in animation.get("samplers", []):
            accessor = document["accessors"][sampler["input"]]
            view = document.get("bufferViews", [])[accessor.get("bufferView", -1)] \
                if "bufferView" in accessor else None
            if view is None or accessor.get("componentType") != 5126 or view.get("buffer", 0) != 0:
                return None
            start = binary + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
            times.update(struct.unpack_from(f"<{accessor['count']}f", data, start))
    if not times:
        return None
    for rate in rates:
        if all(abs(time * rate - round(time * rate)) < 0.01 for time in times):
            return rate
    return None


def catkit_mark_loops(path, clips):
    """Record each clip's loop flag as its glTF animation's extras, which glTF has no field for."""
    loops = {clip["name"]: clip["loop"] for clip in clips if clip["loop"] is not None}
    with open(path, "rb") as stream:
        data = stream.read()
    length = struct.unpack_from("<I", data, 12)[0]
    document = json.loads(data[20:20 + length])
    for animation in document.get("animations", []):
        if animation.get("name") in loops:
            animation.setdefault("extras", {})["loop"] = loops[animation["name"]]
    text = json.dumps(document, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    rest = data[20 + length:]
    with open(path, "wb") as stream:
        stream.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(text) + len(rest)))
        stream.write(struct.pack("<II", len(text), 0x4E4F534A))
        stream.write(text)
        stream.write(rest)
