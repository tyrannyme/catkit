"""Run with blender --background --factory-startup --python tests/blender_voxels_test.py.

This test runs only in a separate headless Blender process.
"""

import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest

import bpy


ROOT = Path(os.environ.get("CATKIT_TEST_ROOT") or Path(__file__).parents[1])
helpers = {}
exec((ROOT / "scripts/blender_voxels.py").read_text(), helpers)
Grid = helpers["CatkitVoxelGrid"]
PALETTE = {"name": "Test", "colors": [
    {"name": "Oak", "color": "#8a5a32", "shadow": "#5c3a20", "highlight": "#b07a48"},
    {"name": "Leaf", "color": "#3f8f3a"},
]}


def glb_json(path):
    data = Path(path).read_bytes()
    length = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + length])


def edge_use(obj):
    """How many faces use each welded edge: a closed surface uses each twice."""
    mesh = obj.data
    keys = {}
    for polygon in mesh.polygons:
        loop = [tuple(round(c, 5) for c in mesh.vertices[i].co) for i in polygon.vertices]
        for k in range(len(loop)):
            edge = tuple(sorted((loop[k], loop[(k + 1) % len(loop)])))
            keys[edge] = keys.get(edge, 0) + 1
    return keys


class VoxelTests(unittest.TestCase):
    def setUp(self):
        for obj in list(bpy.data.objects):
            bpy.data.objects.remove(obj)
        for material in list(bpy.data.materials):
            bpy.data.materials.remove(material)
        for image in list(bpy.data.images):
            bpy.data.images.remove(image)
        self.work = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.work.cleanup()

    def test_a_solid_box_merges_into_twelve_triangles(self):
        obj = Grid(.1).box((0, 0, 0), (7, 7, 7), "#808080").build("Block")
        mesh = obj.data
        mesh.calc_loop_triangles()
        self.assertEqual(len(mesh.loop_triangles), 12)
        low = [min(v.co[k] for v in mesh.vertices) for k in range(3)]
        high = [max(v.co[k] for v in mesh.vertices) for k in range(3)]
        for got, want in zip(low + high, [-.4, -.4, 0, .4, .4, .8]):
            self.assertAlmostEqual(got, want, places=5)

    def test_mixed_shapes_stay_watertight_without_degenerate_triangles(self):
        grid = Grid(1 / 16, PALETTE)
        grid.box((0, 0, 0), (9, 9, 1), "Oak.shadow")
        grid.cylinder((5, 5, 2), 2, 8, "Oak")
        grid.ellipsoid((5, 5, 12), (5, 5, 4), "Leaf")
        grid.box((3, 3, 0), (6, 6, 1), None)  # a hole through the base
        grid.paint(lambda x, y, z, color: "#ffffff" if (x + y + z) % 7 == 0 and color == "#3f8f3a" else color)
        obj = grid.build("Tree")
        uses = set(edge_use(obj).values())
        # Voxels touching only along an edge share it four ways; nothing is open.
        self.assertLessEqual(uses, {2, 4}, "every edge joins two faces, or four where voxels touch diagonally")
        mesh = obj.data
        mesh.calc_loop_triangles()
        self.assertFalse([t for t in mesh.loop_triangles if t.area <= 1e-10], "no zero-area triangles")
        culled = sum(1 for key in grid.voxels for (n, _) in helpers["_FACES"]
                     if (key[0] + n[0], key[1] + n[1], key[2] + n[2]) not in grid.voxels) * 2
        self.assertLess(len(mesh.loop_triangles), culled)
        self.assertEqual(round(min(v.co.z for v in mesh.vertices), 6), 0)

    def test_palette_names_and_tones_resolve_and_unknown_ones_list_the_palette(self):
        grid = Grid(1 / 16, PALETTE).set(0, 0, 0, "oak").set(1, 0, 0, "Oak.highlight")
        self.assertEqual(grid.get(0, 0, 0), "#8a5a32")
        self.assertEqual(grid.get(1, 0, 0), "#b07a48")
        with self.assertRaisesRegex(ValueError, "Oak, Leaf"):
            grid.set(0, 0, 0, "Stone")

    def test_layers_read_like_a_map_from_above(self):
        grid = Grid(1).layers(["""
            AB
            C.
        """], {"A": "#ff0000", "B": "#00ff00", "C": "#0000ff"})
        self.assertEqual(grid.get(0, 1, 0), "#ff0000")  # back row is +Y
        self.assertEqual(grid.get(1, 1, 0), "#00ff00")
        self.assertEqual(grid.get(0, 0, 0), "#0000ff")
        self.assertEqual(grid.count, 3)
        with self.assertRaisesRegex(ValueError, "does not map"):
            Grid(1).layers(["Z"], {})

    def test_mirror_and_move(self):
        grid = Grid(1).set(2, 0, 0, "#ffffff").mirror("X")
        self.assertEqual(grid.get(-3, 0, 0), "#ffffff")
        grid = Grid(1).set(8, 0, 0, "#ffffff").set(9, 0, 0, "#000000").mirror("X", at=8.5)
        self.assertEqual(grid.get(8, 0, 0), "#ffffff")
        self.assertEqual(grid.get(7, 0, 0), "#000000")
        self.assertEqual(grid.move(1, 0, 0).get(10, 0, 0), "#000000")

    def test_voxelize_fills_a_closed_mesh_and_keeps_thin_shells(self):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=1, location=(0, 0, 1))
        sphere = bpy.context.object
        name = sphere.name
        grid = Grid(.25).voxelize(sphere, "#ff8800")
        self.assertNotIn(name, bpy.data.objects)
        self.assertIn((0, 0, 4), grid.voxels)  # the centre is filled, not hollow
        self.assertTrue(220 < grid.count < 300, grid.count)  # (4/3)pi 4^3 ~ 268: centres inside
        bpy.ops.mesh.primitive_uv_sphere_add(radius=1, location=(0, 0, 1))
        shell = Grid(.25).voxelize(bpy.context.object, "#ff8800", solid=False)
        self.assertNotIn((0, 0, 4), shell.voxels)
        bpy.ops.mesh.primitive_plane_add(size=2, location=(0, 0, .3))
        plane = bpy.context.object
        # A part too thin to hold a voxel centre falls back to its shell.
        shell = Grid(.25).voxelize(plane, "#00ff00", solid=True)
        self.assertEqual({key[2] for key in shell.voxels}, {1})
        self.assertEqual(shell.count, 64)

    def test_voxelize_uses_the_material_colour(self):
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, .5))
        cube = bpy.context.object
        material = bpy.data.materials.new("Red")
        material.use_nodes = True
        # Blender keeps material colours linear: 0.2 linear shows as sRGB #7c.
        material.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (1, .2, 0, 1)
        cube.data.materials.append(material)
        grid = Grid(.25).voxelize(cube)
        self.assertEqual(grid.colors, ["#ff7c00"])
        self.assertEqual(grid.count, 64)

    def test_builds_share_one_nearest_filtered_palette_that_survives_glb_export(self):
        Grid(.1).box((0, 0, 0), (1, 1, 1), "#ff0000").build("A")
        b = Grid(.1).box((0, 0, 0), (1, 1, 1), "#0000ff").build("B")
        b.location.x = 1
        self.assertEqual(len({m for o in bpy.data.objects for m in o.data.materials}), 1)
        path = os.path.join(self.work.name, "voxels.glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=False)
        document = glb_json(path)
        self.assertEqual(len(document["materials"]), 1)
        self.assertEqual(document["samplers"][0].get("magFilter"), 9728)  # NEAREST
        bpy.ops.import_scene.gltf(filepath=path)
        image = next(i for i in bpy.data.images if tuple(i.size) == (256, 1) and i.name != "Voxel palette")
        pixels = list(image.pixels)
        self.assertEqual([round(c, 2) for c in pixels[0:4]], [1, 0, 0, 1])
        self.assertEqual([round(c, 2) for c in pixels[4:8]], [0, 0, 1, 1])

    def test_a_built_object_keeps_its_grid_for_refinement(self):
        obj = Grid(.1, PALETTE).box((0, 0, 0), (3, 3, 3), "Leaf").build("Bush")
        grid = helpers["catkit_voxels_from"](obj)
        self.assertEqual(grid.count, 64)
        self.assertEqual(grid.size, .1)
        grid.box((0, 0, 4), (0, 0, 4), "#ffffff").build("Bush")
        self.assertEqual([o.name for o in bpy.data.objects], ["Bush"])
        self.assertEqual(helpers["catkit_voxels_from"](bpy.data.objects["Bush"]).count, 65)

    def test_rebuilding_frees_palette_slots_no_mesh_uses(self):
        grid = Grid(.1).box((0, 0, 0), (1, 1, 1), "#000001")
        for step in range(300):
            grid.paint(lambda x, y, z, c, step=step: f"#{step:06x}").build("Recoloured")
        material = bpy.data.objects["Recoloured"].data.materials[0]
        self.assertEqual(len([c for c in json.loads(material["catkit_voxel_palette"]) if c]), 1)

    def test_models_on_one_project_palette_share_an_identical_strip(self):
        strips = []
        for colors in (["Leaf"], ["Oak.highlight", "Leaf"]):
            for obj in list(bpy.data.objects):
                bpy.data.objects.remove(obj)
            for material in list(bpy.data.materials):
                bpy.data.materials.remove(material)
            grid = Grid(.1, PALETTE)
            for x, color in enumerate(colors):
                grid.set(x, 0, 0, color)
            material = grid.build("Part").data.materials[0]
            image = next(n.image for n in material.node_tree.nodes if n.type == "TEX_IMAGE")
            strips.append((material.name, list(image.pixels)))
        self.assertEqual(strips[0], strips[1])
        self.assertEqual(strips[0][0], "Test voxel palette")

    def test_grids_over_256_voxels_write_as_several_vox_models(self):
        grid = Grid(.1).box((0, 0, 0), (299, 0, 0), "#ff0000")
        grid.build("Long")
        path = os.path.join(self.work.name, "long.vox")
        self.assertEqual(helpers["catkit_write_scene_vox"](bpy.context.scene, path), 1)
        data = Path(path).read_bytes()
        self.assertEqual(data.count(b"SIZE"), 2)
        back = helpers["catkit_read_vox"](path, size=.1)
        self.assertEqual(back.count, 300)
        self.assertEqual(back.bounds[1][0] - back.bounds[0][0], 299)

    def test_vox_round_trip_keeps_voxels_colours_and_placement(self):
        grid = Grid(.1).box((0, 0, 0), (4, 2, 6), "#123456").set(9, 9, 9, "#abcdef")
        path = grid.save_vox(os.path.join(self.work.name, "model.vox"))
        data = Path(path).read_bytes()
        self.assertEqual(data[:4], b"VOX ")
        self.assertEqual(struct.unpack("<i", data[4:8])[0], 200)
        back = helpers["catkit_read_vox"](path, size=.1)
        self.assertEqual(back.count, grid.count)
        self.assertEqual(back.colors, ["#123456", "#abcdef"])
        offset = [a - b for a, b in zip(back.bounds[0], grid.bounds[0])]
        self.assertEqual({tuple(k[i] - offset[i] for i in range(3)) for k in back.voxels}, set(grid.voxels))

    def test_scene_vox_writes_each_build_where_it_stands(self):
        Grid(.1).box((0, 0, 0), (1, 1, 1), "#ff0000").build("Left")
        right = Grid(.1).box((0, 0, 0), (1, 1, 1), "#00ff00").build("Right")
        right.location.x = .5
        path = os.path.join(self.work.name, "scene.vox")
        self.assertEqual(helpers["catkit_write_scene_vox"](bpy.context.scene, path), 2)
        back = helpers["catkit_read_vox"](path, size=.1)
        reds = [k for k, c in back.voxels.items() if c == "#ff0000"]
        greens = [k for k, c in back.voxels.items() if c == "#00ff00"]
        self.assertEqual(min(k[0] for k in greens) - min(k[0] for k in reds), 5)

    def test_reads_magicavoxel_rotations_and_the_default_palette(self):
        def chunk(name, content=b"", children=b""):
            return name + struct.pack("<ii", len(content), len(children)) + content + children

        def dict_(values):
            out = struct.pack("<i", len(values))
            for k, v in values.items():
                out += struct.pack("<i", len(k)) + k.encode() + struct.pack("<i", len(v)) + v.encode()
            return out

        def bar(rotation):
            """A 3x1x1 bar with a #ffffcc end at +X, turned by a packed rotation byte."""
            body = chunk(b"SIZE", struct.pack("<iii", 3, 1, 1))
            body += chunk(b"XYZI", struct.pack("<i", 3) + bytes((0, 0, 0, 1, 1, 0, 0, 1, 2, 0, 0, 2)))
            body += chunk(b"nTRN", struct.pack("<i", 0) + dict_({}) + struct.pack("<iiii", 1, -1, -1, 1)
                          + dict_({"_r": str(rotation), "_t": "10 0 0"}))
            body += chunk(b"nSHP", struct.pack("<i", 1) + dict_({}) + struct.pack("<ii", 1, 0) + dict_({}))
            path = os.path.join(self.work.name, f"bar-{rotation}.vox")
            Path(path).write_bytes(b"VOX " + struct.pack("<i", 150) + chunk(b"MAIN", b"", body))
            return helpers["catkit_read_vox"](path, size=1)

        # No RGBA chunk: index 1 is white and index 2 is #ffffcc in the default palette.
        # 17 turns 90 degrees about Z: rows [[0,-1,0],[1,0,0],[0,0,1]] take +X to +Y.
        turned = bar(17)
        self.assertEqual({k[0] for k in turned.voxels}, {9})
        self.assertEqual(turned.get(9, 1, 0), "#ffffcc")
        self.assertEqual(turned.get(9, -1, 0), "#ffffff")
        # A half turn about Z, rows [[-1,0,0],[0,-1,0],[0,0,1]], turns about the pivot
        # corner floor(size / 2) as ogt_vox does: x 0..2 lands on 10..8 and y 0 on -1.
        flipped = bar(0 | 1 << 2 | 1 << 4 | 1 << 5)
        self.assertEqual(flipped.get(8, -1, 0), "#ffffcc")
        self.assertEqual(flipped.get(9, -1, 0), "#ffffff")
        self.assertEqual(flipped.get(10, -1, 0), "#ffffff")

    def test_limits_name_the_fix(self):
        with self.assertRaisesRegex(ValueError, "larger voxel size"):
            Grid(.01).box((0, 0, 0), (1100, 0, 0), "#ffffff")
        with self.assertRaisesRegex(ValueError, "empty"):
            Grid(.1).build()


if __name__ == "__main__":
    result = unittest.main(argv=[sys.argv[0]], exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
