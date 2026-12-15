"""Run with blender --background --factory-startup --python tests/blender_job_test.py.

Uses only a fresh headless Blender process; never connects to the live MCP scene.
"""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import struct
import sys
import tempfile
import unittest

import bpy
from mathutils import Matrix, Quaternion, Vector

spec = importlib.util.spec_from_file_location("blender_job", Path(__file__).parents[1] / "scripts/blender_job.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
exec((Path(__file__).parents[1] / "scripts/blender_palette.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_generators.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_construction.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_clips.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_surfaces.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_polyhaven.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_paint.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_shapes.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_cards.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_psx.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_views.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_voxels.py").read_text(), module.__dict__)
exec((Path(__file__).parents[1] / "scripts/blender_outside.py").read_text(), module.__dict__)


class BlenderJobTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        self.scene = bpy.context.scene
        self.layer = bpy.context.view_layer
        bpy.ops.object.select_all(action="DESELECT")
        bpy.ops.mesh.primitive_cube_add(location=(101, 102, 103))
        self.original = bpy.context.object
        self.original.name = "User mesh MUST survive"
        self.original["sentinel"] = "unchanged"
        self.material = bpy.data.materials.new("User material MUST survive")
        self.original.data.materials.append(self.material)
        self.data = {name: set(getattr(bpy.data, name)) for name in ("objects", "meshes", "materials", "scenes", "collections")}

    def tearDown(self):
        if bpy.context.object and bpy.context.object.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        bpy.data.objects.remove(self.original, do_unlink=True)
        bpy.data.materials.remove(self.material, do_unlink=True)
        self.work.cleanup()

    def run_job(self, code, input=None, source_input=None, output="output.glb", references=None, modules=None):
        config = {"work": self.work.name, "code": code, "report": os.path.join(self.work.name, "report.json")}
        config["references"] = references or {}
        if modules:
            config["modules"] = modules
        if input:
            config["input"] = input
        if source_input:
            config["sourceInput"] = source_input
        if output:
            config["output"] = os.path.join(self.work.name, output)
            config["source"] = os.path.join(self.work.name, "source.blend")
        module.run_catkit_job(config)
        return json.loads(Path(config["report"]).read_text())

    def assert_preserved(self, mode="OBJECT"):
        self.assertEqual(bpy.context.scene, self.scene)
        self.assertEqual(bpy.context.view_layer, self.layer)
        self.assertEqual(bpy.context.object, self.original)
        self.assertEqual(self.original.mode, mode)
        self.assertEqual(self.original["sentinel"], "unchanged")
        self.assertEqual(tuple(self.original.location), (101, 102, 103))
        self.assertEqual(list(bpy.context.selected_objects), [self.original])
        for name, values in self.data.items():
            self.assertEqual(set(getattr(bpy.data, name)), values, name)

    def test_a_saved_source_names_no_folder_of_this_computer(self):
        with tempfile.TemporaryDirectory() as private:
            picture = os.path.join(private, "planks.png")
            made = bpy.data.images.new("made", 8, 8)
            made.filepath_raw, made.file_format = picture, "PNG"
            made.save()
            self.run_job(f"""
material = bpy.data.materials.new("Sign")
material.use_nodes = True
texture = material.node_tree.nodes.new("ShaderNodeTexImage")
texture.image = bpy.data.images.load({picture!r})
material.node_tree.links.new(texture.outputs["Color"], material.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
bpy.ops.mesh.primitive_cube_add()
bpy.context.object.data.materials.append(material)
bpy.context.scene.render.filepath = {private!r}
""")
            source = Path(self.work.name, "source.blend").read_bytes()
            self.assertIn(Path(picture).read_bytes(), source)
            for folder in (private, self.work.name):
                self.assertNotIn(folder.encode(), source)
            # The images of the project that is open keep theirs.
            self.assertEqual(made.filepath_raw, picture)
            bpy.data.images.remove(made)

    def test_a_source_scene_reaches_no_file_outside_the_job(self):
        self.run_job("""
material = bpy.data.materials.new("Sign")
material.use_nodes = True
bpy.ops.mesh.primitive_cube_add()
bpy.context.object.name = "Sign"
bpy.context.object.data.materials.append(material)
""")
        with tempfile.TemporaryDirectory() as private:
            secret = os.path.join(private, "secret.png")
            made = bpy.data.images.new("made", 8, 8)
            made.filepath_raw, made.file_format = secret, "PNG"
            made.save()
            bpy.data.images.remove(made)
            # As somebody else's file could have it: the scene of a job, pointing elsewhere.
            source = os.path.join(self.work.name, "theirs.blend")
            with bpy.data.libraries.load(os.path.join(self.work.name, "source.blend")) as (found, target):
                target.scenes = found.scenes
            scene = target.scenes[0]
            material = scene.objects[0].active_material
            texture = material.node_tree.nodes.new("ShaderNodeTexImage")
            texture.image = bpy.data.images.new("secret", 8, 8)
            texture.image.source, texture.image.filepath = "FILE", secret
            shader = next(node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
            material.node_tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
            bpy.data.libraries.write(source, {scene})
            modifier = scene.objects[0].modifiers.new("Cache", "MESH_CACHE")
            modifier.filepath = os.path.join(private, "shape.mdd")
            bpy.data.libraries.write(os.path.join(self.work.name, "cached.blend"), {scene})
            for block in (scene.objects[0].data, material, texture.image):
                bpy.data.batch_remove([block])
            bpy.data.batch_remove([*scene.objects, scene])

            report = self.run_job("print(bpy.data.images['secret'].has_data)", source_input=source)
            self.assertIn("points at secret.png outside the pack", json.dumps(report["warnings"]))
            glb = Path(self.work.name, "output.glb").read_bytes()
            document = json.loads(glb[20:20 + struct.unpack_from("<I", glb, 12)[0]])
            self.assertFalse(document.get("images"))
            with self.assertRaisesRegex(RuntimeError, "reads shape.mdd from outside"):
                self.run_job("pass", source_input=os.path.join(self.work.name, "cached.blend"))
        self.assert_preserved()

    def test_every_helper_describes_itself_to_a_script(self):
        report = self.run_job(
            "bpy.ops.mesh.primitive_cube_add(location=(3, 0, 5))\nprint([name for name, value in globals().items()"
            " if name.startswith('catkit_') and callable(value) and not value.__doc__],"
            " 'polygon' in catkit_paint_image.__doc__, catkit_center())")
        self.assertIn("[] True (-3.0, 0.0, -4.0)", json.dumps(report))

    def test_create_evaluated_geometry_and_export_only_task_scene(self):
        bpy.ops.object.mode_set(mode="EDIT")
        report = self.run_job('''
bpy.ops.mesh.primitive_cube_add(size=2)
obj = bpy.context.object
obj.name = "Authored cube"
modifier = obj.modifiers.new("evaluated geometry", "SUBSURF")
modifier.levels = 1
material = bpy.data.materials.new("Authored material")
material.use_nodes = True
obj.data.materials.append(material)
''')
        self.assert_preserved("EDIT")
        self.assertEqual(report["meshCount"], 1)
        self.assertGreater(report["vertices"], 8)
        self.assertGreater(report["triangles"], 12)
        self.assertEqual(report["objects"][0]["uvLayers"], ["UVMap"])
        self.assertEqual(report["materials"][0]["name"], "Authored material")
        raw = Path(self.work.name, "output.glb").read_bytes()
        length = struct.unpack_from("<I", raw, 12)[0]
        document = json.loads(raw[20:20+length])
        self.assertEqual([node["name"] for node in document["nodes"]], ["Authored cube"])
        with bpy.data.libraries.load(os.path.join(self.work.name, "source.blend")) as (source, target):
            self.assertEqual(source.objects, ["Authored cube"])
            self.assertEqual(source.scenes, ["CatKit temporary job"])
            self.assertEqual(source.materials, ["Authored material"])

    def test_blender_z_up_exports_as_gltf_y_up_without_extra_rotation(self):
        self.run_job('''
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 1))
bpy.context.object.dimensions = (0.2, 0.4, 2)
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
''')
        raw = Path(self.work.name, "output.glb").read_bytes()
        length = struct.unpack_from("<I", raw, 12)[0]
        document = json.loads(raw[20:20+length])
        points = []
        def visit(index, parent):
            node = document["nodes"][index]
            if "matrix" in node:
                local = Matrix([node["matrix"][offset::4] for offset in range(4)])
            else:
                x, y, z, w = node.get("rotation", [0, 0, 0, 1])
                local = Matrix.LocRotScale(Vector(node.get("translation", [0, 0, 0])),
                                          Quaternion((w, x, y, z)),
                                          Vector(node.get("scale", [1, 1, 1])))
            world = parent @ local
            if "mesh" in node:
                for primitive in document["meshes"][node["mesh"]]["primitives"]:
                    accessor = document["accessors"][primitive["attributes"]["POSITION"]]
                    for x in [accessor["min"][0], accessor["max"][0]]:
                        for y in [accessor["min"][1], accessor["max"][1]]:
                            for z in [accessor["min"][2], accessor["max"][2]]:
                                points.append(world @ Vector((x, y, z)))
            for child in node.get("children", []):
                visit(child, world)
        for root in document["scenes"][document.get("scene", 0)]["nodes"]:
            visit(root, Matrix.Identity(4))
        minimum = [min(point[axis] for point in points) for axis in range(3)]
        maximum = [max(point[axis] for point in points) for axis in range(3)]
        self.assertAlmostEqual(minimum[1], 0, places=5)
        self.assertAlmostEqual(maximum[1], 2, places=5)
        self.assertAlmostEqual(maximum[0] - minimum[0], 0.2, places=5)
        self.assertAlmostEqual(maximum[2] - minimum[2], 0.4, places=5)
        self.assert_preserved()

    def test_refine_retains_input_and_reports_transformed_bounds(self):
        self.run_job('bpy.ops.mesh.primitive_cube_add(size=2)')
        source = Path(self.work.name, "output.glb")
        original_bytes = source.read_bytes()
        report = self.run_job('''
for obj in catkit_scene.objects:
    if obj.type == "MESH":
        obj.scale = (2, 3, 4)
''', input=str(source), output="refined.glb")
        self.assertEqual(report["bounds"]["size"], [4.0, 6.0, 8.0])
        self.assertEqual(source.read_bytes(), original_bytes)
        self.assertTrue(Path(self.work.name, "refined.glb").exists())
        self.assert_preserved()

    def test_refine_from_native_source_keeps_modifiers_nodes_and_packed_image(self):
        texture = bpy.data.images.new("Iteration atlas", width=2, height=2)
        texture_path = os.path.join(self.work.name, "iteration-atlas.png")
        texture.filepath_raw = texture_path
        texture.file_format = "PNG"
        texture.save()
        bpy.data.images.remove(texture)
        self.run_job('''
bpy.ops.mesh.primitive_cube_add()
obj = bpy.context.object
obj.name = "Editable cube"
obj.modifiers.new("Original bevel", "BEVEL").width = 0.12
material = bpy.data.materials.new("Editable material")
material.use_nodes = True
texture = material.node_tree.nodes.new("ShaderNodeTexImage")
texture.image = bpy.data.images.load(catkit_references["atlas"])
material.node_tree.links.new(texture.outputs["Color"], material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"])
obj.data.materials.append(material)
''', references={"atlas": texture_path})
        initial_source = os.path.join(self.work.name, "initial.blend")
        shutil.copyfile(os.path.join(self.work.name, "source.blend"), initial_source)
        os.remove(texture_path)

        report = self.run_job('''
obj = next(obj for obj in catkit_scene.objects if obj.name == "Editable cube")
assert [modifier.name for modifier in obj.modifiers] == ["Original bevel"]
material = obj.data.materials[0]
assert material.use_nodes
image = next(node.image for node in material.node_tree.nodes if node.type == "TEX_IMAGE")
assert image.packed_file
obj.modifiers.new("Second bevel", "BEVEL").width = 0.03
''', source_input=initial_source, output="second.glb")
        self.assertEqual(report["meshCount"], 1)
        self.assertEqual(report["materials"][0]["images"], ["iteration-atlas.png"])
        refined_glb = Path(self.work.name, "second.glb").read_bytes()
        refined_json_size = struct.unpack_from("<I", refined_glb, 12)[0]
        refined_document = json.loads(refined_glb[20:20 + refined_json_size])
        self.assertIn("bufferView", refined_document["images"][0])
        self.assert_preserved()

        second_source = os.path.join(self.work.name, "second.blend")
        shutil.copyfile(os.path.join(self.work.name, "source.blend"), second_source)
        self.run_job('''
obj = next(obj for obj in catkit_scene.objects if obj.name == "Editable cube")
assert [modifier.name for modifier in obj.modifiers] == ["Original bevel", "Second bevel"]
material = obj.data.materials[0]
image = next(node.image for node in material.node_tree.nodes if node.type == "TEX_IMAGE")
assert image.packed_file
obj.scale = (2, 1, 1)
''', source_input=second_source, output="third.glb")
        self.assert_preserved()

        # A revision can also branch from an earlier selected source.
        self.run_job('''
obj = next(obj for obj in catkit_scene.objects if obj.name == "Editable cube")
assert [modifier.name for modifier in obj.modifiers] == ["Original bevel"]
''', source_input=initial_source, output="branch.glb")
        self.assert_preserved()

    def test_code_failure_restores_scene_mode_and_removes_job_data(self):
        bpy.ops.object.mode_set(mode="EDIT")
        with self.assertRaisesRegex(RuntimeError, "intentional failure"):
            self.run_job('''
bpy.ops.mesh.primitive_cube_add()
bpy.ops.object.mode_set(mode="EDIT")
raise RuntimeError("intentional failure")
''')
        self.assert_preserved("EDIT")
        self.assertFalse(Path(self.work.name, "output.glb").exists())
        self.assertFalse(Path(self.work.name, "report.json").exists())

    def test_export_failure_preserves_scene_and_does_not_report_success(self):
        os.mkdir(os.path.join(self.work.name, "output.glb"))
        with self.assertRaises(Exception):
            self.run_job("bpy.ops.mesh.primitive_cube_add()")
        self.assert_preserved()
        self.assertFalse(Path(self.work.name, "report.json").exists())

    def test_empty_mesh_fails_without_export(self):
        with self.assertRaisesRegex(RuntimeError, "no mesh faces"):
            self.run_job("pass")
        self.assert_preserved()
        self.assertFalse(Path(self.work.name, "output.glb").exists())

    def test_printed_text_returns_in_the_report(self):
        report = self.run_job('''
bpy.ops.mesh.primitive_cube_add()
bpy.context.object.name = "Crate side"
print([obj.name for obj in catkit_scene.objects])
''')
        self.assertEqual(report["printed"], "['Crate side']\n")

    def test_textured_mesh_without_uvs_fails_before_an_invalid_export(self):
        # A rebuilt mesh that reuses the palette material has no palette UVs.
        with self.assertRaisesRegex(RuntimeError, "Apple.*catkit_assign_palette"):
            self.run_job('''
mesh = bpy.data.meshes.new("Apple")
mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
apple = bpy.data.objects.new("Apple", mesh)
catkit_scene.collection.objects.link(apple)
material = bpy.data.materials.new("Palette")
material.use_nodes = True
node = material.node_tree.nodes.new("ShaderNodeTexImage")
node.image = bpy.data.images.new("Palette atlas", width=2, height=2)
material.node_tree.links.new(node.outputs["Color"], material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"])
mesh.materials.append(material)
''')
        self.assert_preserved()
        self.assertFalse(Path(self.work.name, "output.glb").exists())

    def test_import_failure_preserves_scene(self):
        with self.assertRaises(Exception):
            self.run_job("pass", input=os.path.join(self.work.name, "missing.glb"))
        self.assert_preserved()

    def test_source_load_failure_preserves_scene(self):
        with self.assertRaises(Exception):
            self.run_job("pass", source_input=os.path.join(self.work.name, "missing.blend"))
        self.assert_preserved()

    def test_texture_reference_is_embedded_in_glb_and_native_source(self):
        texture = bpy.data.images.new("Test atlas fixture", width=2, height=2)
        texture_path = os.path.join(self.work.name, "atlas.png")
        texture.filepath_raw = texture_path
        texture.file_format = "PNG"
        texture.save()
        bpy.data.images.remove(texture)
        report = self.run_job('''
bpy.ops.mesh.primitive_cube_add()
material = bpy.data.materials.new("Textured material")
material.use_nodes = True
node = material.node_tree.nodes.new("ShaderNodeTexImage")
node.image = bpy.data.images.load(catkit_references["atlas"])
material.node_tree.links.new(node.outputs["Color"], material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"])
bpy.context.object.data.materials.append(material)
''', references={"atlas": texture_path})
        self.assertEqual(report["materials"][0]["images"], ["atlas.png"])
        raw = Path(self.work.name, "output.glb").read_bytes()
        length = struct.unpack_from("<I", raw, 12)[0]
        document = json.loads(raw[20:20+length])
        self.assertIn("bufferView", document["images"][0])
        with bpy.data.libraries.load(os.path.join(self.work.name, "source.blend")) as (source, target):
            target.images = source.images
        try:
            self.assertTrue(target.images[0].packed_file)
        finally:
            for image in target.images:
                bpy.data.images.remove(image)
        self.assert_preserved()

    def test_profile_mesh_has_predictable_topology_and_outward_normals(self):
        report = self.run_job('''
obj = catkit_profile_mesh("Barrel", [(0, .35), (.5, .43), (1, .35)], segments=10)
assert len(obj.data.vertices) == 30
assert all(p.normal.dot(p.center) > 0 for p in list(obj.data.polygons)[:20])
assert obj.data.polygons[-2].normal.z < 0
assert obj.data.polygons[-1].normal.z > 0
''')
        self.assertEqual(report["triangles"], 56)
        self.assert_preserved()

    def test_profile_mesh_makes_flat_steps_recesses_and_rings_as_clean_solids(self):
        self.run_job('''
import bmesh
from math import pi, sin
def solid(obj, area):
    """Closed, facing outward, and as large as its outline turned round the axis."""
    made = bmesh.new()
    made.from_mesh(obj.data)
    assert all(edge.is_manifold and edge.is_contiguous for edge in made.edges), obj.name
    volume = made.calc_volume(signed=True)
    made.free()
    # A circle of 12 corners is a little smaller than a round one.
    wanted = area * 12 * sin(2 * pi / 12) / 2
    assert abs(volume - wanted) < 1e-6 * wanted, (obj.name, volume, wanted)
# Each volume is a sum of height times radius squared. A chimney with a hole .4 deep:
hole = [(0, .2), (1, .2), (1, .15), (.6, .15)]
solid(catkit_profile_mesh("Chimney", hole, segments=12), .2 ** 2 - .4 * .15 ** 2)
solid(catkit_profile_mesh("From the top", hole[::-1], segments=12), .2 ** 2 - .4 * .15 ** 2)
# A wheel 2 cm across with a rim on both sides, and a hub standing out of it.
wheel = [(.001, .008), (0, .008), (0, .01), (.005, .01), (.005, .008), (.004, .008), (.004, .003), (.006, .003)]
solid(catkit_profile_mesh("Wheel", wheel, segments=12),
      .005 * .01 ** 2 - 2 * .001 * .008 ** 2 + .002 * .003 ** 2)
solid(catkit_profile_mesh("Pipe", [(0, .2), (1, .2), (1, .15), (0, .15), (0, .2)], segments=12), .2 ** 2 - .15 ** 2)
sleeve = catkit_profile_mesh("Sleeve", [(0, .2), (1, .2), (1, .15), (0, .15)], segments=12, cap=False)
assert len(sleeve.data.polygons) == 36
for wrong in ([(0, .2), (1, .2), (1, .15), (0, .15)], [(0, .2), (0, .1)], [(0, .2), (1, .2), (.5, .2)],
              [(0, .2), (1, .2), (1, .1), (.5, .3)], [(0, .2), (1, .2), (1, .2)]):
    try:
        catkit_profile_mesh("Wrong", wrong, segments=12)
    except ValueError as error:
        assert "profile" in str(error).lower(), error
    else:
        raise AssertionError(wrong)
''')
        self.assert_preserved()

    def test_palette_gradient_survives_export_and_source_refinement(self):
        report = self.run_job('''
bpy.ops.mesh.primitive_cube_add()
obj = bpy.context.object
atlas = catkit_make_palette({"name": "Study", "colors": [
    {"name": "Oak", "color": "#AC824A", "shadow": "#503020", "highlight": "#EBD5A0"},
    {"name": "Iron", "color": "#434B5A"}]})
catkit_assign_palette(obj, atlas, "Oak")
catkit_assign_palette(obj, atlas, "Iron", gradient=False, faces=[0])
assert len(obj.data.materials) == 1
assert len(obj.data.uv_layers) == 2
uv = obj.data.uv_layers["CatKitPalette"]
assert len(set(round(v.uv.y, 3) for v in uv.data)) == 3
assert atlas["image"].packed_file
''')
        self.assertEqual(report["triangles"], 12)
        raw = Path(self.work.name, "output.glb").read_bytes()
        length = struct.unpack_from("<I", raw, 12)[0]
        document = json.loads(raw[20:20+length])
        self.assertEqual(len(document["materials"]), 1)
        self.assertEqual(len(document["images"]), 1)
        self.assertIn("bufferView", document["images"][0])
        self.assertIn("TEXCOORD_1", document["meshes"][0]["primitives"][0]["attributes"])
        source = os.path.join(self.work.name, "source.blend")
        self.run_job('''
obj = next(o for o in catkit_scene.objects if o.type == "MESH")
assert "CatKitPalette" in obj.data.uv_layers
texture = next(n for n in obj.data.materials[0].node_tree.nodes if n.type == "TEX_IMAGE")
assert texture.image.packed_file
pixels = list(texture.image.pixels)
assert texture.image.has_data
assert pixels[0] < pixels[(texture.image.size[1] - 1) * texture.image.size[0] * 4]
''', source_input=source)
        self.assert_preserved()

    def assert_no_pack_modules(self, *names):
        for name in names:
            self.assertNotIn(name, sys.modules)
        self.assertFalse(any(getattr(finder, "catkit_pack_modules", False) for finder in sys.meta_path))

    def test_pack_modules_import_fresh_with_the_job_globals(self):
        modules = {
            "kit_parts": '''"""Shared parts."""
from kit_sizes import SIZE

def post(name, x):
    bpy.ops.mesh.primitive_cube_add(size=SIZE, location=(x, 0, SIZE / 2))
    obj = bpy.context.object
    obj.name = name
    assert catkit_scene.objects[name] == obj
    print("built", name)
    return obj
''',
            "kit_sizes": "SIZE = 1.0\n",
            "unused_kit": "raise RuntimeError('never imported')\n",
        }
        code = "from kit_parts import post\npost('Post', 0)\n"
        report = self.run_job(code, modules=modules)
        self.assertEqual(report["modules"], ["kit_parts", "kit_sizes"])
        self.assertAlmostEqual(report["bounds"]["size"][2], 1.0, places=4)
        self.assertEqual(report["printed"], "built Post\n")
        self.assert_no_pack_modules("kit_parts", "kit_sizes")
        self.assert_preserved()
        # Blender's Python outlives a job, yet an edited module takes effect in the next one.
        modules["kit_sizes"] = "SIZE = 2.0\n"
        report = self.run_job(code, modules=modules)
        self.assertAlmostEqual(report["bounds"]["size"][2], 2.0, places=4)
        report = self.run_job("bpy.ops.mesh.primitive_cube_add()", modules=modules)
        self.assertNotIn("modules", report)
        self.assert_no_pack_modules("kit_parts", "kit_sizes")
        self.assert_preserved()

    def test_pack_module_errors_name_the_lines_that_raised(self):
        modules = {"kit_parts": "def post():\n    return missing_name\n"}
        with self.assertRaisesRegex(
            NameError,
            r"missing_name.*\(at CatKit asset code line 2: kit_parts.post\(\) > pack module kit_parts line 2: return missing_name\)",
        ):
            self.run_job("import kit_parts\nkit_parts.post()", modules=modules)
        self.assert_no_pack_modules("kit_parts")
        self.assert_preserved()

    def test_errors_without_one_message_name_their_type_and_line(self):
        cases = (
            ("bpy.ops.mesh.primitive_cube_add()\nassert len(catkit_scene.objects) == 2\n",
             r"^AssertionError \(at CatKit asset code line 2: assert len\(catkit_scene.objects\) == 2\)$"),
            ('body = next(o for o in catkit_scene.objects if o.name == "Body")\n',
             r'^StopIteration \(at CatKit asset code line 1: body = next\(o for o in catkit_scene.objects if o.name == "Body"\)\)$'),
            ("x = 1\nraise OSError(2, 'No such file')\n",
             r"^FileNotFoundError: \[Errno 2\] No such file \(at CatKit asset code line 2: raise OSError\(2, 'No such file'\)\)$"),
            ("{}['Cream']\n", r"^KeyError: 'Cream' \(at CatKit asset code line 1: \{\}\['Cream'\]\)$"),
        )
        for code, message in cases:
            with self.subTest(code=code):
                with self.assertRaisesRegex(RuntimeError, message) as raised:
                    self.run_job(code)
                self.assertTrue(raised.exception.catkit_located)
                self.assertIsNotNone(raised.exception.__cause__)
                self.assert_preserved()

    def test_a_failed_job_keeps_the_end_of_what_it_printed(self):
        with self.assertRaisesRegex(NameError, r"(?s)^name 'body' is not defined \(at CatKit asset code line 3: .*\)"
                                    r"\n--- printed before the error ---\nparts: 1\n$"):
            self.run_job("bpy.ops.mesh.primitive_cube_add()\nprint('parts:', len(catkit_scene.objects))\nbody.name\n")
        with self.assertRaises(RuntimeError) as raised:
            self.run_job("for index in range(1000):\n    print('vertex', index)\nassert False\n")
        message = str(raised.exception)
        self.assertTrue(message.startswith("AssertionError (at CatKit asset code line 3: assert False)\n--- printed before the error ---\n"
                                           "[CatKit dropped the first "), message)
        self.assertTrue(message.endswith("vertex 999\n"))
        self.assertLess(len(message), 2300)
        self.assert_preserved()

    def test_a_large_print_sends_back_only_the_tail_the_report_keeps(self):
        captured = io.StringIO()
        with contextlib.redirect_stdout(captured):
            report = self.run_job("bpy.ops.mesh.primitive_uv_sphere_add()\n"
                                  "for vertex in catkit_scene.objects[0].data.vertices:\n    print(vertex.index, tuple(vertex.co))\n"
                                  "print('done')\n")
        self.assertTrue(report["printed"].startswith("[CatKit dropped the first "), report["printed"][:80])
        self.assertTrue(report["printed"].endswith("done\n"))
        self.assertLess(len(report["printed"]), 4200)
        self.assertIn(report["printed"], captured.getvalue())
        # The tail and the job's own completion line.
        self.assertLess(len(captured.getvalue()), 4600)
        self.assert_preserved()

    def test_pack_module_source_can_be_read_with_inspect(self):
        modules = {"kit_parts": '"""Shared parts."""\n\ndef post():\n    return 1\n'}
        code = "import inspect, kit_parts\nprint(inspect.getsource(kit_parts.post))\nprint(inspect.getsource(kit_parts).splitlines()[0])\nbpy.ops.mesh.primitive_cube_add()\n"
        report = self.run_job(code, modules=modules)
        self.assertEqual(report["printed"], 'def post():\n    return 1\n\n"""Shared parts."""\n')
        self.assert_no_pack_modules("kit_parts")
        self.assert_preserved()

    def test_pack_module_hidden_by_a_python_module_is_reported_and_left_alone(self):
        report = self.run_job("bpy.ops.mesh.primitive_cube_add()", modules={"json": "dumps = None\n"})
        self.assertIn("Pack module json is hidden", " ".join(report["warnings"]))
        self.assertTrue(callable(sys.modules["json"].dumps))
        self.assert_preserved()

    def test_inspection_can_write_artifacts_without_export(self):
        report = self.run_job('''
import os
bpy.ops.mesh.primitive_cube_add()
with open(os.path.join(catkit_output_dir, "inspection.txt"), "w") as stream:
    stream.write("artifact")
''', output=None)
        self.assertEqual(report["triangles"], 12)
        self.assertEqual(Path(self.work.name, "inspection.txt").read_text(), "artifact")
        self.assertFalse(Path(self.work.name, "output.glb").exists())
        self.assert_preserved()


suite = unittest.defaultTestLoader.loadTestsFromTestCase(BlenderJobTests)
result = unittest.TextTestRunner(verbosity=2).run(suite)
if not result.wasSuccessful():
    raise RuntimeError("Blender job tests failed")
