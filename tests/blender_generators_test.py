"""Run with blender --background --factory-startup --python tests/blender_generators_test.py.

Install the pinned extension first with scripts/install_blender_extra_mesh.py.
This test runs only in a separate headless Blender process.
"""

import importlib.util
import json
import os
from pathlib import Path
import struct
import tempfile
import unittest

import bpy
import bmesh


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
EXTRA_MESH_ROOT = (Path(os.environ.get("CATKIT_BLENDER_ADDONS_DIR") or
                        Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share") / "CatKit/blender-addons") /
                   "extra_mesh_objects-0.4.1")


class GeneratorTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        bpy.ops.mesh.primitive_cube_add(location=(80, 80, 80))
        self.foreign = bpy.context.object
        self.foreign.name = "Unrelated user object"
        self.scene = bpy.context.scene
        self.scene_objects = set(self.scene.objects)
        self.addons = set(bpy.context.preferences.addons.keys())

    def tearDown(self):
        bpy.data.objects.remove(self.foreign, do_unlink=True)
        self.work.cleanup()

    def test_curated_shapes_export_real_geometry_without_registering_addon(self):
        config = {
            "work": self.work.name,
            "extraMeshRoot": str(EXTRA_MESH_ROOT),
            "report": os.path.join(self.work.name, "report.json"),
            "output": os.path.join(self.work.name, "model.glb"),
            "source": os.path.join(self.work.name, "source.blend"),
            "code": '''
g = catkit_generators.gear("Drive gear", teeth=18, radius=.4,
                           thickness=.12, tooth_height=.05, location=(0, 0, 1))
b = catkit_generators.beam("Frame", profile="I", width=.3,
                           height=.4, length=2, wall=.04, location=(1, 0, 1))
r = catkit_generators.rounded_box("Rounded housing", size=(.8, .6, .5),
                                   radius=.08, segments=4, location=(-1, 0, 1))
gem = catkit_generators.gem("Crystal", radius=.3, table_radius=.16,
                             sides=10, location=(0, 1, 1))
assert {g, b, r, gem} <= set(catkit_scene.objects)
assert all(obj.type == "MESH" and len(obj.data.polygons) > 0 for obj in (g, b, r, gem))
extent = lambda obj, axis: max(v.co[axis] for v in obj.data.vertices) - min(v.co[axis] for v in obj.data.vertices)
assert all(abs(extent(r, axis) - expected) < 1e-5 for axis, expected in enumerate((.8, .6, .5)))
assert abs(extent(b, 1) - 2.0) < 1e-5
assert abs(extent(g, 2) - .12) < 1e-5
import bmesh
for obj in (g, b, r, gem):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    assert all(edge.is_manifold for edge in bm.edges), obj.name
    assert all(face.calc_area() > 1e-9 for face in bm.faces), obj.name
    assert bm.calc_volume(signed=True) > 0, obj.name
    bm.free()
''',
        }
        job.run_catkit_job(config)
        report = json.loads(Path(config["report"]).read_text())
        self.assertEqual(report["meshCount"], 4)
        self.assertTrue(all(item["triangles"] > 0 for item in report["objects"]))
        self.assertEqual({item["name"] for item in report["objects"]},
                         {"Drive gear", "Frame", "Rounded housing", "Crystal"})
        glb = Path(config["output"]).read_bytes()
        size = struct.unpack_from("<I", glb, 12)[0]
        document = json.loads(glb[20:20 + size])
        self.assertEqual(len(document["meshes"]), 4)
        self.assertEqual(bpy.context.scene, self.scene)
        self.assertEqual(bpy.context.object, self.foreign)
        self.assertEqual(set(bpy.context.preferences.addons.keys()), self.addons)
        self.assertEqual(set(self.scene.objects), self.scene_objects)

    def test_missing_extension_and_invalid_parameters_fail_clearly(self):
        generator = job.CatkitGenerators(self.scene, "/missing/extra-mesh")
        with self.assertRaisesRegex(ValueError, "teeth must be an integer"):
            generator.gear("Bad gear", teeth=3)
        with self.assertRaisesRegex(RuntimeError, "not installed for CatKit"):
            generator.gear("Valid gear")
        self.assertEqual(set(self.scene.objects), self.scene_objects)

    def test_pieces_of_a_few_millimetres_have_the_shape_of_large_ones(self):
        scene = bpy.data.scenes.new("Small parts test")
        try:
            generator = job.CatkitGenerators(scene, str(EXTRA_MESH_ROOT))
            counts = []
            for scale in (1, 0.004):
                made = [
                    generator.gem("Stone", radius=.5 * scale, table_radius=.3 * scale, crown_height=.2 * scale,
                                  pavilion_height=.4 * scale),
                    generator.rounded_box("Clasp", size=(scale, scale, scale), radius=.1 * scale),
                    generator.gear("Cog", radius=scale, thickness=.3 * scale, tooth_height=.2 * scale),
                    generator.beam("Link", width=scale, height=scale, length=2 * scale, wall=.1 * scale),
                ]
                counts.append([(len(obj.data.vertices), len(obj.data.polygons)) for obj in made])
            self.assertEqual(*counts)
        finally:
            for obj in list(scene.objects):
                bpy.data.meshes.remove(obj.data, do_unlink=True)
            bpy.data.scenes.remove(scene)

    def test_each_beam_profile_builds_a_mesh(self):
        scene = bpy.data.scenes.new("Beam profile test")
        try:
            generator = job.CatkitGenerators(scene, str(EXTRA_MESH_ROOT))
            for profile in ("BOX", "U", "L", "I", "T"):
                obj = generator.beam(profile, profile=profile, wall=0.04)
                self.assertGreater(len(obj.data.polygons), 0, profile)
                self.assertIn(obj.name, scene.objects)
                bm = bmesh.new()
                bm.from_mesh(obj.data)
                self.assertGreater(bm.calc_volume(signed=True), 0, profile)
                if profile == "BOX":
                    self.assertAlmostEqual(bm.calc_volume(signed=True), 0.0992, places=5)
                bm.free()
        finally:
            for obj in list(scene.objects):
                mesh = obj.data
                bpy.data.objects.remove(obj, do_unlink=True)
                bpy.data.meshes.remove(mesh, do_unlink=True)
            bpy.data.scenes.remove(scene)


if __name__ == "__main__":
    unittest.main(argv=[__file__])
