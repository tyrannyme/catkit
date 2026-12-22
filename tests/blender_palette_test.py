"""Run with blender --background --factory-startup --python tests/blender_palette_test.py.

Uses an isolated headless Blender process, not the live MCP scene.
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
job = importlib.util.module_from_spec(spec)
spec.loader.exec_module(job)
exec((ROOT / "scripts/blender_palette.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_generators.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_construction.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_clips.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_surfaces.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_polyhaven.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_paint.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_shapes.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_cards.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_psx.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_views.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_outside.py").read_text(), job.__dict__)

PALETTE = {"name": "Study", "colors": [
    {"name": "Oak", "color": "#AC824A", "shadow": "#503020", "highlight": "#EBD5A0"},
    {"name": "Iron", "color": "#434B5A"},
]}


class PaletteJobTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        # A matching helper atlas belongs to the user's unrelated scene. The
        # job must not reuse it even though its palette content is identical.
        bpy.ops.mesh.primitive_cube_add()
        self.foreign_obj = bpy.context.object
        self.foreign = job.catkit_make_palette(PALETTE, scene=bpy.context.scene)
        job.catkit_assign_palette(self.foreign_obj, self.foreign, "Oak")

    def tearDown(self):
        bpy.data.objects.remove(self.foreign_obj, do_unlink=True)
        bpy.data.materials.remove(self.foreign["material"], do_unlink=True)
        bpy.data.images.remove(self.foreign["image"], do_unlink=True)
        self.work.cleanup()

    def run_job(self, code, *, source=None, palette=PALETTE, suffix="one"):
        config = {
            "work": self.work.name,
            "code": code,
            "palette": palette,
            "report": os.path.join(self.work.name, suffix + ".json"),
            "output": os.path.join(self.work.name, suffix + ".glb"),
            "source": os.path.join(self.work.name, suffix + ".blend"),
        }
        if source:
            config["sourceInput"] = source
        job.run_catkit_job(config)
        report = json.loads(Path(config["report"]).read_text())
        raw = Path(config["output"]).read_bytes()
        length = struct.unpack_from("<I", raw, 12)[0]
        gltf = json.loads(raw[20:20 + length])
        return report, gltf, config["source"]

    def test_a_palette_can_be_names_and_colours(self):
        _, gltf, _ = self.run_job('''
bpy.ops.mesh.primitive_cube_add()
catkit_assign_palette(bpy.context.object, catkit_make_palette({"Frame": "#808080", "Glass": "#d8d8d8"}), "Glass")
''', palette=None)
        self.assertEqual(len(gltf["images"]), 1)

    def test_compact_palette_keeps_the_same_uvs_and_reuses_its_own_image(self):
        _, gltf, _ = self.run_job('''
compact = dict(catkit_palette, stripWidth=4)
atlas = catkit_make_palette(compact)
assert tuple(atlas["image"].size) == (8, 64)
bpy.ops.mesh.primitive_cube_add()
catkit_assign_palette(bpy.context.object, atlas, "Iron")
assert catkit_make_palette(compact)["image"] == atlas["image"]
standard = catkit_make_palette()
assert tuple(standard["image"].size) == (64, 64)
assert standard["regions"] == atlas["regions"]
assert abs(atlas["image"].pixels[4 * 4] - 0x43 / 255) < .005
''')
        self.assertEqual(len(gltf["images"]), 1)

    def test_mixed_uv_meshes_and_native_refinement_reuse_one_atlas(self):
        report, gltf, source = self.run_job('''
atlas = catkit_make_palette(catkit_palette)
assert atlas["material"].name != "Study"  # the user scene owns that name
bpy.ops.mesh.primitive_cube_add()
cube = bpy.context.object
cube.name = "Primitive"
base = cube.data.uv_layers["UVMap"]
detail = cube.data.uv_layers.new(name="Detail")
for i, loop in enumerate(detail.data):
    loop.uv = (i / 24, .375)
before = {layer.name: [(tuple(loop.uv), loop.pin_uv, loop.select, loop.select_edge)
                       for loop in layer.data] for layer in cube.data.uv_layers}
catkit_assign_palette(cube, atlas, "Oak")
assert [layer.name for layer in cube.data.uv_layers] == ["UVMap", "CatKitPalette", "Detail"]
for name, expected in before.items():
    actual = [(tuple(loop.uv), loop.pin_uv, loop.select, loop.select_edge)
              for loop in cube.data.uv_layers[name].data]
    assert actual == expected, name
custom = catkit_profile_mesh("Custom", [(0, .3), (1, .4)], segments=8)
assert len(custom.data.uv_layers) == 0
catkit_assign_palette(custom, atlas, "Iron")
assert [layer.name for layer in custom.data.uv_layers] == ["CatKitBase", "CatKitPalette"]
''')
        self.assertEqual(len(gltf["materials"]), 1)
        self.assertEqual(len(gltf["images"]), 1)
        self.assertEqual(report["meshCount"], 2)
        for mesh in gltf["meshes"]:
            for primitive in mesh["primitives"]:
                self.assertIn("TEXCOORD_1", primitive["attributes"])
                self.assertEqual(gltf["materials"][primitive["material"]]
                                 ["pbrMetallicRoughness"]["baseColorTexture"].get("texCoord", 0), 1)

        report, gltf, source = self.run_job('''
original = next(obj for obj in catkit_scene.objects if obj.name == "Primitive")
material = original.material_slots[0].material
image = next(node.image for node in material.node_tree.nodes if node.type == "TEX_IMAGE")
atlas = catkit_make_palette(catkit_palette)
assert atlas["material"] is material
assert atlas["image"] is image
assert [layer.name for layer in original.data.uv_layers] == ["UVMap", "CatKitPalette", "Detail"]
for i, loop in enumerate(original.data.uv_layers["Detail"].data):
    assert abs(loop.uv.x - i / 24) < 1e-6
    assert abs(loop.uv.y - .375) < 1e-6
custom = catkit_profile_mesh("Refined", [(0, .2), (.7, .3)], segments=7)
catkit_assign_palette(custom, atlas, "Oak")
''', source=source, suffix="two")
        self.assertEqual(report["meshCount"], 3)
        self.assertEqual(len(gltf["materials"]), 1)
        self.assertEqual(len(gltf["images"]), 1)

        changed = {"name": "Study", "colors": [
            {"name": "Oak", "color": "#C58D4C", "shadow": "#503020", "highlight": "#EBD5A0"},
            {"name": "Iron", "color": "#434B5A"},
        ]}
        report, gltf, _ = self.run_job('''
original = next(obj for obj in catkit_scene.objects if obj.name == "Primitive")
old = original.material_slots[0].material
atlas = catkit_make_palette(catkit_palette)
assert atlas["material"] is not old
assert atlas["image"] is not next(node.image for node in old.node_tree.nodes if node.type == "TEX_IMAGE")
new = catkit_profile_mesh("New color", [(0, .2), (.7, .3)], segments=7)
catkit_assign_palette(new, atlas, "Oak")
''', source=source, palette=changed, suffix="three")
        self.assertEqual(report["meshCount"], 4)
        self.assertEqual(len(gltf["materials"]), 2)
        self.assertEqual(len(gltf["images"]), 2)
        self.assertIsNotNone(self.foreign["material"].name)
        self.assertTrue(self.foreign["image"].has_data)

    def test_reassigning_a_saved_mesh_without_material_index(self):
        # Saved palette meshes whose faces all use slot 0 can lack the
        # material_index attribute. Setting it creates the attribute and moves the
        # other layers, which made reassignment raise "index 5 out of range".
        _, _, source = self.run_job('''
atlas = catkit_make_palette(catkit_palette)
part = catkit_profile_mesh("Part", [(0, .3), (1, .4)], segments=8)
catkit_assign_palette(part, atlas, "Oak")
part.data.attributes.remove(part.data.attributes["material_index"])
''')
        self.run_job('''
part = next(obj for obj in catkit_scene.objects if obj.name == "Part")
assert part.data.attributes.get("material_index") is None
atlas = catkit_make_palette(catkit_palette)
catkit_assign_palette(part, atlas, "Iron", faces=[5, 6], gradient=False)
uv = part.data.uv_layers["CatKitPalette"]
tags = part.data.attributes["catkit_palette_gradient"]
for index in (5, 6):
    face = part.data.polygons[index]
    assert tags.data[index].value == 0
    assert all(abs(uv.data[loop].uv.x - .75) < 1e-6 for loop in face.loop_indices)
assert tags.data[4].value == 3
assert all(abs(uv.data[loop].uv.x - .25) < 1e-6 for loop in part.data.polygons[4].loop_indices)
''', source=source, suffix="two")

    def test_replacing_a_colour_returns_its_patches_to_the_colour_around_them(self):
        self.run_job('''
atlas = catkit_make_palette(catkit_palette)
column = catkit_profile_mesh("Column", [(0, .3), (.5, .3), (1, .3), (1.5, .3)], segments=8)
catkit_assign_palette(column, atlas, "Oak")
catkit_assign_palette(column, atlas, "Iron", faces=[1, 2, 9])  # a modelled patch
tuft = catkit_profile_mesh("Tuft", [(0, .1), (.1, .1)], segments=6)
catkit_assign_palette(tuft, atlas, "Iron")  # a separate mesh, with nothing around it
strip = lambda obj, face: obj.data.uv_layers["CatKitPalette"].data[obj.data.polygons[face].loop_start].uv.x
result = catkit_replace_palette_color(catkit_scene.objects, atlas, "Iron")
assert result == {"faces": 3, "kept": ["Tuft"]}, result
assert all(abs(strip(column, face.index) - .25) < 1e-6 for face in column.data.polygons)
tags = column.data.attributes["catkit_palette_gradient"]
assert all(tags.data[face].value == 3 for face in (1, 2, 9))
assert abs(strip(tuft, 0) - .75) < 1e-6
assert catkit_replace_palette_color(tuft, atlas, "Iron", to="Oak") == {"faces": 8, "kept": []}
assert abs(strip(tuft, 0) - .25) < 1e-6
''')

    def test_a_replaced_patch_takes_the_border_colour_and_its_flat_height(self):
        # Moss with a world gradient on flat stone kept the ramp's light and dark
        # ends, and stone split between flat and world gradients lost the vote.
        three = {"name": "Three", "colors": [
            {"name": "Oak", "color": "#AC824A", "shadow": "#503020", "highlight": "#EBD5A0"},
            {"name": "Iron", "color": "#434B5A", "shadow": "#202830", "highlight": "#8090A0"},
            {"name": "Moss", "color": "#637342", "shadow": "#303818", "highlight": "#A0B070"},
        ]}
        self.run_job('''
atlas = catkit_make_palette(catkit_palette)
column = catkit_profile_mesh("Column", [(0, .3), (.5, .3), (1, .3), (1.5, .3)], segments=8)
catkit_assign_palette(column, atlas, "Oak", gradient=False)
catkit_assign_palette(column, atlas, "Oak", faces=[16, 18])
catkit_assign_palette(column, atlas, "Iron", faces=[8, 10, 17], gradient=False)
catkit_assign_palette(column, atlas, "Moss", faces=[9])
uv = column.data.uv_layers["CatKitPalette"]
loops = list(column.data.polygons[9].loop_indices)
assert all(abs(uv.data[l].uv.y - .5) > .1 for l in loops)  # off the middle of the ramp
# Border of face 9: Oak on 0, 1, 2 (flat) and 16, 18 (world), Iron on 8, 10, 17.
assert catkit_replace_palette_color(column, atlas, "Moss") == {"faces": 1, "kept": []}
uv = column.data.uv_layers["CatKitPalette"]
assert all(abs(uv.data[l].uv.x - 1 / 6) < 1e-6 for l in loops), [tuple(uv.data[l].uv) for l in loops]
assert all(abs(uv.data[l].uv.y - .5) < 1e-6 for l in loops), [tuple(uv.data[l].uv) for l in loops]
assert column.data.attributes["catkit_palette_gradient"].data[9].value == 0
tuft = catkit_profile_mesh("Tuft", [(0, .1), (.1, .1)], segments=6)
catkit_assign_palette(tuft, atlas, "Moss", gradient=False)
catkit_assign_palette(tuft, atlas, "Moss", faces=[0], local=True)
catkit_replace_palette_color(tuft, atlas, "Moss", to="Oak")
uv = tuft.data.uv_layers["CatKitPalette"]
assert all(abs(loop.uv.y - .5) < 1e-6 for loop in uv.data)
''', palette=three)

    def test_legacy_unmarked_native_atlas_normalizes_existing_meshes(self):
        _, original, source = self.run_job('''
atlas = catkit_make_palette(catkit_palette)
bpy.ops.mesh.primitive_cube_add()
catkit_assign_palette(bpy.context.object, atlas, "Oak")
custom = catkit_profile_mesh("Legacy custom", [(0, .2), (.6, .2)], segments=7)
uv = custom.data.uv_layers.new(name="CatKitPalette")
u, low, high = atlas["regions"]["Iron"]
for loop in uv.data:
    loop.uv = (u, (low + high) / 2)
custom.data.materials.append(atlas["material"])
del atlas["material"]["catkit_palette_atlas_v1"]
del atlas["image"]["catkit_palette_atlas_v1"]
assert [layer.name for layer in custom.data.uv_layers] == ["CatKitPalette"]
''', suffix="legacy")
        self.assertEqual(len(original["materials"]), 2, "legacy mixed UV slots split glTF material")
        _, fixed, _ = self.run_job('''
custom = next(obj for obj in catkit_scene.objects if obj.name == "Legacy custom")
material = custom.material_slots[0].material
atlas = catkit_make_palette(catkit_palette)
assert atlas["material"] is material
assert [layer.name for layer in custom.data.uv_layers] == ["CatKitBase", "CatKitPalette"]
''', source=source, suffix="legacy-fixed")
        self.assertEqual(len(fixed["materials"]), 1)
        self.assertEqual(len(fixed["images"]), 1)

    def test_segmented_trim_shares_one_world_ramp_per_color(self):
        # The Crooked Fox Inn fascia: beams painted upright, then laid along a
        # sagging eave in segments. Local ramps restarted on every segment.
        report, _, source = self.run_job('''
import math
atlas = catkit_make_palette(catkit_palette)
trims = []
for i in range(3):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(i, 0, 3 - i * .2))
    trim = bpy.context.object
    trim.name = f"Trim {i}"
    trim.dimensions = (.1, .1, 1)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    catkit_assign_palette(trim, atlas, "Oak")
    trim.rotation_euler = (0, math.pi / 2, 0)
    trims.append(trim)
bpy.ops.object.select_all(action="DESELECT")
for trim in trims:
    trim.select_set(True)
bpy.context.view_layer.objects.active = trims[0]
bpy.ops.object.join()
bpy.context.object.name = "Fascia"
post = catkit_profile_mesh("Post", [(0, .1), (3, .1)], segments=4)
catkit_assign_palette(post, atlas, "Oak")
rail = catkit_profile_mesh("Rail", [(0, .05), (1, .05)], segments=4)
catkit_assign_palette(rail, atlas, "Iron")
twin = rail.copy()
twin.name = "Rail twin"
catkit_scene.collection.objects.link(twin)
twin.location.z = 1
local = catkit_profile_mesh("Local rail", [(0, .05), (1, .05)], segments=4)
catkit_assign_palette(local, atlas, "Iron", local=True)
local.rotation_euler = (0, math.pi / 2, 0)
''', suffix="world")
        self.assertEqual(len(report["warnings"]), 1)
        self.assertIn("Local rail (1)", report["warnings"][0])
        self.assertNotIn("Fascia", report["warnings"][0])

        self.run_job('''
bpy.context.view_layer.update()  # appended objects need current world matrices
low, high = 2.5 / 64, 61.5 / 64
def samples(obj):
    uv = obj.data.uv_layers["CatKitPalette"]
    return [((obj.matrix_world @ obj.data.vertices[obj.data.loops[i].vertex_index].co).z,
             uv.data[i].uv[1]) for i in range(len(obj.data.loops))]
objects = {obj.name: obj for obj in catkit_scene.objects}
oak = samples(objects["Fascia"]) + samples(objects["Post"])
bottom, top = min(z for z, _ in oak), max(z for z, _ in oak)
for z, v in oak:
    assert abs(v - (low + (z - bottom) / (top - bottom) * (high - low))) < 1e-5, (z, v)
iron = samples(objects["Rail"]) + samples(objects["Rail twin"])
assert objects["Rail"].data is not objects["Rail twin"].data
bottom, top = min(z for z, _ in iron), max(z for z, _ in iron)
for z, v in iron:
    assert abs(v - (low + (z - bottom) / (top - bottom) * (high - low))) < 1e-5, (z, v)
''', source=source, suffix="world-check")

    def test_eight_existing_uv_maps_fails_before_renaming(self):
        bpy.ops.mesh.primitive_cube_add()
        obj = bpy.context.object
        try:
            for index in range(1, 8):
                obj.data.uv_layers.new(name=f"Map{index}")
            before = [layer.name for layer in obj.data.uv_layers]
            with self.assertRaisesRegex(ValueError, "one free UV slot"):
                job.catkit_assign_palette(obj, self.foreign, "Oak")
            self.assertEqual([layer.name for layer in obj.data.uv_layers], before)
        finally:
            mesh = obj.data
            bpy.data.objects.remove(obj, do_unlink=True)
            bpy.data.meshes.remove(mesh, do_unlink=True)

    def test_selected_uv_corners_fail_before_any_layer_changes(self):
        bpy.ops.mesh.primitive_cube_add()
        obj = bpy.context.object
        try:
            detail = obj.data.uv_layers.new(name="Artist detail")
            detail.data[0].pin_uv = True
            detail.data[0].select = True
            before = [(layer.name, [tuple(loop.uv) for loop in layer.data])
                      for layer in obj.data.uv_layers]
            with self.assertRaisesRegex(ValueError, "editing state"):
                job.catkit_assign_palette(obj, self.foreign, "Oak")
            self.assertEqual(
                [(layer.name, [tuple(loop.uv) for loop in layer.data])
                 for layer in obj.data.uv_layers], before
            )
            self.assertTrue(obj.data.uv_layers["Artist detail"].data[0].pin_uv)
            self.assertTrue(obj.data.uv_layers["Artist detail"].data[0].select)
        finally:
            mesh = obj.data
            bpy.data.objects.remove(obj, do_unlink=True)
            bpy.data.meshes.remove(mesh, do_unlink=True)


if __name__ == "__main__":
    unittest.main(argv=[__file__])
