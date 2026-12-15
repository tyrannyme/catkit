"""Run with blender --background --factory-startup --python tests/blender_polyhaven_test.py.

This test runs only in a separate headless Blender process. It builds a fake Poly Haven
cache, so it needs no network.
"""

import json
import os
from pathlib import Path
import struct
import tempfile
import unittest

import bpy
import numpy as np


ROOT = Path(os.environ.get("CATKIT_TEST_ROOT") or Path(__file__).parents[1])
helpers = {}
for name in ("blender_surfaces.py", "blender_polyhaven.py"):
    exec((ROOT / "scripts" / name).read_text(), helpers)


def glb_json(path):
    data = Path(path).read_bytes()
    length = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + length])


def write_image(path, color, size=8):
    image = bpy.data.images.new("fake", size, size, alpha=False)
    pixels = np.tile(np.array(list(color) + [1.0], dtype=np.float32), size * size)
    image.pixels.foreach_set(pixels)
    image.filepath_raw = str(path)
    image.file_format = "JPEG" if str(path).endswith(".jpg") else "PNG"
    image.save()
    bpy.data.images.remove(image)


class PolyHavenTests(unittest.TestCase):
    def setUp(self):
        for obj in list(bpy.data.objects):
            bpy.data.objects.remove(obj)
        self.work = tempfile.TemporaryDirectory()
        self.root = Path(self.work.name) / "cache"
        helpers["catkit_polyhaven_begin"](str(self.root))

    def tearDown(self):
        self.work.cleanup()

    def download(self, asset_id, maps, resolution="1k", normal_format="gl", size=(1.5, 1.5), pixels=8):
        folder = self.root / "textures" / asset_id / resolution
        folder.mkdir(parents=True)
        for key, name in maps.items():
            write_image(folder / name, (0.8, 0.2, 0.1) if key == "normal" else (0.5, 0.5, 0.5), pixels)
        (folder / "asset.json").write_text(json.dumps({
            "id": asset_id, "name": asset_id.title(), "type": "textures",
            "url": f"https://polyhaven.com/a/{asset_id}", "authors": ["Someone"],
            "license": "CC0-1.0", "resolution": resolution, "sizeMeters": list(size) if size else None,
            "maps": maps, "normalFormat": normal_format}))

    def cube(self, material):
        bpy.ops.mesh.primitive_cube_add(size=2)
        obj = bpy.context.object
        helpers["catkit_detail_uvs"](obj)
        obj.data.materials.append(material)
        return obj

    def export(self):
        path = Path(self.work.name) / "out.glb"
        bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB")
        return path

    def test_packed_material_exports_one_shared_orm_texture(self):
        self.download("planks", {"diffuse": "diffuse.jpg", "normal": "normal.jpg", "arm": "arm.jpg"})
        material = helpers["catkit_polyhaven_material"]("planks")
        self.cube(material)
        images = {image.name: image for image in bpy.data.images}
        self.assertEqual(images["planks diffuse"].colorspace_settings.name, "sRGB")
        self.assertEqual(images["planks normal"].colorspace_settings.name, "Non-Color")
        self.assertEqual(images["planks arm"].colorspace_settings.name, "Non-Color")
        self.assertTrue(all(image.packed_file for image in images.values() if image.name.startswith("planks")))
        document = glb_json(self.export())
        pbr = document["materials"][0]
        self.assertEqual(len(document["textures"]), 3)
        self.assertEqual(len(document["images"]), 3)
        self.assertTrue(all(image["mimeType"] == "image/jpeg" for image in document["images"]))
        self.assertEqual(pbr["pbrMetallicRoughness"]["metallicRoughnessTexture"]["index"],
                         pbr["occlusionTexture"]["index"])
        self.assertIn("normalTexture", pbr)
        # 1.5 m per repeat: the texture transform scales UVs in metres by 1/1.5.
        transform = pbr["pbrMetallicRoughness"]["baseColorTexture"]["extensions"]["KHR_texture_transform"]
        self.assertAlmostEqual(transform["scale"][0], 1 / 1.5, places=4)
        self.assertEqual(helpers["catkit_polyhaven_used"]()[0]["id"], "planks")
        self.assertEqual(helpers["catkit_polyhaven_used"]()[0]["license"], "CC0-1.0")

    def test_size_shrinks_the_maps_and_keeps_them_jpeg(self):
        self.download("planks", {"diffuse": "diffuse.jpg", "normal": "normal.jpg", "arm": "arm.jpg"},
                      pixels=256)
        material = helpers["catkit_polyhaven_material"]("planks", size=64)
        self.assertEqual(helpers["catkit_polyhaven_used"]()[0]["resolution"], "64px")
        self.assertIsNot(material, helpers["catkit_polyhaven_material"]("planks"))
        images = {image.name: image for image in bpy.data.images if image.name.startswith("planks")}
        shrunk = [image for image in images.values() if tuple(image.size) == (64, 64)]
        self.assertEqual(len(shrunk), 3)
        normal = next(image for image in shrunk if "normal" in image.name)
        texel = np.empty(len(normal.pixels), dtype=np.float32)
        normal.pixels.foreach_get(texel)
        vector = texel[:3] * 2 - 1
        self.assertAlmostEqual(float(np.linalg.norm(vector)), 1, places=2)
        self.cube(material)
        document = glb_json(self.export())
        self.assertTrue(all(image["mimeType"] == "image/jpeg" for image in document["images"]))
        self.assertEqual(helpers["catkit_polyhaven_used"]()[0]["resolution"], "1k")
        with self.assertRaisesRegex(ValueError, "64 to 4096"):
            helpers["catkit_polyhaven_material"]("planks", size=10)

    def test_tile_overrides_the_real_world_size_and_materials_are_reused(self):
        self.download("planks", {"diffuse": "diffuse.jpg", "normal": "normal.jpg", "arm": "arm.jpg"})
        material = helpers["catkit_polyhaven_material"]("planks", tile=4)
        self.assertIs(material, helpers["catkit_polyhaven_material"]("planks", tile=4))
        self.assertIsNot(material, helpers["catkit_polyhaven_material"]("planks", tile=2))
        self.cube(material)
        transform = glb_json(self.export())["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"][
            "extensions"]["KHR_texture_transform"]
        self.assertAlmostEqual(transform["scale"][0], 0.25, places=4)

    def test_separate_maps_and_a_directx_normal_map(self):
        self.download("floor", {"diffuse": "diffuse.png", "normal": "normal.png", "rough": "rough.png",
                                "ao": "ao.png"}, normal_format="dx", size=None)
        with self.assertRaisesRegex(ValueError, "tile="):
            helpers["catkit_polyhaven_material"]("floor")
        material = helpers["catkit_polyhaven_material"]("floor", tile=1)
        normal = bpy.data.images["floor normal"]
        # The fake normal map's green was 0.2: flipped, 0.8 (stored in sRGB bytes, so compare loosely).
        self.assertGreater(normal.pixels[1], 0.7)
        self.cube(material)
        document = glb_json(self.export())
        pbr = document["materials"][0]
        # A tile of 1 m has a transform too: the pack rules know a tiling surface by it.
        self.assertIn("KHR_texture_transform", pbr["pbrMetallicRoughness"]["baseColorTexture"]["extensions"])
        self.assertIn("occlusionTexture", pbr)
        self.assertIn("metallicRoughnessTexture", pbr["pbrMetallicRoughness"])
        self.assertIn("normalTexture", pbr)

    def test_missing_downloads_say_how_to_get_them(self):
        with self.assertRaisesRegex(ValueError, "polyhaven_download"):
            helpers["catkit_polyhaven_material"]("nothing_here")
        self.download("planks", {"diffuse": "diffuse.jpg", "normal": "normal.jpg", "arm": "arm.jpg"})
        with self.assertRaisesRegex(ValueError, "downloaded at 1k, not 2k"):
            helpers["catkit_polyhaven_material"]("planks", resolution="2k")
        with self.assertRaisesRegex(ValueError, "between"):
            helpers["catkit_polyhaven_material"]("planks", tile=0)
        self.download("planks", {"diffuse": "diffuse.jpg", "normal": "normal.jpg", "arm": "arm.jpg"},
                      resolution="2k")
        with self.assertRaisesRegex(ValueError, "downloaded at 1k, 2k; pass resolution="):
            helpers["catkit_polyhaven_material"]("planks")

    def test_a_new_job_forgets_the_last_jobs_uses(self):
        self.download("planks", {"diffuse": "diffuse.jpg", "normal": "normal.jpg", "arm": "arm.jpg"})
        helpers["catkit_polyhaven_material"]("planks")
        helpers["catkit_polyhaven_begin"](str(self.root))
        self.assertEqual(helpers["catkit_polyhaven_used"](), [])


if __name__ == "__main__":
    import sys
    result = unittest.main(argv=[sys.argv[0]], exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
