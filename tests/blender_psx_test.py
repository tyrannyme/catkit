"""Run with blender --background --factory-startup --python tests/blender_psx_test.py.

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


ROOT = Path(os.environ.get("CATKIT_TEST_ROOT") or Path(__file__).parents[1])
helpers = {}
exec((ROOT / "scripts/blender_psx.py").read_text(), helpers)
Canvas = helpers["CatkitPixelCanvas"]


def glb_json(path):
    data = Path(path).read_bytes()
    length = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + length])


def pixels(image):
    """Image pixels as rows top-down, like the canvas."""
    width, height = image.size
    return np.array(image.pixels[:]).reshape(height, width, 4)[::-1]


class PsxTests(unittest.TestCase):
    def setUp(self):
        for collection in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.images):
            for item in list(collection):
                collection.remove(item)
        self.work = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.work.cleanup()

    def cube(self, size=1.0, location=(0, 0, .5)):
        bpy.ops.mesh.primitive_cube_add(size=size, location=location)
        return bpy.context.object

    def export(self):
        path = os.path.join(self.work.name, "psx.glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=False)
        return glb_json(path)

    def test_sizes_are_ps1_texture_pages(self):
        with self.assertRaisesRegex(ValueError, "256"):
            Canvas(512)
        with self.assertRaisesRegex(ValueError, "256"):
            Canvas(100)

    def test_texture_reduces_colours_and_dithers_gradients(self):
        canvas = Canvas(64).gradient(0, 0, 64, 64, "#000000", "#ffffff").noise(.2, seed=3)
        image = canvas.texture("Ramp", colors=8)
        rgb = pixels(image)[..., :3]
        self.assertLessEqual(len(np.unique(rgb.reshape(-1, 3).round(3), axis=0)), 8)
        self.assertEqual(image.packed_file is not None, True)
        # Dithered: a row in the middle mixes neighbouring palette steps.
        middle = rgb[32].round(3)
        self.assertGreater(len(np.unique(middle, axis=0)), 1)
        flat = Canvas(16).texture("Flat", colors=16, dither=True)
        self.assertEqual(len(np.unique(pixels(flat)[..., :3].reshape(-1, 3).round(3), axis=0)), 1)

    def test_drawing_is_top_left_and_text_uses_the_pixel_font(self):
        canvas = Canvas(16, background="#000000").rect(0, 0, 2, 1, "#ff0000").text(4, 4, "1", "#ffffff")
        rgb = pixels(canvas.texture("T", dither=False))[..., :3]
        self.assertEqual(rgb[0, 0].round(2).tolist(), [1, 0, 0])
        self.assertEqual(rgb[15, 0].round(2).tolist(), [0, 0, 0])
        # "1" is .#.,##.,.#.,.#.,###: its top row lights only the middle column.
        self.assertEqual([rgb[4, 4 + i].max() > .5 for i in range(3)], [False, True, False])
        self.assertTrue(all(rgb[8, 4 + i].max() > .5 for i in range(3)))
        with self.assertRaisesRegex(ValueError, "no"):
            Canvas(16).text(0, 0, "é", "#ffffff")

    def test_text_survives_grime_and_shapes_painted_after_it(self):
        canvas = Canvas(16, background="#202020").text(0, 0, "NO", "#ffffff")
        letters = canvas.locked.copy()
        canvas.grime(amount=1, seed=2).rect(0, 0, 16, 16, "#ff0000").ellipse(4, 4, 6, 6, "#00ff00")
        rgb = pixels(canvas.texture("Label", colors=4))[..., :3]
        self.assertTrue((rgb[letters] > .99).all())
        self.assertTrue((rgb[~letters][:, 0] > .5).any())  # the rest was painted over
        canvas.fill("#000000")
        self.assertFalse(canvas.locked.any())

    def test_text_is_measured_so_labels_fit_their_blocks(self):
        self.assertEqual(Canvas.text_size("NO SMOKING"), (39, 5))
        self.assertEqual(Canvas.text_size("NO\nSMOKING", scale=2), (54, 22))
        with self.assertRaisesRegex(ValueError, "39 px wide.*block is 30"):
            Canvas(64).text(0, 0, "NO SMOKING", "#ffffff", width=30)
        with self.assertRaisesRegex(ValueError, "runs off"):
            Canvas(32).text(10, 0, "NO SMOKING", "#ffffff")
        with self.assertRaisesRegex(ValueError, "11 px tall.*block is 8"):
            Canvas(32).text(0, 0, "NO\nGO", "#ffffff", height=8)
        with self.assertRaisesRegex(ValueError, "cover text written earlier"):
            Canvas(64).text(0, 0, "SALE", "#ffffff").text(8, 2, "12.40", "#ffffff", scale=2)
        Canvas(64).text(0, 0, "SALE", "#ffffff").unlock(0, 0, 16, 5).text(0, 0, "12.40", "#ffffff")
        # Centred in a 15-pixel block, "1" (3 wide) starts 6 pixels in.
        rgb = pixels(Canvas(16, background="#000000").text(0, 0, "1", "#ffffff", width=15, align="center")
                     .texture("C", dither=False))[..., :3]
        self.assertTrue(rgb[0, 7].max() > .5)
        self.assertFalse(rgb[0, 6].max() > .5)

    def test_material_is_point_sampled_without_sheen(self):
        image = Canvas(32).noise(.3).texture("Metal", colors=16)
        cube = self.cube()
        cube.data.materials.append(helpers["catkit_psx_material"]("Metal", image))
        helpers["catkit_psx_uvs"](cube, image, texels_per_meter=32)
        document = self.export()
        self.assertEqual(document["samplers"][0]["magFilter"], 9728)
        material = document["materials"][0]
        self.assertNotIn("alphaMode", material)
        self.assertNotIn("normalTexture", material)
        self.assertEqual(material["pbrMetallicRoughness"].get("roughnessFactor", 1), 1)

    def test_cut_pixels_export_as_a_mask(self):
        image = Canvas(16, background="#808080").cut(0, 0, 8, 16).texture("Grille")
        cube = self.cube()
        material = helpers["catkit_psx_material"]("Grille", image)
        cube.data.materials.append(material)
        self.assertFalse(material.use_backface_culling)
        self.assertEqual(self.export()["materials"][0]["alphaMode"], "MASK")
        rgba = pixels(image)
        self.assertEqual(rgba[0, 0, 3], 0)
        self.assertEqual(rgba[0, 15, 3], 1)

    def test_baked_shade_exports_as_vertex_colours_and_unlit_as_unlit(self):
        image = Canvas(16, background="#ffffff").texture("White")
        floor = self.cube(size=2, location=(0, 0, -1))
        box = self.cube(size=.5, location=(0, 0, .25))
        material = helpers["catkit_psx_material"]("Lit", image, vertex_colors=True, unlit=True)
        for obj in (floor, box):
            obj.data.materials.append(material)
            helpers["catkit_psx_uvs"](obj, image)
        helpers["catkit_psx_shade"]([floor, box])
        shade = floor.data.color_attributes["CatKitShade"]
        values = [sum(item.color_srgb[:3]) for item in shade.data]
        # Floor corners crowded by the box are darker than its open corners.
        self.assertLess(min(values), max(values) - .1)
        document = self.export()
        self.assertIn("KHR_materials_unlit", document["materials"][0].get("extensions", {}))
        self.assertTrue(any("COLOR_0" in p["attributes"] for m in document["meshes"] for p in m["primitives"]))

    def test_uvs_keep_one_texel_density_snapped_to_texels(self):
        image = Canvas(64).texture("Planks")
        cube = self.cube(size=1)
        helpers["catkit_psx_uvs"](cube, image, texels_per_meter=32)
        uv = cube.data.uv_layers["UVMap"]
        us = sorted({round(loop.uv[0] * 64, 4) for loop in uv.data})
        self.assertTrue(all(abs(u - round(u)) < 1e-4 for u in us), us)
        self.assertAlmostEqual(max(us) - min(us), 32, places=3)  # 1 m at 32 texels per metre

    def test_fit_uvs_fill_a_canvas_block(self):
        canvas = Canvas(64)
        cube = self.cube()
        front = [p.index for p in cube.data.polygons if p.normal.y < -.5]
        helpers["catkit_psx_fit_uvs"](cube, canvas.uv_rect(0, 0, 32, 16), axis="-Y", faces=front)
        uv = cube.data.uv_layers["UVMap"]
        coords = [tuple(uv.data[i].uv) for i in cube.data.polygons[front[0]].loop_indices]
        self.assertAlmostEqual(min(c[0] for c in coords), 0)
        self.assertAlmostEqual(max(c[0] for c in coords), .5)
        self.assertAlmostEqual(min(c[1] for c in coords), .75)
        self.assertAlmostEqual(max(c[1] for c in coords), 1)


if __name__ == "__main__":
    result = unittest.main(argv=[sys.argv[0]], exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
