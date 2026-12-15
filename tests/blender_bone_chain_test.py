"""Run with blender --background --factory-startup --python tests/blender_bone_chain_test.py.

Adds tail bones to a Mixamo-like rig (centimetres under a 0.01 object scale, prefixed bone
names, four-influence weights) through the CatKit job runner, as create, refine and query jobs
do, and checks the bones, the weights, the exported GLB and the mistakes it reports.
"""
import importlib.util
import json
import os
from pathlib import Path
import struct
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

# A body with a tail along +Y, on a rig the way Mixamo's arrives: bones in centimetres under a
# 0.01 object scale, the mesh in metres parented to it, every vertex on four bones.
RIG = '''
import bmesh
from mathutils import Matrix, Vector

data = bpy.data.armatures.new("Armature")
rig = bpy.data.objects.new("Armature", data)
catkit_scene.collection.objects.link(rig)
rig.scale = (0.01, 0.01, 0.01)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
hips = data.edit_bones.new("mixamorig:Hips")
hips.head, hips.tail = (0, 0, 90), (0, 0, 110)
spine = data.edit_bones.new("mixamorig:Spine")
spine.head, spine.tail, spine.parent = (0, 0, 110), (0, 0, 130), hips
for side, x in (("Left", 10), ("Right", -10)):
    leg = data.edit_bones.new(f"mixamorig:{side}UpLeg")
    leg.head, leg.tail, leg.parent = (x, 0, 90), (x, 0, 50), hips
bpy.ops.object.mode_set(mode="OBJECT")

mesh = bmesh.new()
bmesh.ops.create_cube(mesh, size=1.0, matrix=Matrix.Translation((0, 0, 1.1)) @ Matrix.Diagonal((0.3, 0.2, 0.4, 1)))
tail = bmesh.ops.create_cube(mesh, size=1.0, matrix=Matrix.Translation((0, 0.6, 0.55)) @ Matrix.Diagonal((0.08, 0.5, 0.08, 1)))
sides = [e for e in mesh.edges if abs(e.verts[0].co.y - e.verts[1].co.y) > 0.3]
bmesh.ops.subdivide_edges(mesh, edges=sides, cuts=9, use_grid_fill=True)
data_mesh = bpy.data.meshes.new("body")
mesh.to_mesh(data_mesh)
mesh.free()
body = bpy.data.objects.new("body", data_mesh)
catkit_scene.collection.objects.link(body)
for bone, weight in (("Hips", 0.4), ("Spine", 0.3), ("LeftUpLeg", 0.2), ("RightUpLeg", 0.1)):
    body.vertex_groups.new(name=f"mixamorig:{bone}").add(list(range(len(body.data.vertices))), weight, "REPLACE")
body.modifiers.new("Armature", "ARMATURE").object = rig
body.parent = rig
body.matrix_parent_inverse = rig.matrix_world.inverted()

TAIL = [(0, 0.35, 0.55), (0, 0.55, 0.55), (0, 0.75, 0.55), (0, 0.95, 0.55)]
'''

# Python the job runs to see what a refinement or query would: weights per vertex by bone name.
WEIGHTS = '''
def weights_of(body):
    names = {g.index: g.name for g in body.vertex_groups}
    return [{names[g.group]: g.weight for g in v.groups if g.weight > 0} for v in body.data.vertices]
'''


def read_glb(path):
    raw = Path(path).read_bytes()
    length = struct.unpack_from("<I", raw, 12)[0]
    document = json.loads(raw[20:20 + length])
    return document, raw, 20 + length + 8


class BoneChainTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.work.cleanup()

    def run_job(self, code, source_input=None, output="output.glb"):
        config = {"work": self.work.name, "code": code, "report": os.path.join(self.work.name, "report.json"),
                  "references": {}}
        if source_input:
            config["sourceInput"] = source_input
        if output:
            config["output"] = os.path.join(self.work.name, output)
            config["source"] = os.path.join(self.work.name, output.replace(".glb", ".blend"))
        module.run_catkit_job(config)
        return json.loads(Path(config["report"]).read_text())

    def test_auto_weights_follow_the_chain_on_a_scaled_rig(self):
        report = self.run_job(RIG + WEIGHTS + '''
before = weights_of(body)
names = catkit_add_bone_chain(rig, "Hips", TAIL, mesh=body, name="Tail")
assert names == ["Tail1", "Tail2", "Tail3"], names
# The bones sit where the points are, in the scene's metres, under the 0.01 scale.
for name, start, end in zip(names, TAIL, TAIL[1:]):
    bone = rig.data.bones[name]
    for local, point in ((bone.head_local, start), (bone.tail_local, end)):
        world = rig.matrix_world @ local
        assert (world - Vector(point)).length < 1e-4, (name, world, point)
    assert bone.parent.name == ("mixamorig:Hips" if name == "Tail1" else names[names.index(name) - 1])
after = weights_of(body)
touched = [i for i, (b, a) in enumerate(zip(before, after)) if b != a]
# Only the tail's vertices move; the body's, past the root, keep exactly what they had.
assert touched, "nothing was weighted"
verts = body.data.vertices
assert all(verts[i].co.y > 0.3 for i in touched), [verts[i].co.y for i in touched if verts[i].co.y <= 0.3]
assert all(before[i] == after[i] for i in range(len(verts)) if i not in touched)
assert len(touched) < len(verts), (len(touched), len(verts))
for i in touched:
    weights = after[i]
    assert len(weights) <= 4, weights
    assert abs(sum(weights.values()) - 1) < 1e-5, weights
# The far end of the tail is on the chain's last bone; the root keeps its parent's weights.
tip = max(touched, key=lambda i: verts[i].co.y)
assert after[tip].get("Tail3", 0) > 0.9, after[tip]
root = min(touched, key=lambda i: verts[i].co.y)
assert sum(w for b, w in after[root].items() if b.startswith("mixamorig")) > 0.3, after[root]
# Bending the tail moves its tip and leaves the body alone.
def evaluated():
    mesh = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
    return [mesh.matrix_world @ v.co for v in mesh.data.vertices]
rest = evaluated()
import math
pose = rig.pose.bones["Tail2"]
pose.rotation_quaternion = (math.cos(0.4), math.sin(0.4), 0, 0)
bpy.context.view_layer.update()
bent = evaluated()
for bone in rig.pose.bones:
    bone.rotation_quaternion = (1, 0, 0, 0)
moved = [(b - r).length for r, b in zip(rest, bent)]
assert max(moved) > 0.1, max(moved)
assert all(moved[i] < 1e-5 for i in range(len(verts)) if verts[i].co.y < 0.3)
''', output="tail.glb")
        document, raw, binary = read_glb(Path(self.work.name, "tail.glb"))
        skin = document["skins"][0]
        joints = [document["nodes"][i]["name"] for i in skin["joints"]]
        self.assertTrue({"Tail1", "Tail2", "Tail3"} <= set(joints), joints)
        primitive = document["meshes"][0]["primitives"][0]
        self.assertNotIn("JOINTS_1", primitive["attributes"])
        # Exported weights sum to one on every vertex.
        accessor = document["accessors"][primitive["attributes"]["WEIGHTS_0"]]
        view = document["bufferViews"][accessor["bufferView"]]
        base = binary + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        if accessor["componentType"] == 5126:
            values = struct.unpack_from(f"<{accessor['count'] * 4}f", raw, base)
            scale = 1.0
        else:
            values = struct.unpack_from(f"<{accessor['count'] * 4}H", raw, base)
            scale = 65535.0
        for i in range(accessor["count"]):
            self.assertAlmostEqual(sum(values[i * 4:i * 4 + 4]) / scale, 1, places=3)
        # A refinement on the saved scene still has the bones, and a query job (no output) can add more.
        self.run_job('''
rig = next(o for o in catkit_scene.objects if o.type == "ARMATURE")
assert {"Tail1", "Tail2", "Tail3"} <= {b.name for b in rig.data.bones}
''', source_input=os.path.join(self.work.name, "tail.blend"), output="refined.glb")
        query = self.run_job(RIG + '''
print(catkit_add_bone_chain(rig, "Spine", [(0, 0, 1.2), (0, 0, 1.4)], mesh=body, name="Antenna"))
''', output=None)
        self.assertIn("['Antenna1']", query["printed"])

    def test_names_stay_unique(self):
        self.run_job(RIG + '''
a = catkit_add_bone_chain(rig, "Hips", TAIL, mesh=body, name="Tail", weights="none")
b = catkit_add_bone_chain(rig, "Hips", TAIL, mesh=body, name="Tail", weights="none")
assert a == ["Tail1", "Tail2", "Tail3"] and b == ["Tail1.001", "Tail2.001", "Tail3.001"], (a, b)
# A bone with the rig's prefix owns its short name too, so a new one never shares it.
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
extra = rig.data.edit_bones.new("mixamorig:Ear")
extra.head, extra.tail = (5, 0, 140), (5, 0, 150)
bpy.ops.object.mode_set(mode="OBJECT")
c = catkit_add_bone_chain(rig, "mixamorig:Hips", [(0, 0, 1.5), (0, 0, 1.6)], names=["Ear"], weights="none")
assert c == ["Ear.001"], c
names = [bone.name for bone in rig.data.bones]
assert len(names) == len(set(names))
assert len({n.split(":")[-1] for n in names}) == len(names), names
''')

    def test_chain_weights_hand_the_picked_vertices_over_wholly(self):
        self.run_job(RIG + WEIGHTS + '''
names = catkit_add_bone_chain(rig, "Hips", TAIL, mesh=body, name="Tail", weights="chain",
                              part=lambda p: p.y > 0.4 and p.z < 0.7)
after = weights_of(body)
verts = body.data.vertices
picked = [i for i, v in enumerate(verts) if v.co.y > 0.4 and v.co.z < 0.7]
assert picked
for i in picked:
    assert set(after[i]) <= set(names), after[i]
    assert abs(sum(after[i].values()) - 1) < 1e-5
for i, v in enumerate(verts):
    if i not in picked:
        assert set(after[i]) == {f"mixamorig:{b}" for b in ("Hips", "Spine", "LeftUpLeg", "RightUpLeg")}, after[i]
''')

    def test_leftover_vertex_groups_are_not_bound_to_new_bones(self):
        self.run_job(RIG + WEIGHTS + '''
stale = body.vertex_groups.new(name="Tail1")
far = max(range(len(body.data.vertices)), key=lambda i: body.data.vertices[i].co.z)
stale.add([far], 1.0, "REPLACE")
names = catkit_add_bone_chain(rig, "Hips", TAIL, mesh=body, name="Tail")
assert names[0] == "Tail1.001", names
assert "Tail1" not in {b.name for b in rig.data.bones}
''')

    def test_a_second_armature_modifier_does_not_hide_the_mesh(self):
        self.run_job(RIG + WEIGHTS + '''
# Unparented, so only the modifiers say which rig binds it.
world = body.matrix_world.copy()
body.parent = None
body.matrix_world = world
other = bpy.data.objects.new("Other", bpy.data.armatures.new("Other"))
bpy.context.scene.collection.objects.link(other)
body.modifiers.new("Other", "ARMATURE").object = other
body.modifiers.move(len(body.modifiers) - 1, 0)
bpy.context.view_layer.objects.active = other
names = catkit_add_bone_chain(rig, "Hips", TAIL, name="Tail")
assert any(g.name in names for g in body.vertex_groups)
''')

    def test_weights_none_adds_bones_only(self):
        self.run_job(RIG + WEIGHTS + '''
before = weights_of(body)
names = catkit_add_bone_chain(rig, "Hips", TAIL, name="Tail", weights="none")
assert weights_of(body) == before
assert not any(g.name in names for g in body.vertex_groups)
''')

    def test_default_mesh_is_every_mesh_skinned_to_the_rig(self):
        self.run_job(RIG + WEIGHTS + '''
bpy.ops.mesh.primitive_cube_add(size=0.2, location=(0, 0.2, 2))
stray = bpy.context.object  # not skinned to the rig
names = catkit_add_bone_chain(rig, "Hips", TAIL, name="Tail")
assert any(g.name in names for g in body.vertex_groups)
assert not stray.vertex_groups
''')

    def test_mistakes_are_reported(self):
        for message, body in (
            ("no bone", 'catkit_add_bone_chain(rig, "Tail", TAIL, mesh=body)'),
            ("points needs", 'catkit_add_bone_chain(rig, "Hips", [(0, 0, 1)], mesh=body)'),
            ("1 mm", 'catkit_add_bone_chain(rig, "Hips", [(0, 0, 1), (0, 0, 1.0001)], mesh=body)'),
            ("weights is one of", 'catkit_add_bone_chain(rig, "Hips", TAIL, mesh=body, weights="heat")'),
            ("names needs 3", 'catkit_add_bone_chain(rig, "Hips", TAIL, mesh=body, names=["a"])'),
            ("not an imported armature", 'catkit_add_bone_chain(body, "Hips", TAIL, mesh=body)'),
            ("not a mesh skinned", 'catkit_add_bone_chain(rig, "Hips", TAIL, mesh=rig)'),
        ):
            with self.subTest(message), self.assertRaisesRegex(Exception, message):
                self.run_job(RIG + body, output=None)


suite = unittest.defaultTestLoader.loadTestsFromTestCase(BoneChainTests)
result = unittest.TextTestRunner(verbosity=2).run(suite)
if not result.wasSuccessful():
    raise RuntimeError("Blender bone chain tests failed")
