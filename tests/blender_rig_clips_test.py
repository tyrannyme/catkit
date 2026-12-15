"""Run with blender --background --factory-startup --python tests/blender_rig_clips_test.py.

Builds a Mixamo-style character the way Tripo's GLBs arrive (65 prefixed bones in centimetres
under a 0.01 object scale, a T-pose, a mesh split into a piece per face), with a tail that is
weighted to a thigh and a skirt right behind the hips. Then it runs imported-rig-animation's own
code through the CatKit job runner: its rig_clips module, run, idle, tail chain and keys, and
pose check, and checks the skinned mesh against the ground, the planted feet and the tail.
"""
import importlib.util
import json
import os
from pathlib import Path
import re
import tempfile
import unittest

import bpy

ROOT = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("blender_job", ROOT / "scripts/blender_job.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
for helper in ("blender_palette.py", "blender_generators.py", "blender_construction.py", "blender_clips.py", "blender_surfaces.py", "blender_polyhaven.py", "blender_paint.py", "blender_shapes.py", "blender_cards.py", "blender_psx.py",
               "blender_views.py", "blender_outside.py"):
    exec((ROOT / "scripts" / helper).read_text(), module.__dict__)

SKILL = (ROOT / "agent/skills/imported-rig-animation/SKILL.md").read_text()
BLOCKS = re.findall(r"```python\n(.*?)```", SKILL, re.S)


def block(marker):
    """The skill's Python block that contains marker."""
    found = [code for code in BLOCKS if marker in code]
    assert len(found) == 1, (marker, len(found))
    return found[0]


RIG_CLIPS = block('"""Key clips on an imported armature')
RUN = block('add_rig_clip(rig, "run"')
IDLE = block('add_rig_clip(rig, "idle"')
CHECK = block('CLIPS = ["run"]')
TAIL_KEYS = block("add_rig_keys(rig, clip, keys)")
TAIL_CHAIN = block("catkit_add_bone_chain(rig, B[\"Hips\"], POINTS")
# The synthetic character's tail runs along +Y at the hips.
SYNTHETIC_TAIL = TAIL_CHAIN.replace(
    re.search(r"POINTS = \[.*\]", TAIL_CHAIN).group(0),
    "POINTS = [(0, 0.12, 0.89), (0, 0.29, 0.89), (0, 0.45, 0.89), (0, 0.55, 0.89), (0, 0.62, 0.89)]")
# Asset code imports the pack module as a clip refinement does.
RIG_CLIPS_IMPORT = "\nfrom rig_clips import add_rig_clip, add_rig_keys, rig_bones\n"

# A 1.7 m character in a T-pose, as Mixamo rigs it: bones in centimetres, every deforming bone
# carrying a box of mesh, each face its own piece. Left is +X, the front -Y.
CHARACTER = '''
import bmesh
from mathutils import Vector

TOES = True  # some rigs end at the foot

HEADS = {"Hips": (0, 0, 95), "Spine": (0, 0, 105), "Spine1": (0, 0, 115), "Spine2": (0, 0, 125),
         "Neck": (0, 0, 142), "Head": (0, 0, 150), "HeadTop_End": (0, 0, 170)}
PARENT = {"Spine": "Hips", "Spine1": "Spine", "Spine2": "Spine1", "Neck": "Spine2", "Head": "Neck",
          "HeadTop_End": "Head"}
for side, x in (("Left", 1), ("Right", -1)):
    HEADS.update({f"{side}Shoulder": (5 * x, 0, 138), f"{side}Arm": (17 * x, 0, 138),
                  f"{side}ForeArm": (45 * x, 0, 138), f"{side}Hand": (70 * x, 0, 138),
                  f"{side}UpLeg": (9 * x, 0, 92), f"{side}Leg": (9 * x, 0, 50), f"{side}Foot": (9 * x, 0, 8),
                  f"{side}ToeBase": (9 * x, -12, 2), f"{side}Toe_End": (9 * x, -20, 2)})
    PARENT.update({f"{side}Shoulder": "Spine2", f"{side}Arm": f"{side}Shoulder", f"{side}ForeArm": f"{side}Arm",
                   f"{side}Hand": f"{side}ForeArm", f"{side}UpLeg": "Hips", f"{side}Leg": f"{side}UpLeg",
                   f"{side}Foot": f"{side}Leg", f"{side}ToeBase": f"{side}Foot", f"{side}Toe_End": f"{side}ToeBase"})
    for f, finger in enumerate(("Thumb", "Index", "Middle", "Ring", "Pinky")):
        for n in (1, 2, 3, 4):
            HEADS[f"{side}Hand{finger}{n}"] = ((75 + 2.5 * n) * x, -4 + 2 * f, 138)
            PARENT[f"{side}Hand{finger}{n}"] = f"{side}Hand" if n == 1 else f"{side}Hand{finger}{n - 1}"
if not TOES:
    for side in ("Left", "Right"):
        for name in (f"{side}ToeBase", f"{side}Toe_End"):
            del HEADS[name], PARENT[name]
assert len(HEADS) == (65 if TOES else 61)

data = bpy.data.armatures.new("Armature")
rig = bpy.data.objects.new("Armature", data)
catkit_scene.collection.objects.link(rig)
rig.scale = (0.01, 0.01, 0.01)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
for name, head in HEADS.items():
    bone = data.edit_bones.new(f"mixamorig:{name}")
    bone.head = head
children = [n for n, p in PARENT.items()]
for name in HEADS:
    bone = data.edit_bones[f"mixamorig:{name}"]
    child = next((n for n in children if PARENT[n] == name), None)
    tip = Vector(HEADS[name]) + (Vector((0, -12, -6)) if name.endswith("Foot") else Vector((0, 0, 3)))
    bone.tail = HEADS[child] if child else tip
    if name in PARENT:
        bone.parent = data.edit_bones[f"mixamorig:{PARENT[name]}"]
bpy.ops.object.mode_set(mode="OBJECT")

def box(lo, hi, cuts=1):
    """A box from corner lo to hi in metres, a piece per face, faces cut along Y."""
    faces = []
    (x0, y0, z0), (x1, y1, z1) = lo, hi
    ys = [y0 + (y1 - y0) * i / cuts for i in range(cuts + 1)]
    for a, b in zip(ys, ys[1:]):
        faces += [[(x0, a, z0), (x1, a, z0), (x1, b, z0), (x0, b, z0)],
                  [(x0, a, z1), (x0, b, z1), (x1, b, z1), (x1, a, z1)],
                  [(x0, a, z0), (x0, b, z0), (x0, b, z1), (x0, a, z1)],
                  [(x1, a, z0), (x1, a, z1), (x1, b, z1), (x1, b, z0)]]
    faces += [[(x0, y0, z0), (x0, y0, z1), (x1, y0, z1), (x1, y0, z0)],
              [(x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1)]]
    return faces

PIECES = []  # (faces, {bone: weight})
for name, head in HEADS.items():
    if name.endswith(("_End", "4")) or name in ("LeftFoot", "RightFoot", "LeftToeBase", "RightToeBase"):
        continue
    child = next((n for n in children if PARENT[n] == name), None)
    a, b = Vector(head) / 100, Vector(HEADS[child]) / 100 if child else Vector(head) / 100 + Vector((0, 0, 0.03))
    w = 0.012 if "Hand" in name and name[-1].isdigit() else 0.05
    PIECES.append((box([min(a[i], b[i]) - w for i in range(3)], [max(a[i], b[i]) + w for i in range(3)]), {name: 1}))
for side, x in (("Left", 0.09), ("Right", -0.09)):
    PIECES.append((box((x - 0.045, -0.12, 0), (x + 0.045, 0.06, 0.1)), {f"{side}Foot": 1}))
    PIECES.append((box((x - 0.045, -0.21, 0), (x + 0.045, -0.12, 0.04)), {f"{side}ToeBase" if TOES else f"{side}Foot": 1}))
SKIRT = box((-0.2, -0.16, 0.72), (0.2, 0.16, 0.96))
PIECES.append((SKIRT, {"Hips": 0.5, "LeftUpLeg": 0.25, "RightUpLeg": 0.25}))
TAIL = box((-0.03, 0.12, 0.86), (0.03, 0.62, 0.92), cuts=10)  # through the skirt's back
PIECES.append((TAIL, {"Hips": 0.4, "LeftUpLeg": 0.6}))  # its tip rides the left thigh

verts, faces, owner = [], [], []
for piece, weights in PIECES:
    for face in piece:
        faces.append(list(range(len(verts), len(verts) + 4)))
        verts += face
        owner += [weights] * 4
mesh = bpy.data.meshes.new("body")
mesh.from_pydata(verts, [], faces)
body = bpy.data.objects.new("body", mesh)
catkit_scene.collection.objects.link(body)
for name in HEADS:
    body.vertex_groups.new(name=f"mixamorig:{name}")
for i, weights in enumerate(owner):
    for bone, weight in weights.items():
        body.vertex_groups[f"mixamorig:{bone}"].add([i], weight, "REPLACE")
body.modifiers.new("Armature", "ARMATURE").object = rig
body.parent = rig
body.matrix_parent_inverse = rig.matrix_world.inverted()
'''

# Measures the deformed mesh in the job, after the clips are keyed.
MEASURE = '''
import numpy as np

def skinned(obj):
    graph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(graph)
    mesh = evaluated.to_mesh()
    co = np.empty(len(mesh.vertices) * 3)
    mesh.vertices.foreach_get("co", co)
    evaluated.to_mesh_clear()
    m = np.array(evaluated.matrix_world)
    return co.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]

def frames(clip):
    """Per frame: the mesh's lowest z, and each foot's vertices."""
    strip = rig.animation_data.nla_tracks[clip].strips[0]
    rig.animation_data.action = strip.action
    names = {g.index: g.name for g in body.vertex_groups}
    foot = {s: [v.index for v in body.data.vertices
                if names[max(v.groups, key=lambda g: g.weight).group].endswith((f"{s}Foot", f"{s}ToeBase"))]
            for s in ("Left", "Right")}
    out = []
    for frame in range(round(strip.frame_start), round(strip.frame_end) + 1):
        catkit_scene.frame_set(frame)
        co = skinned(body)
        out.append((co[:, 2].min(), {s: co[foot[s]] for s in foot}))
    rig.animation_data.action = None
    return out

def slips(rows, side, fps):
    """The y speed of the foot's lowest vertex between frames where it is down at both ends."""
    out = []
    for (_, a), (_, b) in zip(rows, rows[1:]):
        if a[side][:, 2].min() < 0.003 and b[side][:, 2].min() < 0.003:
            i = int(a[side][:, 2].argmin())
            out.append((b[side][i, 1] - a[side][i, 1]) * fps)
    return out
'''


class RigClipsSkillTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.work.cleanup()

    def run_job(self, code, output=True):
        config = {"work": self.work.name, "code": code, "report": os.path.join(self.work.name, "report.json"),
                  "references": {}, "modules": {"rig_clips": RIG_CLIPS}}
        if output:
            config["output"] = os.path.join(self.work.name, "output.glb")
            config["source"] = os.path.join(self.work.name, "output.blend")
        module.run_catkit_job(config)
        return json.loads(Path(config["report"]).read_text())

    def test_mesh_part_picks_a_connected_piece_welded_by_position(self):
        report = self.run_job(CHARACTER + '''
W = body.matrix_world
tail_size = len({v for face in TAIL for v in face})  # distinct corners: what welding joins
part = catkit_mesh_part(body, seed=(0, 0.62, 0.9))
picked = {tuple(round(c, 4) for c in W @ body.data.vertices[i].co) for i in part.indices}
assert len(picked) == tail_size, (len(picked), tail_size)
assert all(0.85 < p[2] < 0.93 and p[1] >= 0.12 - 1e-6 for p in picked), picked
assert len(part) == 4 * len(TAIL), (len(part), len(TAIL))
# A box around the tail takes the skirt's back too; the connected piece doesn't.
boxed = [i for i, v in enumerate(body.data.vertices) if (W @ v.co).y > 0.11 and (W @ v.co).z < 0.97]
skirt = [i for i in boxed if i not in set(part.indices)]
assert skirt, "the box should catch the skirt"
assert all(part(W @ body.data.vertices[i].co) for i in part.indices)
assert not any(part(W @ body.data.vertices[i].co) for i in skirt)
# Without welding, a piece is one face.
assert len(catkit_mesh_part(body, seed=(0, 0.62, 0.9), weld=0)) == 4
# The weights it rides: mostly the thigh.
weights = part.weights()
assert list(weights) == ["mixamorig:LeftUpLeg", "mixamorig:Hips"], weights
assert abs(weights["mixamorig:LeftUpLeg"] - 0.6) < 1e-3, weights
# within stops it growing: only the last half of the tail.
half = catkit_mesh_part(body, seed=(0, 0.62, 0.9), within=lambda p: p.y > 0.37)
assert 0 < len(half) < len(part) and all((W @ body.data.vertices[i].co).y > 0.37 for i in half.indices)
# A vertex index works as the seed.
assert len(catkit_mesh_part(body, seed=part.indices[0])) == len(part)
for bad, error in (((0, 0.62, 0.9), ValueError),):
    try:
        catkit_mesh_part(body, seed=bad, within=lambda p: p.y < 0)
    except error:
        pass
    else:
        raise AssertionError("a seed outside within should fail")
print("part ok", len(part), len(skirt))
''', output=False)
        self.assertIn("part ok", report["printed"])

    def test_add_rig_keys_with_a_base_leaves_other_bones_keyed(self):
        report = self.run_job(CHARACTER + RIG_CLIPS_IMPORT + '''
import math
from bpy_extras import anim_utils
rig, B = rig_bones(catkit_scene)
swing = [(0, {"rotate": (-30, 0, 0)}), (0.5, {"rotate": (30, 0, 0)}), (1, {"rotate": (-30, 0, 0)})]
add_rig_clip(rig, "wave", {B["LeftArm"]: swing, B["Spine"]: [(0, {}), (1, {})]},
             base={B["LeftArm"]: {"rotate": (0, 70, 0)}}, loop=True)
def curves(bone):
    strip = rig.animation_data.nla_tracks["wave"].strips[0]
    bag = anim_utils.action_get_channelbag_for_slot(strip.action, strip.action_slot)
    return {(c.data_path, c.array_index): [tuple(k.co) for k in c.keyframe_points]
            for c in bag.fcurves if c.data_path.startswith(f'pose.bones["{bone}"]')}
arm = curves(B["LeftArm"])
# Re-key the spine with a base that also names the arm: the arm keeps its swing.
add_rig_keys(rig, "wave", {B["Spine"]: [(0, {"rotate": (10, 0, 0)}), (1, {"rotate": (10, 0, 0)})]},
             base={B["LeftArm"]: {"rotate": (0, 70, 0)}, B["Spine"]: {"rotate": (0, 0, 20)}})
assert curves(B["LeftArm"]) == arm, "the arm's swing was replaced"
# The spine's base applies under its keys: 10 degrees forward after 20 to its left.
strip = rig.animation_data.nla_tracks["wave"].strips[0]
rig.animation_data.action = strip.action
catkit_scene.frame_set(0)
spine = rig.pose.bones[B["Spine"]].matrix_basis.to_quaternion().angle
rig.animation_data.action = None
assert abs(math.degrees(spine) - 22.3) < 0.5, math.degrees(spine)
print("keys ok")
''', output=False)
        self.assertIn("keys ok", report["printed"])

    def test_tail_example_refuses_a_part_that_is_the_whole_body(self):
        # A separate tail: the example hands exactly its vertices to the chain.
        report = self.run_job(CHARACTER + '''
before = [{g.group: g.weight for g in v.groups} for v in body.data.vertices]
''' + SYNTHETIC_TAIL + '''
changed = {i for i, v in enumerate(body.data.vertices) if {g.group: g.weight for g in v.groups} != before[i]}
assert changed == set(tail.indices) and len(changed) == 4 * len(TAIL), len(changed)
print("tail ok")
''', output=False)
        self.assertIn("tail ok", report["printed"])
        # Welded to the body, the connected piece is the whole body: the example must stop
        # before it hands the body to the tail.
        welded = CHARACTER + '''
import bmesh
joined = bmesh.new()
joined.from_mesh(body.data)
joined.verts.ensure_lookup_table()
for i in range(4, len(joined.verts), 4):  # an edge from every face piece to the first
    joined.edges.new((joined.verts[0], joined.verts[i]))
joined.to_mesh(body.data)
joined.free()
before = [{g.group: g.weight for g in v.groups} for v in body.data.vertices]
'''
        with self.assertRaisesRegex(Exception, "of .* vertices"):
            self.run_job(welded + SYNTHETIC_TAIL, output=False)

    def test_run_and_pose_check_work_without_toe_bones(self):
        report = self.run_job(CHARACTER.replace("TOES = True", "TOES = False") + MEASURE + RUN + '''
assert "LeftToeBase" not in B
lows = [low for low, _ in frames("run")]
assert min(lows) > -0.003, ["%.4f" % low for low in lows]
import contextlib
import io
captured = io.StringIO()
with contextlib.redirect_stdout(captured):
    exec(''' + repr(CHECK) + ''')
assert "Left  sole mm" in captured.getvalue(), captured.getvalue()
print("toeless ok")
''', output=False)
        self.assertIn("toeless ok", report["printed"])

    def test_skill_run_idle_and_tail_keep_feet_on_the_ground(self):
        report = self.run_job(CHARACTER + MEASURE + RUN + '''
run_speed = SPEED
# The hips peak in flight: after take-off, before the other foot lands.
hips_z = [pose["move"][2] for _, pose in keys[B["Hips"]]]
peak = hips_z.index(max(hips_z[:N // 2 + 1])) / N
assert DUTY <= peak <= 0.5, (peak, hips_z)
''' + IDLE + '''
rows = frames("run")
lows = [low for low, _ in rows]
assert min(lows) > -0.003, ["%.4f" % low for low in lows]  # the heel strike never sinks
for side in ("Left", "Right"):
    soles = [feet[side][:, 2].min() for _, feet in rows]
    assert sum(sole < 0.003 for sole in soles) >= 3, soles  # planted for a few frames
    slip = slips(rows, side, fps)
    assert slip and all(abs(v / run_speed - 1) < 0.2 for v in slip), (slip, run_speed)

idle = frames("idle")
assert all(abs(low) < 0.002 for low, _ in idle), [low for low, _ in idle]
for side in ("Left", "Right"):
    for (_, a), (_, b) in zip(idle, idle[1:]):
        assert np.abs(b[side] - a[side]).max() < 0.0005, side  # planted feet don't move at all

# The tail gets bones, and keys added into both clips; the clips' other keys stay.
from bpy_extras import anim_utils
def curves(clip):
    strip = rig.animation_data.nla_tracks[clip].strips[0]
    bag = anim_utils.action_get_channelbag_for_slot(strip.action, strip.action_slot)
    return {(c.data_path, c.array_index): [tuple(k.co) for k in c.keyframe_points] for c in bag.fcurves}, bag
before = {clip: curves(clip)[0] for clip in ("run", "idle")}
W = body.matrix_world
weights_before = [{g.group: g.weight for g in v.groups} for v in body.data.vertices]
tail = catkit_mesh_part(body, seed=(0, 0.62, 0.9))
catkit_add_bone_chain(rig, B["Hips"], [(0, 0.12, 0.89), (0, 0.29, 0.89), (0, 0.45, 0.89), (0, 0.55, 0.89), (0, 0.62, 0.89)],
                      mesh=body, name="Tail", weights="chain", part=tail)
changed = {i for i, v in enumerate(body.data.vertices) if {g.group: g.weight for g in v.groups} != weights_before[i]}
assert changed == set(tail.indices), (len(changed), len(tail))
''' + TAIL_KEYS + '''
for clip in ("run", "idle"):
    after, bag = curves(clip)
    assert all(after[k] == v for k, v in before[clip].items()), clip
    tails = [c for c in bag.fcurves if "Tail" in c.data_path]
    assert len(tails) == 4 * 7, len(tails)
    assert all(any(m.type == "CYCLES" for m in c.modifiers) for c in tails)
# Replacing keys keeps one set of curves; a missing clip or keys past the end fail.
add_rig_keys(rig, "run", {B["Tail1"]: [(0, {"rotate": (0, 0, 5)}), (0.2, {"rotate": (0, 0, -5)})]})
assert len([c for c in curves("run")[1].fcurves if "Tail1" in c.data_path]) == 7
for name, frames_, error in (("walk", [(0, {})], KeyError), ("run", [(0, {}), (5.0, {})], ValueError)):
    try:
        add_rig_keys(rig, name, {B["Tail1"]: frames_})
    except error:
        pass
    else:
        raise AssertionError((name, error))
import contextlib
import io
captured = io.StringIO()
with contextlib.redirect_stdout(captured):  # the skill's pose check, as an agent would run it
    exec(''' + repr(CHECK.replace('CLIPS = ["run"]', 'CLIPS = ["run", "idle"]')) + ''')
checked = captured.getvalue()
assert re.search(r"run: 0\\.\\d+ s, \\d+ deforming bones move", checked), checked
assert "never off rest: none" in checked, checked
assert "never off rest: ['LeftToeBase', 'RightToeBase']" in checked, checked
assert re.search(r"deepest knee \\d+ deg", checked), checked
print("skill ok")
''')
        self.assertIn("skill ok", report["printed"])
        self.assertEqual(sorted(clip["name"] for clip in report["rigClips"]), ["idle", "run"])
        # The GLB carries the tail's bones in both clips.
        raw = Path(self.work.name, "output.glb").read_bytes()
        length = int.from_bytes(raw[12:16], "little")
        document = json.loads(raw[20:20 + length])
        nodes = [node.get("name") for node in document["nodes"]]
        for animation in document["animations"]:
            targets = {nodes[channel["target"]["node"]] for channel in animation["channels"]}
            self.assertTrue({"Tail1", "Tail4"} <= targets, (animation["name"], sorted(targets)[:8]))


suite = unittest.defaultTestLoader.loadTestsFromTestCase(RigClipsSkillTests)
result = unittest.TextTestRunner(verbosity=2).run(suite)
if not result.wasSuccessful():
    raise RuntimeError("Blender rig clips skill tests failed")
