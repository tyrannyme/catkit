"""Run with blender --background --factory-startup --python tests/blender_views_test.py.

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
import numpy as np
from mathutils import Vector


ROOT = Path(os.environ.get("CATKIT_TEST_ROOT") or Path(__file__).parents[1])
helpers = {}
for name in ("blender_psx.py", "blender_views.py"):
    exec((ROOT / "scripts" / name).read_text(), helpers)


def glb_json(path):
    data = Path(path).read_bytes()
    length = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + length])


def sheet():
    """A 400 x 200 sheet: a red front figure and a blue back figure, each 80 x 160 px."""
    rows = np.full((200, 400, 4), (.6, .6, .6, 1), np.float32)
    rows[20:180, 40:120] = (1, 0, 0, 1)
    rows[20:180, 240:320] = (0, 0, 1, 1)
    rows[90:110, 70:90] = (.6, .6, .6, 1)  # a background-grey shadow inside the front figure
    image = bpy.data.images.new("Sheet", 400, 200)
    image.pixels.foreach_set(rows[::-1].ravel())
    return image


class ViewTests(unittest.TestCase):
    def setUp(self):
        for collection in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.images):
            for item in list(collection):
                collection.remove(item)
        self.work = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.work.cleanup()

    def box(self, name="Box", width=.8, depth=.4, height=1.6):
        """A box standing on z=0, built as a loft so it exercises the ring extents."""
        return helpers["catkit_loft"](name, [((0, 0, 0), width, depth), ((0, 0, height), width, depth)],
                                      sides=4, spin=45, caps=("flat", "flat"), axis="Z")

    def test_views_measure_the_drawings_in_metres(self):
        views = helpers["catkit_views"](sheet(), ("front", "back"), height=1.6)
        self.assertEqual(views["front"].box, (40, 20, 120, 180))
        self.assertEqual(views["back"].box, (240, 20, 320, 180))
        width, middle = views["front"].width(.8)
        self.assertAlmostEqual(width, .8, places=2)
        self.assertAlmostEqual(middle, 0, places=2)
        x, y = views["front"].pixel((.4, 0, 1.6))
        self.assertEqual((round(x), round(y)), (120, 20))
        # The back view looks from +Y, so the model's +X is on the drawing's left.
        self.assertEqual(round(views["back"].pixel((.4, 0, 0))[0]), 240)
        # The grey patch inside the figure is not background: it never touches the border.
        self.assertTrue(views["front"].sheet.mask[100, 80])
        self.assertFalse(views["front"].sheet.mask[100, 20])
        self.assertEqual(views["front"].color((0, 0, .6)), "#ff0000")
        self.assertEqual(views["back"].color((0, 0, .6)), "#0000ff")
        with self.assertRaises(ValueError):
            views["front"].mirrored()

    def test_loft_rings_have_the_given_extents_and_face_outward(self):
        box = self.box()
        size = box.dimensions
        self.assertAlmostEqual(size.x, .8, places=5)
        self.assertAlmostEqual(size.y, .4, places=5)
        self.assertEqual(sum(len(p.vertices) - 2 for p in box.data.polygons), 12)
        for polygon in box.data.polygons:
            outward = polygon.center - Vector((0, 0, .8))
            self.assertGreater(polygon.normal.dot(outward), 0, polygon.index)
        hexagon = helpers["catkit_loft"]("Hex", [((0, 0, 0), .3, .2), ((0, 0, 1), .3, .2)], sides=6, axis="Z")
        self.assertAlmostEqual(hexagon.dimensions.x, .3, places=5)
        self.assertAlmostEqual(hexagon.dimensions.y, .2, places=5)
        # Any ring has a flat face looking straight to the front, unless spun.
        for sides in (4, 5, 6, 8):
            ring = helpers["catkit_loft"](f"Ring {sides}", [((0, 0, 0), .3, .3), ((0, 0, 1), .3, .3)], sides=sides,
                                          caps=("open", "open"), axis="Z")
            self.assertTrue(any(p.normal.y < -.999 for p in ring.data.polygons), sides)
        diamond = helpers["catkit_loft"]("Diamond", [((0, 0, 0), .3, .3), ((0, 0, 1), .3, .3)], sides=4, spin=45,
                                         caps=("open", "open"), axis="Z")
        self.assertFalse(any(p.normal.y < -.99 for p in diamond.data.polygons))

    def test_panels_face_away_from_the_model(self):
        for y, rows in ((.1, [[(-.1, .1, 1), (.1, .1, 1)], [(-.1, .1, .5), (.1, .1, .5)]]),
                        (-.1, [[(.1, -.1, .5), (-.1, -.1, .5)], [(.1, -.1, 1), (-.1, -.1, 1)]])):
            panel = helpers["catkit_panel"](f"Panel {y}", rows)
            self.assertAlmostEqual(panel.data.polygons[0].normal.y, 1 if y > 0 else -1, places=5)

    def test_drop_hidden_removes_a_part_sealed_inside_another(self):
        outer = self.box("Outer")
        inner = self.box("Inner", .2, .1, .5)
        inner.location.z = .5
        bpy.context.view_layer.update()
        joined = helpers["catkit_join"]("Joined", [outer, inner])
        self.assertEqual(set(joined.vertex_groups.keys()), {"Outer", "Inner"})
        self.assertEqual(helpers["catkit_drop_hidden"](joined), 6)
        self.assertEqual(len(joined.data.polygons), 6)

    def test_projection_paints_each_face_from_the_view_that_sees_it(self):
        views = helpers["catkit_views"](sheet(), ("front", "back"), height=1.6)
        box = helpers["catkit_join"]("Box", [self.box()])
        scores = helpers["catkit_fit_check"](box, views, os.path.join(self.work.name, "fit.png"))
        self.assertGreater(scores["front"], .97)
        self.assertGreater(scores["back"], .97)
        self.assertTrue(os.path.exists(os.path.join(self.work.name, "fit.png")))
        helpers["catkit_atlas_uvs"](box)
        self.assertTrue(all(len(p.vertices) == 3 for p in box.data.polygons))
        # A palette the drawing never matches leaves the box to its fill, never the other colour.
        rejected = helpers["catkit_project_views"](box, views, size=64, palette={"Box": ["#00ff00"]})
        self.assertEqual(rejected.size[0], 64)
        atlas = helpers["catkit_project_views"](box, views, size=64, palette={"Box": ["#ff0000", "#0000ff"]})
        pixels = np.array(atlas.pixels[:]).reshape(64, 64, 4)
        uv = box.data.uv_layers.active.data
        for polygon in box.data.polygons:
            if abs(polygon.normal.y) < .9:
                continue
            middle = sum((uv[i].uv for i in polygon.loop_indices), Vector((0, 0))) / polygon.loop_total
            color = pixels[int(middle.y * 64), int(middle.x * 64), :3]
            expected = (1, 0, 0) if polygon.normal.y < 0 else (0, 0, 1)
            np.testing.assert_allclose(color, expected, atol=.05)
        box.data.materials.append(helpers["catkit_view_material"]("Painted", atlas))
        path = os.path.join(self.work.name, "box.glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=False)
        gltf = glb_json(path)
        self.assertIn("KHR_materials_unlit", gltf["materials"][0].get("extensions", {}))
        self.assertTrue(gltf["materials"][0].get("doubleSided"))
        self.assertNotEqual(gltf.get("samplers", [{}])[0].get("magFilter"), 9728)  # not NEAREST


if __name__ == "__main__":
    result = unittest.main(argv=[sys.argv[0]], exit=False).result
    sys.exit(not result.wasSuccessful())
