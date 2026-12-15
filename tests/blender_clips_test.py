"""Run with blender --background --factory-startup --python tests/blender_clips_test.py [-- FOLDER].

Builds a jointed critter with walk, hit and die clips, a hinged door with open and
close clips, a skinned worm with sway and die clips, and a tall and a short humanoid on
the standard skeleton sharing the humanoid-characters skill's moveset, through the CatKit
job runner, and checks the GLBs, the editable source and refinements. With a folder, their
GLBs are also copied there as jointed-critter.glb, hinged-door.glb, skinned-worm.glb,
humanoid-adult.glb and humanoid-chibi.glb: the fixtures are made this way.
"""
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import sys
import tempfile
import unittest

import bpy
from mathutils import Quaternion, Vector

ROOT = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("blender_job", ROOT / "scripts/blender_job.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
for helper in ("blender_palette.py", "blender_generators.py", "blender_construction.py", "blender_clips.py", "blender_surfaces.py", "blender_polyhaven.py", "blender_paint.py", "blender_shapes.py", "blender_cards.py", "blender_psx.py",
               "blender_views.py", "blender_outside.py"):
    exec((ROOT / "scripts" / helper).read_text(), module.__dict__)

CRITTER = '''
def part(name, size, location, pivot=(0, 0, 0), parent=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.data.transform(Matrix.Translation([-value for value in pivot]) @ Matrix.Diagonal((*size, 1)))
    obj.location = [a + b for a, b in zip(location, pivot)]
    if parent:
        obj.parent = parent
        obj.matrix_parent_inverse = parent.matrix_world.inverted()
    return obj

from mathutils import Matrix
body = part("body", (0.4, 0.3, 0.3), (0, 0, 0.45))
part("head", (0.25, 0.25, 0.25), (0, 0, 0.75), parent=body)
part("leg_l", (0.1, 0.1, 0.3), (0.12, 0, 0.15), pivot=(0, 0, 0.15), parent=body)
part("leg_r", (0.1, 0.1, 0.3), (-0.12, 0, 0.15), pivot=(0, 0, 0.15), parent=body)
catkit_add_clip("walk", {
    "leg_l": [(0, {"rotate": (30, 0, 0)}), (0.5, {"rotate": (-30, 0, 0)}), (1, {"rotate": (30, 0, 0)})],
    "leg_r": [(0, {"rotate": (-30, 0, 0)}), (0.5, {"rotate": (30, 0, 0)}), (1, {"rotate": (-30, 0, 0)})],
    "body": [(0, {}), (0.25, {"move": (0, 0, 0.04)}), (0.5, {}), (0.75, {"move": (0, 0, 0.04)}), (1, {})],
}, loop=True)
catkit_add_clip("hit", {
    "body": [(0, {}), (0.1, {"rotate": (-20, 0, 0), "move": (0, 0.05, 0)}), (0.4, {})],
    "head": [(0, {}), (0.1, {"scale": 1.2}), (0.4, {})],
})
catkit_add_clip("die", {
    "body": [(0, {}), (0.3, {"rotate": (-45, 0, 0)}), (0.6, {"rotate": (-90, 0, 0), "move": (0, 0, -0.29)}),
             (1.0, {"rotate": (-90, 0, 0), "move": (0, 0, -0.29)})],
})
'''

# A door frame that never moves, and a leaf with its handle that swings 100° on a hinge.
DOOR = '''
from mathutils import Matrix
def part(name, size, location, pivot=(0, 0, 0), parent=None, color=(0.35, 0.3, 0.3, 1)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.data.transform(Matrix.Translation([-value for value in pivot]) @ Matrix.Diagonal((*size, 1)))
    obj.location = [a + b for a, b in zip(location, pivot)]
    material = bpy.data.materials.new(name)
    material.diffuse_color = color
    obj.data.materials.append(material)
    if parent:
        obj.parent = parent
        obj.matrix_parent_inverse = parent.matrix_world.inverted()
    return obj

part("post_l", (0.12, 0.2, 2.2), (-0.56, 0, 1.1))
part("post_r", (0.12, 0.2, 2.2), (0.56, 0, 1.1))
part("lintel", (1.24, 0.2, 0.14), (0, 0, 2.13))
leaf = part("leaf", (1.0, 0.06, 2.04), (0, 0, 1.02), pivot=(-0.5, 0, 0), color=(0.62, 0.42, 0.22, 1))
part("handle", (0.04, 0.16, 0.04), (0.38, 0, 1.0), parent=leaf, color=(0.85, 0.7, 0.3, 1))
catkit_add_clip("open", {"leaf": [(0, {}), (0.8, {"rotate": (0, 0, -100)})]})
catkit_add_clip("close", {"leaf": [(0, {"rotate": (0, 0, -100)}), (0.8, {})]})
'''

# A worm of one bending mesh on a three-bone spine, wearing a hat attached to its top bone.
WORM = '''
bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=0.12, depth=0.9, location=(0, 0, 0.45))
body = bpy.context.object
body.name = "body"
import bmesh
mesh = bmesh.new()
mesh.from_mesh(body.data)
sides = [edge for edge in mesh.edges if abs(edge.verts[0].co.z - edge.verts[1].co.z) > 0.1]
bmesh.ops.subdivide_edges(mesh, edges=sides, cuts=11, use_grid_fill=True)
mesh.to_mesh(body.data)
mesh.free()
bpy.ops.mesh.primitive_cone_add(radius1=0.14, depth=0.15, location=(0, 0, 0.97))
bpy.context.object.name = "hat"
catkit_add_skeleton({
    "base": {"head": (0, 0, 0), "tail": (0, 0, 0.3)},
    "mid": {"head": (0, 0, 0.3), "tail": (0, 0, 0.6), "parent": "base"},
    "top": {"head": (0, 0, 0.6), "tail": (0, 0, 0.9), "parent": "mid"},
}, meshes=["body"], attach={"hat": "top"})
catkit_add_clip("sway", {
    "mid": [(0, {}), (0.5, {"rotate": (0, 30, 0)}), (1, {})],
    "top": [(0, {}), (0.5, {"rotate": (0, 30, 0)}), (1, {})],
}, loop=True)
catkit_add_clip("die", {"base": [(0, {}), (0.5, {"rotate": (-90, 0, 0), "move": (0, 0, 0.15)})]})
'''


def read_glb(path):
    raw = Path(path).read_bytes()
    length = struct.unpack_from("<I", raw, 12)[0]
    return json.loads(raw[20:20 + length])


def clips_of(document):
    return {
        animation["name"]: {
            "loop": animation.get("extras", {}).get("loop"),
            "targets": sorted({document["nodes"][channel["target"]["node"]]["name"] for channel in animation["channels"]}),
        }
        for animation in document.get("animations", [])
    }


def rotation_samples(path, clip, node):
    """A node's exported (time, quaternion) samples in a clip."""
    raw = Path(path).read_bytes()
    length = struct.unpack_from("<I", raw, 12)[0]
    document = json.loads(raw[20:20 + length])
    binary = 20 + length + 8

    def floats(index, width):
        accessor = document["accessors"][index]
        view = document["bufferViews"][accessor["bufferView"]]
        values = struct.unpack_from(f"<{accessor['count'] * width}f", raw,
                                    binary + view.get("byteOffset", 0) + accessor.get("byteOffset", 0))
        return [values[i * width:(i + 1) * width] for i in range(accessor["count"])]

    animation = next(item for item in document["animations"] if item["name"] == clip)
    channel = next(channel for channel in animation["channels"] if channel["target"]["path"] == "rotation"
                   and document["nodes"][channel["target"]["node"]]["name"] == node)
    sampler = animation["samplers"][channel["sampler"]]
    return list(zip([time for time, in floats(sampler["input"], 1)], floats(sampler["output"], 4)))


def weight_peaks(path):
    """The highest weight each clip gives each expression, from the GLB's own samples."""
    with open(path, "rb") as stream:
        data = stream.read()
    length = struct.unpack_from("<I", data, 12)[0]
    document = json.loads(data[20:20 + length])
    binary = 20 + length + 8
    names = next(mesh["extras"]["targetNames"] for mesh in document["meshes"] if mesh.get("extras", {}).get("targetNames"))
    peaks = {}
    for animation in document["animations"]:
        for channel in animation["channels"]:
            if channel["target"]["path"] != "weights":
                continue
            accessor = document["accessors"][animation["samplers"][channel["sampler"]]["output"]]
            view = document["bufferViews"][accessor["bufferView"]]
            start = binary + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
            values = struct.unpack_from(f"<{accessor['count']}f", data, start)
            peaks[animation["name"]] = {name: round(max(values[index::len(names)]), 2)
                                        for index, name in enumerate(names)}
    return peaks


def degrees_between(p, q):
    return math.degrees(2 * math.acos(min(1, abs(sum(a * b for a, b in zip(p, q))))))


def turn_steps(path, clip, node):
    """Degrees a node turns between consecutive exported samples of a clip."""
    turns = [turn for _, turn in rotation_samples(path, clip, node)]
    return [degrees_between(p, q) for p, q in zip(turns, turns[1:])]


FACE = '''
bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=0.25, location=(0, 0, 0.3))
head = bpy.context.object
head.name = "head"
eye = (0.09, -0.21, 0.36)
added = catkit_add_vertices(head, eye, (0.07, 0.1, 0.06))
assert added > 0
catkit_add_vertices(head, (-0.09, -0.21, 0.36), (0.07, 0.1, 0.06))
moved = catkit_add_expression(head, "blink", {"at": eye, "radius": (0.07, 0.1, 0.06), "scale": (1, 1, 0.1), "mirror": True})
assert moved["head"] >= 12
catkit_add_expression(head, "smile", {"at": (0.06, -0.22, 0.2), "radius": 0.1, "move": (0.01, 0, 0.02), "mirror": True})
catkit_add_skeleton({
    "neck": {"head": (0, 0, 0.05), "tail": (0, 0, 0.3)},
    "crown": {"head": (0, 0, 0.3), "tail": (0, 0, 0.5), "parent": "neck"},
}, meshes=["head"])
catkit_add_clip("blink", expressions={"blink": [(0, 0), (0.0833, 1), (0.1667, 0)]})
catkit_add_clip("talk", {"crown": [(0, {}), (0.5, {"rotate": (10, 0, 0)}), (1, {})]}, loop=True,
                expressions={"smile": [(0, 0), (0.5, 1), (1, 0)]})
catkit_add_clip("nod", {"crown": [(0, {}), (0.5, {"rotate": (15, 0, 0)})]})
catkit_add_clip("grin", expressions={"smile": [(0, 1), (0.5, 1)]})
'''


SKILL = (ROOT / "agent/skills/humanoid-characters/SKILL.md").read_text()
MOVESET = next(code for code in re.findall(r"```python\n(.*?)```", SKILL, re.S) if "def add_moveset" in code)

# Two characters of very different proportions on the standard humanoid, in a T-pose: an
# adult 1.8 m tall and a 1 m chibi with a big head. Each bone carries a box of the body,
# weighted to it by hand; an empty marks the left ankle.
ADULT = {
    "Hips": (0, 0, 0.95), "Spine": (0, 0, 1.05), "Chest": (0, 0, 1.25), "Neck": (0, 0, 1.48),
    "Head": (0, 0, 1.56), "HeadTop": (0, 0, 1.8),
    "LeftShoulder": (0.03, 0, 1.44), "LeftUpperArm": (0.18, 0, 1.44), "LeftLowerArm": (0.46, 0, 1.44),
    "LeftHand": (0.72, 0, 1.44), "LeftHandTip": (0.88, 0, 1.44),
    "LeftUpperLeg": (0.1, 0, 0.92), "LeftLowerLeg": (0.1, 0, 0.5), "LeftFoot": (0.1, 0.02, 0.08),
    "LeftToes": (0.1, -0.1, 0.02), "LeftToesTip": (0.1, -0.17, 0.02),
}
CHIBI = {
    "Hips": (0, 0, 0.36), "Spine": (0, 0, 0.42), "Chest": (0, 0, 0.52), "Neck": (0, 0, 0.6),
    "Head": (0, 0, 0.63), "HeadTop": (0, 0, 1.0),
    "LeftShoulder": (0.02, 0, 0.58), "LeftUpperArm": (0.12, 0, 0.58), "LeftLowerArm": (0.24, 0, 0.58),
    "LeftHand": (0.34, 0, 0.58), "LeftHandTip": (0.42, 0, 0.58),
    "LeftUpperLeg": (0.08, 0, 0.34), "LeftLowerLeg": (0.08, 0, 0.19), "LeftFoot": (0.08, 0.01, 0.05),
    "LeftToes": (0.08, -0.06, 0.015), "LeftToesTip": (0.08, -0.11, 0.015),
}
HUMANOID = '''
import bmesh
from mathutils import Vector
J = {name: Vector(point) for name, point in JOINTS.items()}
for name in list(J):
    if name.startswith("Left"):
        J["Right" + name[4:]] = Vector((-J[name].x, J[name].y, J[name].z))
SEGMENTS = [("Hips", "Hips", "Spine", 0.5), ("Spine", "Spine", "Chest", 0.5), ("Chest", "Chest", "Neck", 0.6),
            ("Neck", "Neck", "Head", 0.25), ("Head", "Head", "HeadTop", 0.45)]
for side in ("Left", "Right"):
    SEGMENTS += [(f"{side}{a}", f"{side}{a}", f"{side}{b}", r) for a, b, r in (
        ("Shoulder", "UpperArm", 0.2), ("UpperArm", "LowerArm", 0.18), ("LowerArm", "Hand", 0.15),
        ("Hand", "HandTip", 0.12), ("UpperLeg", "LowerLeg", 0.25), ("LowerLeg", "Foot", 0.2),
        ("Foot", "Toes", 0.2), ("Toes", "ToesTip", 0.18))]
size = J["HeadTop"].z
mesh = bpy.data.meshes.new("Body")
body = bpy.data.objects.new("Body", mesh)
catkit_scene.collection.objects.link(body)
built = bmesh.new()
ranges = []
for bone, a, b, radius in SEGMENTS:
    start = len(built.verts)
    centre, span = (J[a] + J[b]) / 2, J[b] - J[a]
    half = Vector([max(abs(value) / 2, radius * size * 0.12) for value in span])
    for corner in [(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]:
        built.verts.new(centre + Vector([c * h for c, h in zip(corner, half)]))
    built.verts.ensure_lookup_table()
    v = built.verts[start:]
    for face in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
        built.faces.new([v[i] for i in face])
    ranges.append((bone, start, len(built.verts)))
built.to_mesh(mesh)
built.free()
for bone, start, end in ranges:
    body.vertex_groups.new(name=bone).add(list(range(start, end)), 1.0, "REPLACE")
marker = bpy.data.objects.new("ankle_l", None)
catkit_scene.collection.objects.link(marker)
marker.location = J["LeftFoot"]
catkit_add_humanoid(JOINTS, meshes=["Body"], attach={"ankle_l": "LeftFoot"})
from moveset import add_moveset
add_moveset()
'''


class BlenderClipTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        # A user's own action with a clip's name must not rename the exported clip.
        self.user_action = bpy.data.actions.new("walk")
        self.user_action.use_fake_user = True

    def tearDown(self):
        bpy.data.actions.remove(self.user_action)
        self.work.cleanup()

    def posed(self, path, clip, seconds, name):
        """An object of an exported GLB at a time in one of its clips, in Blender's axes:
        its origin and its deformed vertices."""
        original = bpy.context.window.scene
        scene = bpy.data.scenes.new("CatKit clip check")
        bpy.context.window.scene = scene
        before = {kind: set(getattr(bpy.data, kind)) for kind in ("objects", "meshes", "armatures", "actions", "materials")}
        try:
            bpy.ops.import_scene.gltf(filepath=str(path))
            rig = next(obj for obj in scene.objects if obj.type == "ARMATURE")
            rig.animation_data.action = None
            for track in rig.animation_data.nla_tracks:
                track.mute = True
            track = next(track for track in rig.animation_data.nla_tracks if track.strips[0].action.name.startswith(clip))
            track.mute = False
            # The importer starts clips at the scene's first frame.
            scene.frame_set(scene.frame_start + round(seconds * scene.render.fps))
            obj = scene.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get())
            return obj.matrix_world.translation.copy(), [obj.matrix_world @ vertex.co for vertex in obj.data.vertices] if obj.data else []
        finally:
            bpy.context.window.scene = original
            bpy.data.scenes.remove(scene)
            for kind, items in before.items():
                collection = getattr(bpy.data, kind)
                for item in list(collection):
                    if item not in items:
                        collection.remove(item)

    def run_job(self, code, input=None, source_input=None, output="output.glb"):
        config = {"work": self.work.name, "code": code, "report": os.path.join(self.work.name, "report.json"),
                  "references": {}}
        if input:
            config["input"] = input
        if source_input:
            config["sourceInput"] = source_input
        if output:
            config["output"] = os.path.join(self.work.name, output)
            config["source"] = os.path.join(self.work.name, output.replace(".glb", ".blend"))
        module.run_catkit_job(config)
        return json.loads(Path(config["report"]).read_text())

    def test_a_length_between_frames_says_what_was_asked(self):
        code = ("bpy.ops.mesh.primitive_cube_add()\nbpy.context.object.name = 'Cart'\n"
                "catkit_add_clip('roll', {'Cart': [(0, {}), (1.2, {'move': (1, 0, 0)})]})")
        clip = self.run_job(code)["clips"][0]
        self.assertEqual(clip["seconds"], 1.2083)
        self.assertRegex(clip["asked"], r"^1\.2 s\. .*24 a second.*render\.fps")
        clip = self.run_job(f"catkit_scene.render.fps = 30\n{code}")["clips"][0]
        self.assertEqual((clip["seconds"], "asked" in clip), (1.2, False))

    def test_clips_export_from_a_rig_and_survive_refinement(self):
        report = self.run_job(CRITTER)
        self.assertEqual([(clip["name"], clip["loop"], clip["seconds"]) for clip in report["clips"]],
                         [("die", False, 1.0), ("hit", False, 0.4167), ("walk", True, 1.0)])
        # Bounds are measured at rest, not in a clip's pose.
        self.assertAlmostEqual(report["bounds"]["min"][2], 0, places=4)
        self.assertAlmostEqual(report["bounds"]["max"][2], 0.875, places=4)
        document = read_glb(Path(self.work.name, "output.glb"))
        clips = clips_of(document)
        self.assertEqual(sorted(clips), ["die", "hit", "walk"])
        self.assertEqual([clips[name]["loop"] for name in ("die", "hit", "walk")], [False, False, True])
        self.assertTrue({"body_joint", "leg_l_joint", "leg_r_joint"} <= set(clips["walk"]["targets"]))
        names = {node["name"] for node in document["nodes"]}
        self.assertTrue({"body", "head", "leg_l", "leg_r", "CatKit rig"} <= names)
        for animation in document["animations"]:
            times = document["accessors"][animation["samplers"][0]["input"]]
            self.assertAlmostEqual(times["min"][0], 0, places=4)
        self.assertNotIn("walk", [action.name for action in bpy.data.actions if action != self.user_action])

        # The asset code sees plain parented parts, and the clips carry over.
        refined = self.run_job('''
names = sorted(obj.name for obj in catkit_scene.objects)
assert names == ["body", "head", "leg_l", "leg_r"], names
assert catkit_scene.objects["leg_l"].parent.name == "body"
assert sorted(catkit_clips()) == ["die", "hit", "walk"]
catkit_remove_clip("hit")
catkit_scene.objects["head"].scale = (1.1, 1.1, 1.1)
''', source_input=os.path.join(self.work.name, "output.blend"), output="refined.glb")
        self.assertEqual([clip["name"] for clip in refined["clips"]], ["die", "walk"])
        self.assertEqual(sorted(clips_of(read_glb(Path(self.work.name, "refined.glb")))), ["die", "walk"])

        # A revision without Blender source refines from its GLB, which carries the clips too.
        from_glb = self.run_job('''
names = sorted(obj.name for obj in catkit_scene.objects)
assert names == ["body", "head", "leg_l", "leg_r"], names
assert sorted(catkit_clips()) == ["die", "walk"]
''', input=os.path.join(self.work.name, "refined.glb"), output="from-glb.glb")
        self.assertEqual([clip["name"] for clip in from_glb["clips"]], ["die", "walk"])
        self.assertAlmostEqual(from_glb["bounds"]["max"][2], refined["bounds"]["max"][2], places=4)
        self.assertEqual(clips_of(read_glb(Path(self.work.name, "from-glb.glb")))["walk"]["loop"], True)

        if OUTPUT:
            shutil.copyfile(Path(self.work.name, "output.glb"), Path(OUTPUT, "jointed-critter.glb"))

    def test_loops_flow_through_their_seam(self):
        # The fin passes through rest mid-swing at the loop point: easing there would hitch every loop.
        self.run_job("""
bpy.ops.mesh.primitive_cube_add(size=0.4, location=(0, 0, 0.2))
bpy.context.object.name = "body"
bpy.ops.mesh.primitive_cube_add(size=0.1, location=(0.3, 0, 0.3))
bpy.context.object.name = "fin"
catkit_add_clip("swim", {"fin": [(0, {}), (0.25, {"rotate": (40, 0, 0)}), (0.75, {"rotate": (-40, 0, 0)}), (1, {})]},
                loop=True)
""")
        turns = turn_steps(Path(self.work.name, "output.glb"), "swim", "fin_joint")
        seam = (turns[0] + turns[-1]) / 2
        self.assertGreater(seam, 0.85 * (turns[1] + turns[-2]) / 2, turns)

    def test_whole_turns_loop_at_an_even_speed(self):
        # A part, and a skinned bone whose quaternion can't tell a whole turn from none.
        self.run_job("""
bpy.ops.mesh.primitive_cube_add(size=0.4, location=(0, 0, 0.2))
bpy.context.object.name = "tower"
bpy.ops.mesh.primitive_cube_add(size=0.3, location=(0, -0.3, 0.8))
bpy.context.object.name = "blades"
bpy.ops.mesh.primitive_cylinder_add(radius=0.1, depth=0.4, location=(0.8, 0, 0.2))
bpy.context.object.name = "screw"
catkit_add_skeleton({"drive": {"head": (0.8, 0, 0), "tail": (0.8, 0, 0.4)}}, meshes=["screw"])
catkit_add_clip("turn", {
    "blades": [(0, {}), (2, {"rotate": (0, 360, 0)})],
    "drive": [(0, {"rotate": (0, 0, 90)}), (2, {"rotate": (0, 0, -630)})],
}, loop=True)
catkit_add_clip("once", {"drive": [(0, {}), (0.5, {"rotate": (0, 0, 180)}), (1, {"rotate": (0, 0, 360)})]})
""")
        file = Path(self.work.name, "output.glb")
        for clip, node, total in (("turn", "blades_joint", 360), ("turn", "drive", 720), ("once", "drive", 360)):
            with self.subTest(clip=clip, node=node):
                turns = turn_steps(file, clip, node)
                self.assertLess(max(turns), 45)
                self.assertAlmostEqual(sum(turns), total, delta=1)
                if clip == "turn":
                    # No easing anywhere, least of all at the seam.
                    self.assertAlmostEqual(min(turns), max(turns), delta=0.2)
                # One way all along: the axis never flips.
                rotations = [Quaternion((w, x, y, z)) for _, (x, y, z, w) in rotation_samples(file, clip, node)]
                steps = [(after @ before.inverted()) for before, after in zip(rotations, rotations[1:])]
                axes = [(-step if step.w < 0 else step).axis for step in steps if step.angle > 1e-3]
                self.assertTrue(all(axis.dot(axes[0]) > 0.99 for axis in axes))

    def test_looping_clips_hold_parts_keyed_over_part_of_them(self):
        # A flick that should play once a loop and hold, and a nod that starts late:
        # cyclic curves must not repeat either within the clip.
        self.run_job("""
bpy.ops.mesh.primitive_cube_add(size=0.4, location=(0, 0, 0.2))
bpy.context.object.name = "body"
for name, x in (("fin", 0.3), ("tail", -0.3)):
    bpy.ops.mesh.primitive_cube_add(size=0.1, location=(x, 0, 0.3))
    bpy.context.object.name = name
catkit_add_clip("idle", {
    "body": [(0, {}), (0.5, {"move": (0, 0, 0.02)}), (1, {})],
    "fin": [(0, {}), (0.15, {"rotate": (50, 0, 0)}), (0.3, {})],
    "tail": [(0.4, {}), (0.6, {"rotate": (0, 30, 0)}), (0.8, {})],
}, loop=True)
""")
        path = Path(self.work.name, "output.glb")
        fin = rotation_samples(path, "idle", "fin_joint")
        self.assertGreater(max(degrees_between(fin[0][1], turn) for _, turn in fin), 40)
        self.assertLess(max(degrees_between(fin[0][1], turn) for time, turn in fin if time >= 0.3), 0.5)
        tail = rotation_samples(path, "idle", "tail_joint")
        self.assertLess(max(degrees_between(tail[0][1], turn) for time, turn in tail if time <= 0.4), 0.5)
        self.assertLess(max(degrees_between(tail[0][1], turn) for time, turn in tail if time >= 0.8), 0.5)

    def test_clips_on_an_armature_the_asset_brought_export_by_track(self):
        # An imported rig keeps its own armature; the asset code keys it with actions on NLA tracks.
        stray = bpy.data.actions.new("stray")
        stray.use_fake_user = True
        self.addCleanup(bpy.data.actions.remove, stray)
        # Keyed at 30 fps, 14 frames long: a fraction of a frame at Blender's default 24.
        code = """
catkit_scene.render.fps = 30
data = bpy.data.armatures.new("Armature")
rig = bpy.data.objects.new("Armature", data)
catkit_scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
hips = data.edit_bones.new("mixamorig:Hips")
hips.head, hips.tail = (0, 0, 0.5), (0, 0, 0.7)
leg = data.edit_bones.new("mixamorig:LeftUpLeg")
leg.head, leg.tail, leg.parent = (0.1, 0, 0.5), (0.1, 0, 0.1), hips
bpy.ops.object.mode_set(mode="OBJECT")
bpy.ops.mesh.primitive_cube_add(size=0.3, location=(0, 0, 0.4))
body = bpy.context.object
body.name = "body"
for name in ("mixamorig:Hips", "mixamorig:LeftUpLeg"):
    body.vertex_groups.new(name=name).add([v.index for v in body.data.vertices], 0.5, "REPLACE")
body.modifiers.new("Armature", "ARMATURE").object = rig
body.parent = rig
animation = rig.animation_data_create()
for name, loop in (("run", True), ("jump", False)):
    animation.action = action = bpy.data.actions.new(name)
    bone = rig.pose.bones["mixamorig:LeftUpLeg"]
    bone.rotation_mode = "QUATERNION"
    for frame, angle in ((1, 0), (8, 0.5), (15, 0)):
        bone.rotation_quaternion = (math.cos(angle / 2), math.sin(angle / 2), 0, 0)
        bone.keyframe_insert("rotation_quaternion", frame=frame)
    action["catkit_loop"] = loop
    slot = animation.action_slot
    animation.action = None
    track = animation.nla_tracks.new()
    track.name = name
    track.strips.new(name, 1, action).action_slot = slot
    track.mute = True
bone.rotation_quaternion = (1, 0, 0, 0)
"""
        report = self.run_job("import math\n" + code)
        self.assertEqual(report["clips"], [])
        self.assertEqual(report["rigClips"], [
            {"name": "jump", "loop": False, "rig": "Armature", "seconds": 0.4667},
            {"name": "run", "loop": True, "rig": "Armature", "seconds": 0.4667}])
        # The session's own "walk" and "stray" actions stay out, and track names win over action names.
        clips = clips_of(read_glb(Path(self.work.name, "output.glb")))
        self.assertEqual(sorted(clips), ["jump", "run"])
        self.assertEqual((clips["run"]["loop"], clips["jump"]["loop"]), (True, False))
        refined = self.run_job("pass", source_input=os.path.join(self.work.name, "output.blend"), output="refined.glb")
        self.assertEqual([clip["name"] for clip in refined["rigClips"]], ["jump", "run"])
        self.assertEqual(clips_of(read_glb(Path(self.work.name, "refined.glb")))["run"]["loop"], True)
        # A GLB without Blender source imports at the rate its clips were sampled at, so they
        # keep their length and start at 0 instead of the scene's first frame.
        from_glb = self.run_job("""
rig = catkit_scene.objects["Armature"]
# The import leaves no clip active, so the scene the code sees is at rest.
assert rig.animation_data.action is None, rig.animation_data.action
assert all(bone.matrix_basis.to_quaternion().angle < 1e-6 for bone in rig.pose.bones)
""", input=os.path.join(self.work.name, "output.glb"), output="from-glb.glb")
        # The loop flags come back from the GLB's animation extras.
        self.assertEqual([(clip["name"], clip["seconds"], clip["loop"]) for clip in from_glb["rigClips"]],
                         [("jump", 0.4667, False), ("run", 0.4667, True)])
        document = read_glb(Path(self.work.name, "from-glb.glb"))
        run = next(animation for animation in document["animations"] if animation["name"] == "run")
        times = document["accessors"][run["samplers"][0]["input"]]
        self.assertAlmostEqual(times["min"][0], 0, places=4)
        self.assertAlmostEqual(times["max"][0], 14 / 30, places=4)
        # Removing every clip removes them from the GLB, including the one the import left active.
        bare = self.run_job("""
rig = catkit_scene.objects["Armature"]
for track in list(rig.animation_data.nla_tracks):
    rig.animation_data.nla_tracks.remove(track)
""", input=os.path.join(self.work.name, "output.glb"), output="bare.glb")
        self.assertNotIn("rigClips", bare)
        self.assertNotIn("animations", read_glb(Path(self.work.name, "bare.glb")))
        # A clip keyed straight onto the active action, on no track, still exports in that job.
        keyed = self.run_job("""
import math
rig = catkit_scene.objects["Armature"]
animation = rig.animation_data_create()
animation.action = bpy.data.actions.new("wave")
bone = rig.pose.bones["mixamorig:LeftUpLeg"]
bone.rotation_mode = "QUATERNION"
for frame, angle in ((1, 0), (8, 0.5), (15, 0)):
    bone.rotation_quaternion = (math.cos(angle / 2), math.sin(angle / 2), 0, 0)
    bone.keyframe_insert("rotation_quaternion", frame=frame)
""", input=os.path.join(self.work.name, "bare.glb"), output="keyed.glb")
        self.assertEqual([clip["name"] for clip in keyed["rigClips"]], ["wave"])
        self.assertEqual(sorted(clips_of(read_glb(Path(self.work.name, "keyed.glb")))), ["wave"])

    def test_parts_left_behind_by_a_moving_part_are_reported(self):
        report = self.run_job('''
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
bpy.context.object.name = "body"
bpy.ops.mesh.primitive_cube_add(size=1, location=(1, 0, 0.5))
wing = bpy.context.object
wing.name = "wing"
bpy.ops.mesh.primitive_cube_add(size=0.2, location=(1, 0, 0.5))
bpy.context.object.name = "spar"
bpy.ops.mesh.primitive_cube_add(size=0.2, location=(1.2, 0, 0.5))
rib = bpy.context.object
rib.name = "rib"
rib.parent = wing
rib.matrix_parent_inverse = wing.matrix_world.inverted()
catkit_add_clip("flap", {"wing": [(0, {}), (0.5, {"rotate": (0, 30, 0)}), (1, {})]}, loop=True)
''')
        self.assertEqual(report["warnings"], [
            "Clips move wing, but spar sits on it without being its child, so it stays "
            "behind when it moves. Parent it to wing."])

    def test_a_door_swings_its_leaf_and_handle_on_a_hinge(self):
        report = self.run_job(DOOR)
        self.assertEqual(report["warnings"], [])
        self.assertEqual([(clip["name"], clip["parts"]) for clip in report["clips"]],
                         [("close", ["leaf"]), ("open", ["leaf"])])
        path = Path(self.work.name, "output.glb")
        # The handle rides on the leaf, round the hinge at x = -0.5, to the open side.
        handle, _ = self.posed(path, "open", 0.8, "handle")
        self.assertAlmostEqual(handle.y, -0.88 * math.sin(math.radians(100)), places=3)
        frame, _ = self.posed(path, "open", 0.8, "post_r")
        self.assertAlmostEqual(frame.x, 0.56, places=4)
        if OUTPUT:
            shutil.copyfile(path, Path(OUTPUT, "hinged-door.glb"))

    def test_skeletons_bend_meshes_and_survive_refinement(self):
        report = self.run_job(WORM)
        self.assertEqual(report["warnings"], [])
        self.assertEqual(report["skeleton"], {"bones": 3, "meshes": ["body"], "attached": {"hat": "top"}})
        self.assertEqual([(clip["name"], clip["loop"]) for clip in report["clips"]], [("die", False), ("sway", True)])
        self.assertAlmostEqual(report["bounds"]["max"][2], 1.045, places=3)
        document = read_glb(Path(self.work.name, "output.glb"))
        skin = document["skins"][0]
        joints = {document["nodes"][index]["name"] for index in skin["joints"]}
        self.assertTrue({"base", "mid", "top"} <= joints)
        body = next(node for node in document["nodes"] if node.get("name") == "body")
        self.assertEqual(body["skin"], 0)
        # Skinned meshes ignore their parents, so glTF validators want them at the root.
        self.assertIn(document["nodes"].index(body), document["scenes"][0]["nodes"])
        attributes = document["meshes"][body["mesh"]]["primitives"][0]["attributes"]
        self.assertTrue({"JOINTS_0", "WEIGHTS_0"} <= set(attributes))
        clips = clips_of(document)
        self.assertTrue(clips["sway"]["loop"])
        self.assertTrue({"mid", "top"} <= set(clips["sway"]["targets"]))
        # The hat rides its joint, which hangs from the top bone.
        hat_joint = next(node for node in document["nodes"] if node.get("name") == "hat_joint")
        top = next(node for node in document["nodes"] if node.get("name") == "top")
        self.assertIn(document["nodes"].index(hat_joint), top.get("children", []))

        # Turns are about the scene's axes at each bone's head: 30 degrees about Y at mid
        # and another 30 at top tip the worm towards +X, carrying the hat 0.37 m above top's head.
        hat, _ = self.posed(Path(self.work.name, "output.glb"), "sway", 0.5, "hat")
        bend = math.radians(30)
        self.assertAlmostEqual(hat.x, 0.3 * math.sin(bend) + 0.37 * math.sin(2 * bend), places=3)
        self.assertAlmostEqual(hat.y, 0, places=3)
        self.assertAlmostEqual(hat.z, 0.3 + 0.3 * math.cos(bend) + 0.37 * math.cos(2 * bend), places=3)
        # The body bends with the bones: its base stays, its top follows top's tail.
        _, body = self.posed(Path(self.work.name, "output.glb"), "sway", 0.5, "body")
        self.assertLess(max(abs(point.x) for point in body if point.z < 0.05), 0.13)
        tip = max(body, key=lambda point: point.x)
        self.assertGreater(tip.x, 0.3 * math.sin(bend) + 0.3 * math.sin(2 * bend) - 0.03)

        # The asset code sees an unbound mesh and its saved skeleton.
        refined = self.run_job('''
body = catkit_scene.objects["body"]
assert body.parent is None and not body.modifiers and not body.vertex_groups, (body.parent, list(body.modifiers), list(body.vertex_groups))
assert catkit_scene.objects["hat"].parent is None
assert sorted(catkit_skeleton()["bones"]) == ["base", "mid", "top"]
assert sorted(obj.name for obj in catkit_scene.objects) == ["body", "hat"], [obj.name for obj in catkit_scene.objects]
''', source_input=os.path.join(self.work.name, "output.blend"), output="refined.glb")
        self.assertEqual(refined["warnings"], [])
        self.assertAlmostEqual(refined["bounds"]["max"][2], report["bounds"]["max"][2], places=4)

        # The GLB carries the skeleton to refinements without Blender source.
        from_glb = self.run_job('''
body = catkit_scene.objects["body"]
assert not body.vertex_groups and not body.modifiers, list(body.vertex_groups)
assert sorted(obj.name for obj in catkit_scene.objects) == ["body", "hat"], [obj.name for obj in catkit_scene.objects]
assert catkit_skeleton()["attach"] == {"hat": "top"}
''', input=os.path.join(self.work.name, "refined.glb"), output="from-glb.glb")
        self.assertEqual(from_glb["skeleton"]["bones"], 3)
        self.assertAlmostEqual(from_glb["bounds"]["min"][2], report["bounds"]["min"][2], places=3)
        self.assertAlmostEqual(from_glb["bounds"]["max"][2], report["bounds"]["max"][2], places=3)

        if OUTPUT:
            shutil.copyfile(Path(self.work.name, "output.glb"), Path(OUTPUT, "skinned-worm.glb"))

    def test_vertex_groups_named_after_bones_are_the_weights(self):
        code = '''
bpy.ops.mesh.primitive_cube_add(size=0.4, location=(0, 0, 0.2))
box = bpy.context.object
box.name = "box"
group = box.vertex_groups.new(name="root")
group.add([vertex.index for vertex in box.data.vertices], 1.0, "REPLACE")
catkit_add_skeleton({"root": {"head": (0, 0, 0), "tail": (0, 0, 0.2)}}, meshes=["box"])
catkit_add_clip("hop", {"root": [(0, {}), (0.25, {"move": (0, 0, 0.2)}), (0.5, {})]}, loop=True)
'''
        self.assertEqual(self.run_job(code)["warnings"], [])
        refined = self.run_job('''
assert [group.name for group in catkit_scene.objects["box"].vertex_groups] == ["root"]
''', source_input=os.path.join(self.work.name, "output.blend"), output="refined.glb")
        self.assertEqual(refined["skeleton"]["meshes"], ["box"])

        # Vertices left out of every bone's group stay put, which the report warns about.
        partial = self.run_job(code.replace("for vertex in box.data.vertices", "for vertex in box.data.vertices[:4]"),
                               output="partial.glb")
        self.assertEqual(len(partial["warnings"]), 1)
        self.assertIn("4 of box's 8 vertices have no bone weight", partial["warnings"][0])

    def test_meshes_the_skeleton_does_not_carry_are_reported(self):
        report = self.run_job(WORM + '''
bpy.ops.mesh.primitive_cube_add(size=0.05, location=(0.12, -0.1, 0.8))
bpy.context.object.name = "eye"
''')
        self.assertEqual(report["warnings"], [
            "eye is neither skinned nor attached to a bone, so it stays still while the skeleton moves. "
            "Add it to the skeleton's meshes, attach it to a bone, or join into a skinned mesh."])

    def test_skeleton_mistakes_are_reported(self):
        bone = '"root": {"head": (0, 0, 0), "tail": (0, 0, 0.5)}'
        cases = [
            ('catkit_add_skeleton({"root": {"head": (0, 0, 0), "tail": (0, 0, 0)}}, meshes=["body"])', "at least 1 mm"),
            ('catkit_add_skeleton({' + bone + ', "arm": {"head": (0, 0, 0), "tail": (0, 0, 1), "parent": "hand"}}, '
             'meshes=["body"])', "is not a bone"),
            ('catkit_add_skeleton({' + bone + '}, meshes="body")', "list of the mesh object names"),
            ('catkit_add_skeleton({' + bone + '}, meshes=["tail"])', "not a mesh object"),
            ('catkit_add_skeleton({' + bone + '}, meshes=["body"], attach={"hat": "head"})', "is not a bone"),
            ('catkit_add_skeleton({"body": {"head": (0, 0, 0), "tail": (0, 0, 0.5)}}, meshes=["body"])',
             "both an object and a bone"),
            ('catkit_add_skeleton({' + bone + '}, meshes=["body"])\n'
             'catkit_add_clip("grow", {"root": [(0, {}), (1, {"scale": (1, 2, 1)})]})', "scale evenly"),
            ('bpy.ops.object.empty_add()\ncatkit_scene.objects["body"].parent = bpy.context.object\n'
             'catkit_add_skeleton({' + bone + '}, meshes=["body"])', "cannot be parented"),
        ]
        for code, message in cases:
            with self.subTest(message=message):
                with self.assertRaisesRegex(Exception, message):
                    self.run_job("bpy.ops.mesh.primitive_cube_add()\nbpy.context.object.name = 'body'\n" + code)

    def test_expressions_export_and_survive_refinement(self):
        report = self.run_job(FACE)
        self.assertEqual([item["name"] for item in report["expressions"]], ["blink", "smile"])
        self.assertEqual(report["expressions"][0]["meshes"], ["head"])
        self.assertGreater(report["expressions"][0]["vertices"], 12)
        self.assertEqual(report["warnings"], [])
        clips = {clip["name"]: clip for clip in report["clips"]}
        self.assertEqual(clips["blink"]["parts"], [])
        self.assertEqual(clips["blink"]["expressions"], ["blink"])
        self.assertEqual(clips["talk"]["parts"], ["crown"])

        def check(path):
            document = read_glb(path)
            mesh = next(item for item in document["meshes"] if item.get("extras", {}).get("targetNames"))
            self.assertEqual(mesh["extras"]["targetNames"], ["blink", "smile"])
            self.assertEqual(len(mesh["primitives"][0]["targets"]), 2)
            paths = {animation["name"]: {channel["target"]["path"] for channel in animation["channels"]}
                     for animation in document["animations"]}
            self.assertEqual(paths["blink"], {"weights"})
            # The samples themselves: the exporter can write a track's channel flat.
            self.assertEqual(weight_peaks(path), {"blink": {"blink": 1, "smile": 0}, "grin": {"blink": 0, "smile": 1},
                                                  "talk": {"blink": 0, "smile": 1}})
            self.assertIn("weights", paths["talk"])
            self.assertIn("rotation", paths["talk"])
            # A clip that doesn't key expressions leaves their channel out.
            self.assertNotIn("weights", paths["nod"])
            self.assertEqual(sorted(paths), ["blink", "grin", "nod", "talk"])
            loops = {animation["name"]: animation.get("extras", {}).get("loop") for animation in document["animations"]}
            self.assertTrue(loops["talk"])
            self.assertFalse(loops["blink"])
            return document

        glb = Path(self.work.name, "output.glb")
        check(glb)
        if OUTPUT:
            shutil.copy(glb, Path(OUTPUT, "expressive-head.glb"))
        rest = report["bounds"]

        # Refined from its saved scene, then from its GLB alone: nothing doubles or stays posed.
        blend = str(Path(self.work.name, "refined-source.blend"))
        shutil.copy(Path(self.work.name, "output.blend"), blend)
        again = self.run_job("assert catkit_clips()['blink']['expressions']", source_input=blend)
        self.assertEqual(again["bounds"], rest)
        check(glb)
        reimported = str(Path(self.work.name, "refined-source.glb"))
        shutil.copy(glb, reimported)
        code = '''
assert [item["name"] for item in catkit_expressions()] == ["blink", "smile"]
head = next(obj for obj in catkit_scene.objects if obj.type == "MESH")
assert all(block.value == 0 for block in head.data.shape_keys.key_blocks)
assert not head.data.shape_keys.animation_data.nla_tracks
'''
        again = self.run_job(code, input=reimported)
        for axis in range(3):
            self.assertAlmostEqual(again["bounds"]["min"][axis], rest["min"][axis], places=3)
            self.assertAlmostEqual(again["bounds"]["max"][axis], rest["max"][axis], places=3)
        check(glb)

    def test_an_expression_moves_vertices_softly_and_carries_uvs(self):
        code = '''
bpy.ops.mesh.primitive_grid_add(x_subdivisions=20, y_subdivisions=20, size=1, location=(0, 0, 1))
grid = bpy.context.object
grid.name = "grid"
moved = catkit_add_expression(grid, "lift", {"at": (0, 0, 1), "radius": 0.3, "move": (0, 0, 0.1), "core": 0.5})
keys = grid.data.shape_keys.key_blocks
lift = keys["lift"].data
rest = keys["Basis"].data
heights = {round(rest[i].co.length, 3): lift[i].co.z - rest[i].co.z for i in range(len(rest))}
assert abs(heights[0.0] - 0.1) < 1e-5, heights
near = [value for distance, value in heights.items() if distance <= 0.15]
assert all(abs(value - 0.1) < 1e-5 for value in near), near
far = [value for distance, value in heights.items() if distance >= 0.3]
assert all(abs(value) < 1e-5 for value in far), far
between = [value for distance, value in heights.items() if 0.16 < distance < 0.29]
assert all(0 < value < 0.1 for value in between), between
assert moved == {"grid": sum(1 for i in range(len(rest)) if rest[i].co.length < 0.3 and lift[i].co.z - rest[i].co.z > 0.0001)}
catkit_add_expression(grid, "lift", {"at": (0, 0, 1), "radius": 0.3, "move": (0, 0, 0.05)})
assert abs(grid.data.shape_keys.key_blocks["lift"].data[220].co.z - 0.05) < 0.051
catkit_remove_expression(grid, "lift")
assert grid.data.shape_keys is None
'''
        self.run_job(code)

    def test_a_skinned_mesh_keeps_its_name_when_its_data_name_has_a_dot(self):
        code = '''
bpy.ops.mesh.primitive_uv_sphere_add(location=(3, 0, 1))
bpy.context.object.name = "other"
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.25, location=(0, 0, 0.3))
head = bpy.context.object
head.name = "head"
assert "." in head.data.name, head.data.name
catkit_add_expression(head, "smile", {"at": (0, -0.2, 0.2), "radius": 0.2, "move": (0, 0, 0.01)})
catkit_add_skeleton({"root": {"head": (0, 0, 0.05), "tail": (0, 0, 0.3)}}, meshes=["head"], attach={"other": "root"})
catkit_add_clip("grin", expressions={"smile": [(0, 0), (0.5, 1)]})
'''
        self.run_job(code)
        glb = str(Path(self.work.name, "refined-source.glb"))
        shutil.copy(Path(self.work.name, "output.glb"), glb)
        report = self.run_job("assert catkit_scene.objects['head'].type == 'MESH'", input=glb)
        self.assertEqual(report["expressions"][0]["meshes"], ["head"])

    def test_expression_keys_that_start_late_play_when_they_are_keyed(self):
        code = '''
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.25, location=(0, 0, 0.3))
head = bpy.context.object
head.name = "head"
catkit_add_expression(head, "blink", {"at": (0, -0.2, 0.3), "radius": 0.2, "move": (0, 0, 0.01)})
catkit_add_clip("late", expressions={"blink": [(0.5, 0), (0.75, 1), (1, 1)]})
catkit_add_clip("early", expressions={"blink": [(0, 1), (0.25, 0)]}, loop=False)
catkit_add_clip("longer", {"head": [(0, {}), (1, {"move": (0, 0, 0.1)})]}, expressions={"blink": [(0, 0), (0.25, 1)]})
'''
        report = self.run_job(code)
        self.assertEqual({clip["name"]: clip["seconds"] for clip in report["clips"]},
                         {"early": 0.25, "late": 1.0, "longer": 1.0})
        path = Path(self.work.name, "output.glb")
        with open(path, "rb") as stream:
            data = stream.read()
        length = struct.unpack_from("<I", data, 12)[0]
        document = json.loads(data[20:20 + length])
        binary = 20 + length + 8

        def read(index):
            accessor = document["accessors"][index]
            view = document["bufferViews"][accessor["bufferView"]]
            return struct.unpack_from(f"<{accessor['count']}f", data,
                                      binary + view.get("byteOffset", 0) + accessor.get("byteOffset", 0))

        samples = {}
        for animation in document["animations"]:
            for channel in animation["channels"]:
                if channel["target"]["path"] == "weights":
                    sampler = animation["samplers"][channel["sampler"]]
                    samples[animation["name"]] = list(zip(read(sampler["input"]), read(sampler["output"])))
        late = samples["late"]
        self.assertAlmostEqual(late[-1][0], 1.0, places=2)
        self.assertEqual(max(value for time, value in late if time <= 0.5), 0)
        self.assertEqual(next(value for time, value in late if abs(time - 0.75) < 0.01), 1)

    def test_a_repeat_expression_leaves_nothing_on_meshes_it_no_longer_reaches(self):
        code = '''
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.25, location=(-1, 0, 0.3))
a = bpy.context.object
a.name = "a"
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.25, location=(1, 0, 0.3))
b = bpy.context.object
b.name = "b"
catkit_add_expression([a, b], "puff", [{"at": (x, 0, 0.3), "radius": 0.5, "move": (0, 0, 0.1)} for x in (-1, 1)])
assert [item["meshes"] for item in catkit_expressions()] == [["a", "b"]]
assert catkit_add_expression([a, b], "puff", {"at": (-1, 0, 0.3), "radius": 0.5, "move": (0, 0, 0.1)}).keys() == {"a"}
assert [item["meshes"] for item in catkit_expressions()] == [["a"]]
assert b.data.shape_keys is None
'''
        self.run_job(code)

    def test_too_few_vertices_are_reported(self):
        code = '''
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
bpy.context.object.name = "box"
catkit_add_expression(bpy.context.object, "bulge", {"at": (0.5, 0.5, 1), "radius": 0.1, "move": (0, 0, 0.1)})
'''
        report = self.run_job(code)
        self.assertRegex(" ".join(report["warnings"]), "moves only 1 vertices")

    def test_expression_mistakes_are_reported(self):
        box = "bpy.ops.mesh.primitive_uv_sphere_add(location=(0, 0, 1))\nb = bpy.context.object\nb.name = 'body'\n"
        region = '{"at": (0, 0, 1), "radius": 2, "move": (0, 0, 0.1)}'
        cases = [
            (f'catkit_add_expression(b, "two words", {region})', "must start with a letter"),
            (f'catkit_add_expression(b, "Basis", {region})', "rest shape"),
            ('catkit_add_expression(b, "x", {"at": (0, 0, 1), "radius": 2})', "changes nothing"),
            ('catkit_add_expression(b, "x", {"at": (9, 9, 9), "radius": 0.1, "move": (0, 0, 1)})', "moves no vertices"),
            ('catkit_add_expression(b, "x", {"at": (0, 0, 1), "radius": 2, "move": (0, 0, 1), "spin": 1})', "unknown keys"),
            (f'b.modifiers.new("Soft", "BEVEL")\ncatkit_add_expression(b, "x", {region})', "would lose its expressions"),
            (f'catkit_add_expression(b, "x", {region})\nb.modifiers.new("Soft", "BEVEL")', "would lose its expressions"),
            (f'catkit_add_expression(b, "x", {region})\ncatkit_apply_modifiers(b)', "would lose its expressions"),
            (f'catkit_add_expression(b, "x", {region})\ncatkit_add_vertices(b, (0, 0, 1), 2)', "before its expressions"),
            ('catkit_add_vertices(b, (9, 9, 9), 0.1)', "found no edge"),
            ('catkit_add_clip("c", expressions={"nope": [(0, 0), (1, 1)]})', "which no mesh has"),
            (f'catkit_add_expression(b, "x", {region})\ncatkit_add_clip("c", expressions={{"x": [(0, 0), (1, 2)]}})', "weights run from 0 to 1"),
            (f'catkit_add_expression(b, "x", {region})\ncatkit_add_clip("c", expressions={{"x": [(0, 0), (1, 1)]}}, loop=True)', "must end at the weight"),
            (f'catkit_add_expression(b, "x", {region})\ncatkit_add_clip("c", expressions={{"x": [(0, 0), (0.01, 1)]}})', "at least one frame"),
            ('catkit_add_clip("c")', "needs keys"),
        ]
        for code, message in cases:
            with self.subTest(message=message, code=code):
                with self.assertRaisesRegex(Exception, message):
                    self.run_job(box + code)

    FACE_LAYER = '''
from mathutils import Vector
bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=0.25, location=(0, 0, 0.3))
head = bpy.context.object
head.name = "head"
layer = catkit_face_layer(head, (-0.25, 0.25, 0.05, 0.55), size=128)
lid = [{"ellipse": (0.31, 0.43, 0.13, 0.13), "color": "#f9decb"}]
layer.patch(["blink", "blink_l"], (0.17, 0.45, 0.29, 0.57), lid)
layer.patch("aa", (0.42, 0.58, 0.14, 0.3), [{"ellipse": (0.5, 0.22, 0.07, 0.07), "color": "#6d2233"}], grow="open")
face = layer.save()
'''

    def test_a_face_layer_rests_under_the_skin_and_opens_over_it(self):
        code = self.FACE_LAYER + '''
keys = face.data.shape_keys.key_blocks
assert [block.name for block in keys] == ["Basis", "aa", "blink", "blink_l"]
centre = Vector((0, 0, 0.3))
rest = [(vertex.co - centre).length for vertex in keys["Basis"].data]
assert all(distance < 0.25 for distance in rest), max(rest)
# A UV sphere's flat facets sit a little inside its radius, so these clear them both ways.
lid = [index for index in range(len(rest)) if (keys["blink"].data[index].co - keys["Basis"].data[index].co).length > 0.0001]
opened = [(keys["blink"].data[index].co - centre).length for index in lid]
assert min(opened) > 0.247, min(opened)
assert all((keys["blink"].data[index].co - keys["blink_l"].data[index].co).length < 1e-6 for index in range(len(rest)))
assert all((keys["aa"].data[index].co - keys["Basis"].data[index].co).length < 1e-6 for index in lid)
# A lid appears from its top: the top row rests nearer the skin than the bottom one.
tops = sorted(lid, key=lambda index: -keys["blink"].data[index].co.z)[:5]
bottoms = sorted(lid, key=lambda index: keys["blink"].data[index].co.z)[:5]
depth = lambda index: (keys["blink"].data[index].co - keys["Basis"].data[index].co).length
assert max(depth(index) for index in tops) < min(depth(index) for index in bottoms)
catkit_add_skeleton({"root": {"head": (0, 0, 0.05), "tail": (0, 0, 0.3)}}, meshes=["head"], attach={"Face": "root"})
catkit_add_clip("blink", expressions={"blink": [(0, 0), (0.0833, 1), (0.1667, 0)]})
'''
        report = self.run_job(code)
        self.assertEqual([item["name"] for item in report["expressions"]], ["aa", "blink", "blink_l"])
        self.assertEqual(report["warnings"], [])
        path = Path(self.work.name, "output.glb")
        document = read_glb(path)
        material = next(item for item in document["materials"] if item["name"] == "Face states")
        self.assertEqual(material["alphaMode"], "MASK")
        self.assertEqual(weight_peaks(path)["blink"]["blink"], 1)
        # Refining from the GLB keeps the mesh attached under its own name.
        glb = str(Path(self.work.name, "refined-source.glb"))
        shutil.copy(path, glb)
        report = self.run_job("assert catkit_scene.objects['Face'].type == 'MESH'", input=glb)
        self.assertEqual([item["name"] for item in report["expressions"]], ["aa", "blink", "blink_l"])

    def test_nothing_of_a_faceted_head_pokes_through_an_open_patch(self):
        code = '''
from mathutils import Vector
from mathutils.bvhtree import BVHTree
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.25, location=(0, 0, 0.3))
head = bpy.context.object
head.name = "head"
face = catkit_face_layer(head, (-0.25, 0.25, 0.05, 0.55), size=128).patch(
    "blink", (0.2, 0.8, 0.3, 0.8), [{"ellipse": (0.5, 0.55, 0.3, 0.25), "color": "#f9decb"}]).save()
keys = face.data.shape_keys.key_blocks
opened = BVHTree.FromPolygons([block.co for block in keys["blink"].data], [polygon.vertices for polygon in face.data.polygons])
rest = BVHTree.FromPolygons([block.co for block in keys["Basis"].data], [polygon.vertices for polygon in face.data.polygons])
skin = BVHTree.FromPolygons([head.matrix_world @ vertex.co for vertex in head.data.vertices], [polygon.vertices for polygon in head.data.polygons])
checked = 0
for ix in range(30):
    for iz in range(30):
        origin = Vector((-0.25 + 0.5 * (0.2 + 0.6 * ix / 29), -2, 0.05 + 0.5 * (0.3 + 0.5 * iz / 29)))
        along = Vector((0, 1, 0))
        on_skin = skin.ray_cast(origin, along)[3]
        on_patch = opened.ray_cast(origin, along)[3]
        hidden = rest.ray_cast(origin, along)[3]
        if on_patch is None:
            continue
        checked += 1
        assert on_patch < on_skin, (ix, iz, on_patch, on_skin)
        assert hidden is None or hidden > on_skin, (ix, iz, hidden, on_skin)
assert checked > 300, checked
# It costs less than a grid fine enough to clear the facets would.
assert len(face.data.polygons) < 60, len(face.data.polygons)
'''
        self.run_job(code)

    def test_a_patch_follows_a_mirrored_or_inside_out_head(self):
        code = '''
from mathutils import Vector
def check(head):
    head.name = "head"
    bpy.context.view_layer.update()
    face = catkit_face_layer(head, (-0.25, 0.25, 0.05, 0.55), size=64).patch(
        "x", (0.3, 0.7, 0.3, 0.7), [{"ellipse": (0.5, 0.5, 0.1, 0.1), "color": "#ffffff"}]).save()
    keys = face.data.shape_keys.key_blocks
    centre = Vector((0, 0, 0.3))
    for index in range(len(keys["x"].data)):
        # It rests inside the head and opens out of it, toward the viewer.
        assert (keys["Basis"].data[index].co - centre).length < 0.25
        assert keys["x"].data[index].co.y < keys["Basis"].data[index].co.y
    assert all(polygon.normal.y < 0 for polygon in face.data.polygons)
    bpy.data.objects.remove(face, do_unlink=True)
    bpy.data.objects.remove(head, do_unlink=True)

bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.25, location=(0, 0, 0.3))
mirrored = bpy.context.object
mirrored.scale = (-1, 1, 1)
check(mirrored)
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.25, location=(0, 0, 0.3))
inverted = bpy.context.object
inverted.data.flip_normals()
check(inverted)
bpy.ops.mesh.primitive_cube_add(size=0.2)
'''
        self.run_job(code)

    def test_a_patch_may_run_past_the_curve_of_the_head(self):
        code = '''
bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=0.25, location=(0, 0, 0.3))
head = bpy.context.object
head.name = "head"
face = catkit_face_layer(head, (-0.25, 0.25, 0.05, 0.55), size=128).patch(
    "wide", (0.02, 0.98, 0.3, 0.9), [{"ellipse": (0.5, 0.6, 0.45, 0.3), "color": "#f9decb"}]).save()
assert len(face.data.polygons) > 20
'''
        self.run_job(code)

    def test_a_face_layer_replaces_itself_and_matches_the_skin(self):
        code = '''
import numpy as np
bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=0.25, location=(0, 0, 0.3))
head = bpy.context.object
head.name = "head"
skin = bpy.data.materials.new("Skin")
skin.use_nodes = True
bsdf = next(node for node in skin.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
bsdf.inputs["Base Color"].default_value = (0.5, 0.2, 0.1, 1)
bsdf.inputs["Roughness"].default_value = 0.35
head.data.materials.append(skin)
rect = (-0.25, 0.25, 0.05, 0.55)

def face_colour(face):
    material = face.data.materials[0]
    image = next(node.image for node in material.node_tree.nodes if node.type == "TEX_IMAGE")
    pixels = np.array(image.pixels[:]).reshape(-1, 4)
    return tuple(np.round(pixels[pixels[:, 3] > 0.99][0][:3] * 255)), material

def layer():
    return catkit_face_layer(head, rect, size=128).patch("blink", (0.3, 0.7, 0.3, 0.7), [
        {"ellipse": (0.5, 0.5, 0.2, 0.2), "color": "skin"}]).save()

first = layer()
assert first.name == "Face"
assert layer().name == "Face"
meshes = sorted(obj.name for obj in catkit_scene.objects if obj.type == "MESH")
assert meshes == ["Face", "head"], meshes
face = catkit_scene.objects["Face"]
colour, material = face_colour(face)
# 0.5, 0.2, 0.1 scene-linear shows as #bc7c59.
assert all(abs(a - b) <= 2 for a, b in zip(colour, (0xbc, 0x7c, 0x59))), colour
inner = next(node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
assert abs(inner.inputs["Roughness"].default_value - 0.35) < 1e-3

# Painted skin: the colour comes from the texture, not the eye the box mostly covers.
paint = catkit_paint_surface(head, size=256)
paint.paint("#3080c0", label="skin")
paint.decal([{"ellipse": (0.5, 0.5, 0.15, 0.15), "color": "#000000"}], rect=rect, axis="-Y", label="eye")
paint.save()
colour, _ = face_colour(layer())
assert all(abs(a - b) <= 3 for a, b in zip(colour, (0x30, 0x80, 0xc0))), colour
'''
        self.run_job(code)

    def test_the_review_sheet_poses_each_expression(self):
        report = self.run_job(self.FACE_LAYER + '''
spots = catkit_expression_spots()
assert [spot["parts"] for spot in spots] == [["rest"], ["aa"], ["blink"], ["blink_l"]]
assert all(spot["camera"] == spots[0]["camera"] for spot in spots)
assert Vector(spots[0]["camera"]).y < -0.3, spots[0]["camera"]
catkit_show_expression("aa")
keys = face.data.shape_keys.key_blocks
assert keys["aa"].value == 1 and keys["blink"].value == 0
catkit_show_expression("rest")
assert keys["aa"].value == 0
''')
        self.assertTrue(report["expressions"])

    def test_face_layer_mistakes_are_reported(self):
        head = "bpy.ops.mesh.primitive_uv_sphere_add(radius=0.25, location=(0, 0, 0.3))\nb = bpy.context.object\n"
        ok = '[{"ellipse": (0.5, 0.5, 0.1, 0.1), "color": "#ffffff"}]'
        layer = "catkit_face_layer(b, (-0.25, 0.25, 0.05, 0.55))"
        cases = [
            (f"{layer}.save()", "has no patches"),
            (f'{layer}.patch("x", (0.4, 0.6, 0.4, 0.6), {ok}, grow="sideways")', "grow is down, up or open"),
            (f'{layer}.patch("x", (0.6, 0.4, 0.4, 0.6), {ok})', "from 0 to 1"),
            (f'{layer}.patch("two words", (0.4, 0.6, 0.4, 0.6), {ok})', "must start with a letter"),
            (f'{layer}.patch("x", (0.4, 0.6, 0.4, 0.6), [])', "needs shapes"),
            (f'{layer}.patch("x", (0, 0.1, 0, 0.1), {ok}).save()', "covers no front faces"),
            (f'{layer}.patch("x", (0.4, 0.6, 0.4, 0.6), [{{"ellipse": (0.5, 0.5, 0.1, 0.1), "color": "skin"}}]).save()',
             "no colour to read"),
            ("catkit_face_layer(b, (0.25, -0.25, 0.05, 0.55))", "rect is"),
            ("catkit_face_layer(bpy.data.objects.new('e', None), (-1, 1, -1, 1))", "mesh object"),
        ]
        for code, message in cases:
            with self.subTest(message=message):
                with self.assertRaisesRegex(Exception, message):
                    self.run_job(head + code)

    def humanoid(self, joints, output):
        config = {"work": self.work.name, "code": f"JOINTS = {joints!r}\n" + HUMANOID,
                  "report": os.path.join(self.work.name, "report.json"), "references": {},
                  "modules": {"moveset": MOVESET}, "output": os.path.join(self.work.name, output),
                  "source": os.path.join(self.work.name, output.replace(".glb", ".blend"))}
        module.run_catkit_job(config)
        return json.loads(Path(config["report"]).read_text())

    def test_humanoids_share_one_skeleton_and_moveset(self):
        for joints, output, leg in ((ADULT, "humanoid-adult.glb", 0.84), (CHIBI, "humanoid-chibi.glb", 0.29)):
            with self.subTest(output=output):
                report = self.humanoid(joints, output)
                self.assertEqual(report["skeleton"]["bones"], 22)
                self.assertEqual(report["skeleton"]["standard"], "humanoid")
                clips = {clip["name"]: clip for clip in report["clips"]}
                self.assertEqual(sorted(clips), ["idle", "walk", "wave"])
                self.assertEqual([clips[name]["loop"] for name in ("idle", "walk", "wave")], [True, True, False])
                # The walk carries the body forward by 0.9 leg lengths a cycle; nothing else travels.
                travel = clips["walk"]["rootTravel"]
                self.assertAlmostEqual(travel[1], -0.9 * leg, places=2)
                self.assertNotIn("rootTravel", clips["idle"])
                path = Path(self.work.name, output)
                document = read_glb(path)
                nodes = document["nodes"]
                joint_names = {nodes[index]["name"] for index in document["skins"][0]["joints"]}
                self.assertTrue(set(module.HUMANOID_BONES) <= joint_names, joint_names)
                parents = {nodes[child]["name"]: node["name"] for node in nodes for child in node.get("children", [])}
                for bone, (parent, _) in module.HUMANOID_BONES.items():
                    if parent:
                        self.assertEqual(parents[bone], parent)
                # A planted foot stays put in the world while Root carries the body on.
                ankle = Vector(joints["LeftFoot"])
                early, _ = self.posed(path, "walk", 2 / 24, "ankle_l")
                late, _ = self.posed(path, "walk", 12 / 24, "ankle_l")
                self.assertLess((early - late).length, 0.004, (early, late))
                self.assertAlmostEqual(early.z, ankle.z, places=3)
                # The swinging foot lifts, and the body has moved on by half the travel.
                swing, _ = self.posed(path, "walk", 19 / 24, "ankle_l")
                self.assertGreater(swing.z, ankle.z + 0.05 * leg)
                # Idle keeps both feet planted while the hips shift.
                rest, _ = self.posed(path, "idle", 0, "ankle_l")
                shifted, _ = self.posed(path, "idle", 0.5, "ankle_l")
                self.assertLess((rest - shifted).length, 0.002)
                self.assertLess((rest - ankle).length, 0.002)
                if OUTPUT:
                    shutil.copyfile(path, Path(OUTPUT, output))

    def test_a_leg_reaches_its_ankle_or_says_it_cannot(self):
        def leg(code):
            config = {"work": self.work.name, "code": f"JOINTS = {ADULT!r}\n" + HUMANOID + "\n" + code,
                      "report": os.path.join(self.work.name, "report.json"), "references": {},
                      "modules": {"moveset": MOVESET}, "output": os.path.join(self.work.name, "leg.glb"),
                      "source": os.path.join(self.work.name, "leg.blend")}
            module.run_catkit_job(config)
        # Far below the ground: the foot would stop short, so the agent is told.
        with self.assertRaisesRegex(Exception, "but the leg is"):
            leg('catkit_leg_pose("Left", (0.1, 0, -5))')
        # Straight ahead of the hip, as in a kick: the knee still has a way to bend.
        leg("import math\n"
            "hip = JOINTS['LeftUpperLeg']\n"
            "pose = catkit_leg_pose('Left', (hip[0], hip[1] - 0.5, hip[2]))\n"
            "turns = [value for part in pose.values() for value in part['rotate']]\n"
            "assert all(math.isfinite(value) for value in turns), turns\n"
            "assert any(abs(value) > 1 for value in pose['LeftLowerLeg']['rotate']), pose\n")

    def test_humanoid_mistakes_are_reported(self):
        cases = [
            ('catkit_add_humanoid({"Hips": (0, 0, 1)}, meshes=["body"])', "missing joints"),
            ('catkit_add_humanoid({"RightHand": (-0.7, 0, 1.4)}, meshes=["body"])', "Left joints only"),
            (f'catkit_add_humanoid({{**{ADULT!r}, "LeftHand": (-0.7, 0, 1.44)}}, meshes=["body"])', "X > 0"),
            ('catkit_leg_pose("Left", (0, 0, 0))', "standard humanoid"),
            ('catkit_add_skeleton({"Root": {"head": (0, 0, 0), "tail": (0, 0, 0.2)}}, meshes=["body"])\n'
             'catkit_add_clip("walk", {"Root": [(0, {}), (1, {"move": (0, -1, 0)})]}, loop=True)',
             "Only the standard humanoid's Root"),
        ]
        for code, message in cases:
            with self.subTest(message=message):
                with self.assertRaisesRegex(Exception, message):
                    self.run_job("bpy.ops.mesh.primitive_cube_add()\nbpy.context.object.name = 'body'\n" + code)

    def test_static_models_export_without_a_rig(self):
        report = self.run_job("bpy.ops.mesh.primitive_cube_add()")
        self.assertEqual(report["clips"], [])
        document = read_glb(Path(self.work.name, "output.glb"))
        self.assertNotIn("animations", document)
        self.assertNotIn("skins", document)

    def test_clip_mistakes_are_reported(self):
        cases = [
            ('catkit_add_clip("walk cycle", {"body": [(0, {}), (1, {})]})', "must start with a letter"),
            ('catkit_add_clip("walk", {"body": [(0, {})]})', "at least two"),
            ('catkit_add_clip("walk", {"body": [(1, {}), (0.5, {})]})', "must increase"),
            ('catkit_add_clip("walk", {"body": [(0, {"spin": 1}), (1, {})]})', "unknown channels"),
            ('catkit_add_clip("walk", {"body": [(0, {}), (1, {"move": (0, 0, 1)})]}, loop=True)',
             "must end in the pose it starts in"),
            ('catkit_add_clip("walk", {"body": [(0, {}), (1, {"rotate": (0, 0, 350)})]}, loop=True)',
             "or a whole turn"),
            ('catkit_add_clip("spin", {"body": [(0, {}), (0.05, {"rotate": (0, 0, 360)})]}, loop=True)',
             "give the turn more time"),
            ('catkit_add_clip("walk", {"tail": [(0, {}), (1, {"rotate": (0, 0, 10)})]})',
             "not mesh or empty objects"),
            ('catkit_add_clip("walk", {"body": [(0, {}), (0.01, {"rotate": (0, 0, 10)})]})',
             "at least one frame"),
        ]
        for code, message in cases:
            with self.subTest(message=message):
                with self.assertRaisesRegex(Exception, message):
                    self.run_job("bpy.ops.mesh.primitive_cube_add()\nbpy.context.object.name = 'body'\n" + code)


OUTPUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else None
suite = unittest.defaultTestLoader.loadTestsFromTestCase(BlenderClipTests)
result = unittest.TextTestRunner(verbosity=2).run(suite)
if not result.wasSuccessful():
    raise RuntimeError("Blender clip tests failed")
