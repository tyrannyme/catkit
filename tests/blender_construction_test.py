"""Run with blender --background --factory-startup --python tests/blender_construction_test.py.

Uses an isolated headless Blender process, not the live MCP scene.
"""

import importlib.util
from pathlib import Path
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
exec((ROOT / "scripts/blender_outside.py").read_text(), job.__dict__)



def box(name, location, size):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return obj


class ContactHotspotTests(unittest.TestCase):
    def setUp(self):
        bpy.ops.wm.read_factory_settings(use_empty=True)

    def test_piercing_ranks_before_joints_and_cameras_stay_outside(self):
        # A closed house whose attic purlin pokes through the roof, beside
        # ordinary joints: fascia over the roof edge and a post seated in a base.
        for name, location, size in [
            ("Front wall", (0, -1.5, 1), (3, .15, 2)), ("Back wall", (0, 1.5, 1), (3, .15, 2)),
            ("Left wall", (-1.5, 0, 1), (.15, 3, 2)), ("Right wall", (1.5, 0, 1), (.15, 3, 2)),
            ("Roof slab", (0, 0, 2.05), (3.4, 3.4, .1)), ("Fascia", (0, -1.7, 2.05), (3.4, .12, .25)),
            ("Purlin", (0, .4, 2), (2.4, .15, .3)),
            ("Base", (5, 0, .1), (1, 1, .2)), ("Post", (5, 0, 1), (.15, .15, 2)),
            # Hidden inside the closed house: no camera can see it.
            ("Partition", (0, 0, 1), (.1, 2.8, 1.8)), ("Joist", (0, -.5, 1.2), (2.6, .15, .15)),
        ]:
            box(name, location, size)
        spots = job.catkit_contact_hotspots(bpy.context.scene)
        self.assertEqual(spots[0]["kind"], "crossing")
        self.assertEqual(spots[0]["parts"], ["Purlin", "Roof slab"])
        self.assertEqual({tuple(spot["parts"]) for spot in spots[1:]} & {("Fascia", "Roof slab")},
                         {("Fascia", "Roof slab")})
        self.assertTrue(all(spot["kind"] == "junction" for spot in spots[1:]))
        self.assertNotIn(["Post", "Base"], [spot["parts"] for spot in spots])
        self.assertNotIn(["Joist", "Partition"], [spot["parts"] for spot in spots])
        for spot in spots:
            x, y, z = spot["camera"]
            self.assertFalse(abs(x) < 1.5 and abs(y) < 1.5 and z < 2, spot)

    def test_wall_short_of_roof_is_a_gap_but_a_backed_slit_is_not(self):
        # The wall stops 7 cm under an overhanging roof. The window frame stops
        # 5 cm under a lintel board, but the wall closes that slit from behind.
        for name, location, size in [
            ("Wall", (0, 0, 1), (3, .15, 2)), ("Roof", (0, 0, 2.12), (3.6, 1.2, .1)),
            ("Window frame", (0, -.115, 1), (1, .08, .9)), ("Lintel board", (0, -.115, 1.7), (3, .08, .4)),
        ]:
            box(name, location, size)
        gaps = [spot for spot in job.catkit_contact_hotspots(bpy.context.scene) if spot["kind"] == "gap"]
        self.assertTrue(gaps)
        for spot in gaps:
            self.assertEqual(spot["parts"], ["Wall", "Roof"])
            self.assertAlmostEqual(spot["gap"], .07, places=3)
            self.assertAlmostEqual(spot["location"][2], 2.035, places=2)
            self.assertGreaterEqual(spot["camera"][2], 0)

    def test_trim_whose_ramp_restarts_at_a_joint_is_a_seam(self):
        # Two fascia boards meet end to end along the eave. With world gradients
        # the ramp runs on across the joint; ramps fixed to each board restart.
        palette = {"name": "Study", "colors": [
            {"name": "Oak", "color": "#AC824A", "shadow": "#503020", "highlight": "#EBD5A0"},
            {"name": "Canvas", "color": "#F1DEAF"},
        ]}
        box("Wall", (0, .2, 1), (4, .15, 2))
        for local in (False, True):
            atlas = job.catkit_make_palette(palette, scene=bpy.context.scene)
            job.catkit_assign_palette(bpy.data.objects["Wall"], atlas, "Canvas", gradient=False)
            for name, x in (("Left fascia", -1), ("Right fascia", 1)):
                board = bpy.data.objects.get(name) or box(name, (x, 0, 2), (2, .1, .3))
                job.catkit_assign_palette(board, atlas, "Oak", axis="X", local=local)
            job.catkit_resolve_palette_gradients(bpy.context.scene)
            seams = [spot for spot in job.catkit_contact_hotspots(bpy.context.scene) if spot["kind"] == "seam"]
            if local:
                self.assertEqual(sorted(seams[0]["parts"]), ["Left fascia", "Right fascia"])
                self.assertAlmostEqual(seams[0]["location"][0], 0, places=1)
            else:
                self.assertEqual(seams, [])

    def test_coincident_faces_are_an_overlap(self):
        # A darker post whose front face lies in the band's front face z-fights
        # there; a thinner post set back from both faces does not.
        box("Band", (0, 0, 2), (3, .2, .2))
        box("Flush post", (-1, 0, 1.5), (.2, .2, 1.2))
        box("Recessed post", (1, 0, 1.4), (.2, .1, 1.2))
        for obj, color in ((bpy.data.objects["Band"], (.6, .4, .2, 1)), (bpy.data.objects["Flush post"], (.3, .2, .1, 1)),
                           (bpy.data.objects["Recessed post"], (.3, .2, .1, 1))):
            material = bpy.data.materials.new(obj.name)
            material.diffuse_color = color
            obj.data.materials.append(material)
        overlaps = [spot for spot in job.catkit_contact_hotspots(bpy.context.scene) if spot["kind"] == "overlap"]
        self.assertTrue(overlaps)
        self.assertTrue(all("Flush post" in spot["parts"] for spot in overlaps), overlaps)

    def test_open_sleeve_with_a_hand_inside_is_an_opening(self):
        # A sleeve tube hanging open at its cuff, a hand floating inside it, and a
        # capped tube with nothing inside.
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=.08, depth=.4, location=(0, 0, 1),
                                            end_fill_type="NOTHING")
        bpy.context.object.name = "Sleeve"
        bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=6, radius=.05, location=(0, 0, .78))
        bpy.context.object.name = "Hand"
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=.08, depth=.4, location=(1, 0, 1))
        bpy.context.object.name = "Post"
        openings = [spot for spot in job.catkit_contact_hotspots(bpy.context.scene) if spot["kind"] == "opening"]
        self.assertTrue(openings)
        self.assertTrue(all(spot["parts"] == ["Sleeve", "Hand"] for spot in openings), openings)
        # The camera looks into the cuff from below it, outside the tube.
        x, y, z = openings[0]["camera"]
        self.assertLess(z, .8)

    def test_a_rim_buried_in_a_cap_is_no_opening_and_small_models_are_searched_alike(self):
        # A post 14 cm tall whose open top sits inside its cap: a camera there would see only the cap.
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=.004, depth=.14, location=(0, 0, .07),
                                            end_fill_type="NOTHING")
        bpy.context.object.name = "Post"
        box("Cap", (0, 0, .14), (.016, .016, .012))
        openings = [spot for spot in job.catkit_contact_hotspots(bpy.context.scene) if spot["kind"] == "opening"]
        self.assertEqual(openings, [])
        # A chimney rising through a tray shows up whatever the model measures.
        for size in (1, .05):
            bpy.ops.wm.read_factory_settings(use_empty=True)
            box("Tray", (0, 0, 0), (size, size, size * .04))
            box("Chimney", (0, 0, size * .1), (size * .1, size * .1, size * .4))
            spots = job.catkit_contact_hotspots(bpy.context.scene)
            self.assertEqual([(spot["kind"], spot["parts"]) for spot in spots], [("crossing", ["Chimney", "Tray"])], size)

    def test_crossing_bars_that_are_not_panels_are_ignored(self):
        box("Mullion", (0, 0, 1), (.06, .12, 1))
        box("Transom", (0, 0, 1), (.8, .12, .06))
        self.assertEqual(job.catkit_contact_hotspots(bpy.context.scene), [])


if __name__ == "__main__":
    unittest.main(argv=[__file__])
