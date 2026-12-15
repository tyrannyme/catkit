"""Run with blender --background --factory-startup --python tests/blender_cards_test.py.

This test runs only in a separate headless Blender process.
"""

import json
import os
import re
from pathlib import Path
import struct
import sys
import tempfile
import unittest

import bpy
import numpy as np
from mathutils import Vector


ROOT = Path(os.environ.get("CATKIT_TEST_ROOT") or Path(__file__).parents[1])
helpers = {}
for name in ("blender_palette.py", "blender_surfaces.py", "blender_shapes.py", "blender_cards.py"):
    exec((ROOT / "scripts" / name).read_text(), helpers)

PALETTE = {"name": "Meadow", "colors": [
    {"name": "Grass", "color": "#5a9a3c", "shadow": "#2f5a26", "highlight": "#a8d46a"},
    {"name": "Leaf", "color": "#4f8a3a", "shadow": "#2a4f26", "highlight": "#9cc85a"},
    {"name": "Bark", "color": "#7a5a3c", "shadow": "#4a3424", "highlight": "#a07a52"},
]}
SKILL = (ROOT / "agent/skills/foliage/SKILL.md").read_text()


def glb(path):
    data = Path(path).read_bytes()
    length = struct.unpack("<I", data[12:16])[0]
    document = json.loads(data[20:20 + length])
    binary = data[28 + length:]
    return document, binary


def accessor(document, binary, index):
    item = document["accessors"][index]
    view = document["bufferViews"][item["bufferView"]]
    width = {"VEC2": 2, "VEC3": 3}[item["type"]]
    start = view.get("byteOffset", 0) + item.get("byteOffset", 0)
    return np.frombuffer(binary, np.float32, item["count"] * width, start).reshape(-1, width)


def blades():
    shapes = [{"stroke": [(x, 0.0), (x + 0.04, 0.5), (x + 0.08, 0.95)], "width": [0.08, 0.05, 0.004],
               "color": "Grass.shadow", "to": "Grass.highlight"} for x in (0.2, 0.45, 0.7)]
    return helpers["catkit_paint_image"]("Blades", shapes, 128, None, PALETTE)


class CardTests(unittest.TestCase):
    def setUp(self):
        for collection in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.images):
            for item in list(collection):
                collection.remove(item)
        self.work = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.work.cleanup()

    def export(self):
        path = os.path.join(self.work.name, "cards.glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=False)
        return glb(path)

    def test_transparent_paint_keeps_shapes_and_bleeds_their_colour(self):
        image = blades()
        pixels = np.array(image.pixels[:]).reshape(128, 128, 4)
        alpha = pixels[..., 3]
        self.assertGreater((alpha < 0.01).mean(), 0.5)
        self.assertGreater((alpha > 0.99).sum(), 100)
        # Transparent texels carry a green from the blades, not black.
        clear = pixels[alpha < 0.01][:, :3]
        self.assertTrue((clear[:, 1] > clear[:, 0]).all())
        self.assertGreater(clear[:, 1].min(), 0.1)
        # Palette names resolve, tones included: the blade's base is the shadow green.
        bottom = pixels[1, :, :3][alpha[1] > 0.99].mean(0)
        self.assertAlmostEqual(bottom[1], 0x5a / 255, delta=0.06)

    def test_unknown_colour_names_the_palette(self):
        with self.assertRaisesRegex(ValueError, "Grass"):
            helpers["catkit_paint_image"]("Bad", [{"ellipse": (.5, .5, .2, .2), "color": "Moss"}], 64, None, PALETTE)
        with self.assertRaisesRegex(ValueError, "cover nothing"):
            helpers["catkit_paint_image"]("Empty", [], 64, None)

    def test_opaque_background_is_unchanged(self):
        image = helpers["catkit_paint_image"]("Face", [{"ellipse": (.5, .5, .2, .2), "color": "#ff0000"}], 64)
        self.assertTrue((np.array(image.pixels[:])[3::4] == 1).all())
        with self.assertRaisesRegex(ValueError, "no transparent texels"):
            helpers["catkit_cutout_material"]("Face", image)

    def test_cards_export_as_double_sided_mask_with_their_normals(self):
        material = helpers["catkit_cutout_material"]("Grass", blades())
        tuft = helpers["catkit_card_tuft"]("Tuft", material, 0.4, 0.3, count=5, cells=(0, 0, 1, 1))
        cross = helpers["catkit_card_tuft"]("Cross", material, 0.4, 0.3, count=2, layout="cross", at=(1, 0, 0))
        canopy = helpers["catkit_card_canopy"]("Crown", material, (0, 0, 2), (0.8, 0.8, 0.6), 40, 0.5)
        strip = helpers["catkit_card_strip"]("Ivy", material, [(0, 1, 0), (0.2, 1, 0.8), (0, 1, 1.6)], 0.25,
                                             facing=(0, -1, 0), cell_length=0.4)
        self.assertEqual(len(tuft.data.polygons), 5)
        self.assertEqual(len(cross.data.polygons), 2)
        self.assertEqual(len(canopy.data.polygons), 40)
        self.assertGreaterEqual(len(strip.data.polygons), 4)
        # Each card has its own corners: no edge is shared, so crossing cards are never non-manifold.
        for obj in (tuft, canopy, cross):
            self.assertEqual(len(obj.data.vertices), 4 * len(obj.data.polygons))
        # Fronts face out: fan cards away from the stem, canopy cards away from the centre.
        for polygon in tuft.data.polygons:
            out = Vector((polygon.center.x, polygon.center.y, 0))
            self.assertGreater(polygon.normal.dot(out), 0)
        for polygon in canopy.data.polygons:
            self.assertGreater(polygon.normal.dot(polygon.center - Vector((0, 0, 2))), 0)
        for polygon in strip.data.polygons:
            self.assertLess(polygon.normal.y, -0.5)
        # The shading normals agree with the side a card faces; a canopy card's corners
        # take the ellipsoid's normal, which agrees with the card as a whole.
        for obj in (tuft, canopy, cross, strip):
            for polygon in obj.data.polygons:
                normals = [Vector(obj.data.corner_normals[loop].vector) for loop in polygon.loop_indices]
                for normal in (normals if obj is not canopy else [sum(normals, Vector())]):
                    self.assertGreater(normal.dot(polygon.normal), 0)
        # Canopy normals are the ellipsoid's: a card's corners point different ways.
        corners = [Vector(obj.vector) for obj in canopy.data.corner_normals[:4]]
        self.assertLess(min(a.dot(b) for a in corners for b in corners), 0.9999)

        document, binary = self.export()
        materials = document["materials"]
        self.assertEqual(len(materials), 1)
        self.assertEqual(materials[0]["alphaMode"], "MASK")
        self.assertEqual(materials[0].get("alphaCutoff", 0.5), 0.5)
        self.assertTrue(materials[0]["doubleSided"])
        image = document["images"][0]
        self.assertEqual(image["mimeType"], "image/png")
        # Fan cards stand on the ground; the strip's UVs run from the cell's bottom along it.
        meshes = {mesh["name"]: mesh for mesh in document["meshes"]}
        positions = accessor(document, binary, meshes["Tuft"]["primitives"][0]["attributes"]["POSITION"])
        self.assertAlmostEqual(float(positions[:, 1].min()), 0, places=4)  # glTF is Y-up
        uvs = accessor(document, binary, meshes["Ivy"]["primitives"][0]["attributes"]["TEXCOORD_0"])
        self.assertAlmostEqual(float(uvs[:, 1].min()), 0, places=3)
        self.assertAlmostEqual(float(uvs[:, 1].max()), 1, places=3)

    def test_the_skill_examples_build_a_meadow(self):
        namespace = {
            **helpers, "bpy": bpy,
            "catkit_paint_image": lambda name, shapes, size=1024, background="#ffffff":
                helpers["catkit_paint_image"](name, shapes, size, background, PALETTE),
            "catkit_make_palette": lambda: helpers["catkit_make_palette"](PALETTE, scene=bpy.context.scene),
        }
        exec("\n".join(re.findall(r"```python\n(.*?)```", SKILL, re.S)), namespace)
        names = {obj.name for obj in bpy.data.objects}
        self.assertTrue({"Grass", "Bush", "Trunk", "Crown", "Crown L", "Crown R", "Ivy"} <= names)
        self.assertAlmostEqual(min(v.co.z for v in bpy.data.objects["Bush"].data.vertices), 0, places=4)
        document, _ = self.export()
        modes = {material["name"]: material.get("alphaMode", "OPAQUE") for material in document["materials"]}
        self.assertEqual(modes["CatKit cards: Meadow foliage"], "MASK")
        # The trunk and branches stay in the skill's own budget, and nothing sinks below the ground.
        wood = sum(len(bpy.data.objects[name].data.loop_triangles) or
                   sum(len(polygon.vertices) - 2 for polygon in bpy.data.objects[name].data.polygons)
                   for name in ("Trunk", "Branch L", "Branch R"))
        self.assertLessEqual(wood, 400)
        for name in ("Trunk", "Ivy", "Grass"):
            obj = bpy.data.objects[name]
            lowest = min((obj.matrix_world @ vertex.co).z for vertex in obj.data.vertices)
            self.assertGreaterEqual(lowest, -0.002, name)
        ivy = bpy.data.objects["Ivy"].data
        self.assertEqual(len(ivy.polygons), 8)

    def strip_quads(self, strip):
        """Each quad's cell (u0, u1), v range, centreline start and end, in build order."""
        uv = strip.data.uv_layers["UVMap"].data
        quads = []
        for polygon in strip.data.polygons:
            loops = list(polygon.loop_indices)
            us = [uv[loop].uv.x for loop in loops]
            vs = [uv[loop].uv.y for loop in loops]
            co = [strip.data.vertices[index].co for index in polygon.vertices]
            quads.append(((min(us), max(us)), (vs[0], vs[2]), (co[0] + co[1]) / 2, (co[2] + co[3]) / 2))
        return quads

    def test_strip_cells_land_whole_and_unstretched_on_their_quads(self):
        material = helpers["catkit_cutout_material"]("Grass", blades())
        cells = [(0, 0, 0.5, 0.5), (0.5, 0, 1, 0.5), (0, 0.5, 0.5, 1)]
        # Two points and three cells: four quads used to split the middle cell across two.
        for points, samples in (([(0, 1, 0), (0, 1, 1.2)], None), ([(0, 1, 0), (0.2, 1, 0.8), (0, 1, 1.6)], 5)):
            with self.subTest(points=points, samples=samples):
                strip = helpers["catkit_card_strip"]("Ivy", material, points, 0.25, cells=cells,
                                                     cell_length=0.4 if len(points) == 2 else 0.6,
                                                     **({"samples": samples} if samples else {}))
                quads = self.strip_quads(strip)
                pieces = 3
                self.assertEqual(len(quads) % pieces, 0)
                per = len(quads) // pieces
                lengths = [(end - start).length for _, _, start, end in quads]
                total = sum(lengths)
                for index, ((u0, u1), (v_start, v_end), _, _) in enumerate(quads):
                    cell = cells[(index // per) % len(cells)]
                    # Every quad shows one cell, an equal share of it, in order from its bottom.
                    self.assertAlmostEqual(u0, cell[0], places=5)
                    self.assertAlmostEqual(u1, cell[2], places=5)
                    share = (cell[3] - cell[1]) / per
                    self.assertAlmostEqual(v_start, cell[1] + share * (index % per), places=5)
                    self.assertAlmostEqual(v_end, v_start + share, places=5)
                    # Equal arc length per quad, so no part of a cell is stretched.
                    self.assertAlmostEqual(lengths[index], total / len(quads), delta=total / len(quads) * 0.02)
                # The stations stay on the smooth path through the points.
                curve, _ = helpers["_smooth_path"](points, 2000, False)
                for _, _, start, end in quads:
                    for station in (start, end):
                        self.assertLess(min((station - point).length for point in curve), 0.002)

    def test_bad_inputs_explain_themselves(self):
        material = helpers["catkit_cutout_material"]("Grass", blades())
        with self.assertRaisesRegex(ValueError, "fan"):
            helpers["catkit_card_tuft"]("Tuft", material, 0.4, 0.3, layout="ring")
        with self.assertRaisesRegex(ValueError, "u1 > u0"):
            helpers["catkit_card_tuft"]("Tuft", material, 0.4, 0.3, cells=(0.5, 0, 0.2, 1))
        with self.assertRaisesRegex(ValueError, "catkit_cutout_material"):
            helpers["catkit_card_canopy"]("Crown", None, (0, 0, 1), 1, 10, 0.3)
        with self.assertRaisesRegex(ValueError, "two different points"):
            helpers["catkit_card_strip"]("Ivy", material, [(0, 0, 0)], 0.2)


if __name__ == "__main__":
    result = unittest.main(argv=[sys.argv[0]], exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
