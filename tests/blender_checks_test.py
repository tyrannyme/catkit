"""Run with blender --background --factory-startup --python tests/blender_checks_test.py.

Uses an isolated headless Blender process, not the live MCP scene.
"""

import importlib.util
from itertools import product
import json
import math
from pathlib import Path
import tempfile
import unittest

import bpy
from mathutils import Euler, Matrix, Vector


ROOT = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("blender_job", ROOT / "scripts/blender_job.py")
job = importlib.util.module_from_spec(spec)
spec.loader.exec_module(job)
exec((ROOT / "scripts/blender_construction.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_voxels.py").read_text(), job.__dict__)
exec((ROOT / "scripts/blender_outside.py").read_text(), job.__dict__)
cards = {}
for helper in ("blender_surfaces.py", "blender_shapes.py", "blender_cards.py"):
    exec((ROOT / "scripts" / helper).read_text(), cards)


def box(name, location, size, material=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if material:
        obj.data.materials.append(material)
    return obj


def material(name, culled=False):
    made = bpy.data.materials.new(name)
    made.use_backface_culling = culled
    return made


def facts():
    """Run the inspection script's checks view as a CatKit job would."""
    with tempfile.TemporaryDirectory() as work:
        namespace = {"bpy": bpy, "catkit_scene": bpy.context.scene, "catkit_view": "checks",
                     "catkit_output_dir": work, "catkit_contact_hotspots": job.catkit_contact_hotspots}
        exec((ROOT / "scripts/blender_inspect.py").read_text(), namespace)
        return json.loads((Path(work) / "checks.json").read_text())


class CheckFactTests(unittest.TestCase):
    def setUp(self):
        bpy.ops.wm.read_factory_settings(use_empty=True)

    def test_sound_model_has_no_findings(self):
        wood = material("Wood")
        box("Body", (0, 0, .25), (1, .6, .5), wood)
        box("Lid", (0, 0, .55), (1, .6, .1), wood)
        box("Hinge", (0, .31, .5), (.1, .02, .1), wood)
        found = facts()
        self.assertEqual(found["floating"], [])
        self.assertEqual(found["overlaps"], [])
        self.assertEqual(found["inverted"], [])
        self.assertEqual(found["bounds"]["min"][2], 0)
        touching = {tuple(pair["parts"]) for pair in found["pairs"] if pair["distance"] <= found["touch"]}
        self.assertIn(("Body", "Lid"), touching)
        self.assertIn(("Body", "Hinge"), touching)

    def test_floating_lid_z_fighting_label_and_inside_out_box(self):
        box("Body", (0, 0, .25), (1, .6, .5), material("Wood"))
        # Three centimetres above the body: visibly floating.
        box("Lid", (0, 0, .58), (1, .6, .1), material("Wood"))
        # A label whose front lies exactly in the body's front face.
        bpy.ops.mesh.primitive_plane_add(size=.3, location=(0, -.3, .25), rotation=(1.5708, 0, 0))
        label = bpy.context.object
        label.name = "Label"
        label.data.materials.append(material("Paper"))
        bpy.ops.object.transform_apply(rotation=True)
        if label.data.polygons[0].normal.y > 0:
            label.data.flip_normals()
        crate = box("Crate", (2, 0, .2), (.4, .4, .4), material("Crate", culled=True))
        crate.data.flip_normals()
        found = facts()
        self.assertEqual([item["parts"] for item in found["floating"]], [["Lid"]])
        self.assertAlmostEqual(found["floating"][0]["gap"], .03, places=3)
        self.assertEqual([item["parts"] for item in found["overlaps"]], [["Body", "Label"]])
        self.assertEqual([(item["name"], item["faces"], item["inverted"], item["doubleSided"])
                          for item in found["inverted"]], [("Crate", 6, 6, False)])
        # Each says where: halfway up the gap, on the label, on a face of the crate.
        self.assertEqual(found["floating"][0]["nearest"], "Body")
        self.assertAlmostEqual(found["floating"][0]["at"][2], .515, places=3)
        self.assertEqual([round(value, 2) for value in found["overlaps"][0]["places"][0]["at"]], [0, -.3, .25])
        self.assertTrue(1.8 <= found["inverted"][0]["at"][0] <= 2.2, found["inverted"])
        lid = next(item for item in found["objects"] if item["name"] == "Lid")
        self.assertEqual(lid["triangles"], 12)

    def test_shells_touching_at_one_corner_have_independent_winding(self):
        wood = material("Wood", culled=True)
        stand = box("Stand", (0, 0, .5), (1, 1, 1), wood)
        cap = box("Cap", (.6, .6, 1.1), (.2, .2, .2), wood)
        cap.data.flip_normals()
        stand.select_set(True)
        bpy.context.view_layer.objects.active = stand
        bpy.ops.object.join()
        stand.scale.x = -1
        (item,) = facts()["inverted"]
        self.assertEqual((item["name"], item["faces"], item["inverted"]), ("Stand", 6, 6))
        self.assertLessEqual(item["at"][0], -.5)

    def test_open_sheet_reports_only_inconsistent_winding(self):
        mesh = bpy.data.meshes.new("Fold")
        mesh.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)], [], [(0, 1, 2), (2, 0, 3)])
        mesh.materials.append(material("Paper", culled=True))
        bpy.context.scene.collection.objects.link(bpy.data.objects.new("Fold", mesh))
        (item,) = facts()["inverted"]
        self.assertTrue(item["open"])
        mesh.polygons[1].flip()
        mesh.update()
        self.assertEqual(facts()["inverted"], [])

    def test_only_the_material_of_the_flipped_face_matters(self):
        cube = box("Cube", (0, 0, .5), (1, 1, 1), material("Paint", culled=True))
        cube.data.materials.append(material("Lining"))
        cube.data.polygons[0].material_index = 1
        cube.data.polygons[0].flip()
        (item,) = facts()["inverted"]
        self.assertTrue(item["doubleSided"])

    def test_a_loose_piece_inside_a_part_is_named_by_itself(self):
        # A signal arm of 16 cm with a glass that touches nothing: the arm itself is held.
        mast = box("Mast", (0, 0, .08), (.008, .008, .16), material("Wood"))
        red, green = material("Red"), material("Green glass")
        pieces = [box("Arm", (.03, -.006, .13), (.06, .004, .012), red),
                  box("Glass", (-.013, 0, .13), (.01, .004, .01), green)]
        for piece in pieces:
            piece.select_set(True)
        mast.select_set(False)
        bpy.context.view_layer.objects.active = pieces[0]
        bpy.ops.object.join()
        (found,) = facts()["floating"]
        self.assertEqual((found["parts"], found["nearest"]), (["Arm"], "Mast"))
        self.assertEqual(found["loose"], {"pieces": 1, "centre": [-.013, 0, .13], "material": "Green glass"})
        # A whole object that floats is named as it is.
        bpy.ops.wm.read_factory_settings(use_empty=True)
        box("Body", (0, 0, .25), (1, .6, .5))
        box("Lid", (0, 0, .58), (1, .6, .1))
        self.assertNotIn("loose", facts()["floating"][0])

    def test_coincident_faces_are_found_at_any_size_on_every_side(self):
        # A stake that ends level with the side of the board it goes through, as on a toy wagon.
        for length in (.09, 3):
            for axis in range(3):
                for sign in (1, -1):
                    with self.subTest(length=length, axis=axis, sign=sign):
                        bpy.ops.wm.read_factory_settings(use_empty=True)
                        size, place, reach = [length] * 3, [0] * 3, [length * .1] * 3
                        size[axis] = length * .1
                        place[axis], reach[axis] = -sign * length * .15, length * .4
                        box("Bed", (0, 0, 0), size, material("Beech"))
                        box("Stake", place, reach, material("Red"))
                        found = facts()["overlaps"]
                        self.assertEqual([item["parts"] for item in found], [["Bed", "Stake"]])
                        self.assertAlmostEqual(found[0]["places"][0]["at"][axis], sign * length * .05, delta=length * 1e-3)

    def test_matching_paint_can_hide_a_coplanar_patch_but_a_shared_edge_is_safe(self):
        paint = material("Blue")
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=.5, depth=.16)
        disk = bpy.context.object
        disk.data.materials.append(paint)
        tab = box("Tab", (.52, 0, 0), (.18, .12, .16), paint)
        (overlap,) = facts()["overlaps"]
        self.assertTrue(overlap["sameColor"])
        self.assertAlmostEqual(abs(overlap["places"][0]["at"][2]), .08)
        tab.location.x = .59
        self.assertEqual(facts()["overlaps"], [])
        bpy.ops.wm.read_factory_settings(use_empty=True)
        box("Left", (-.5, 0, 0), (1, 1, 1))
        box("Right", (.5, 0, 0), (1, 1, 1))
        self.assertEqual(facts()["overlaps"], [])

    def test_faces_in_one_plane_that_only_touch_are_not_coincident(self):
        # Two blocks side by side on one axis, level on another: beside each other along a whole
        # edge, along part of one, and at a corner.
        beside = {"whole edge": ((1, 0), (1, 1)), "part of an edge": ((.8, .15), (.6, .5)),
                  "end of an edge": ((.8, .9), (.6, .8)), "corner": ((1, 1), (1, 1))}
        for (touching, (place, reach)), axis, sign in product(beside.items(), range(3), (1, -1)):
            bpy.ops.wm.read_factory_settings(use_empty=True)
            across, along = (axis + 1) % 3, (axis + 2) % 3
            where, size = [0] * 3, [.5] * 3
            where[across], where[along] = sign * place[0], place[1]
            size[across], size[along] = reach
            stone, brick = material("Stone"), material("Brick")
            wall = box("Wall", (0, 0, 0), [.5 if k == axis else 1 for k in range(3)], stone)
            block = box("Block", where, size, brick)
            for turn, length, paint in product((Euler((0, 0, 0)), Euler((.4, .7, 1.1))), (.04, 1, 30), (stone, brick)):
                with self.subTest(touching=touching, side=sign * (axis + 1), turn=turn[:], length=length, paint=paint.name):
                    turned = Matrix.LocRotScale(None, turn, (length,) * 3)
                    wall.matrix_world = turned
                    block.matrix_world = turned @ Matrix.Translation(where)
                    block.data.materials[0] = paint
                    bpy.context.view_layer.update()
                    parts = job._construction_parts(bpy.context.scene)
                    self.assertEqual(job._overlaps(parts, job._Scene(parts), length, matching_paint=True), {})

    def test_a_keystone_that_fills_a_notch_is_not_coincident(self):
        def slab(name, outline):
            mesh = bpy.data.meshes.new(name)
            mesh.from_pydata([(x, 0, z) for x, z in outline], [], [range(len(outline))])
            mesh.materials.append(material(name))
            bpy.context.scene.collection.objects.link(bpy.data.objects.new(name, mesh))

        # One face with a notch in it: triangles fanned from a corner would cross the notch.
        slab("Wall", [(0, 0), (3, 0), (3, 2), (2, 2), (1.7, 1), (1.3, 1), (1, 2), (0, 2)])
        slab("Keystone", [(1.3, 1), (1.7, 1), (2, 2), (1, 2)])
        self.assertEqual(facts()["overlaps"], [])

    def test_a_face_of_no_width_beside_another_part_is_checked(self):
        for name, corners in (("triangle", [(-.4, 0, .5), (0, 0, .5), (.4, 0, .5)]),
                              ("quad", [(-.4, 0, .5), (-.1, 0, .5), (.1, 0, .5), (.4, 0, .5)]),
                              ("point", [(0, 0, .5)] * 3)):
            with self.subTest(name=name):
                bpy.ops.wm.read_factory_settings(use_empty=True)
                box("Block", (0, 0, 0), (1, 1, 1), material("Stone"))
                mesh = bpy.data.meshes.new("Sliver")
                mesh.from_pydata(corners, [], [range(len(corners))])
                mesh.materials.append(material("Brick"))
                bpy.context.scene.collection.objects.link(bpy.data.objects.new("Sliver", mesh))
                self.assertEqual(facts()["overlaps"], [])

    def test_a_millimetre_of_overlap_is_found(self):
        # Blocks of 30 cm on a wall of 60, level in front: a corner or a strip 1 mm over its edge.
        for name, where in (("corner", (.449, .449)), ("strip", (.449, 0))):
            for turn in (Euler((0, 0, 0)), Euler((.4, .7, 1.1))):
                with self.subTest(name=name, turn=turn[:]):
                    bpy.ops.wm.read_factory_settings(use_empty=True)
                    box("Wall", (0, 0, 0), (.6, .1, .6), material("Stone"))
                    box("Block", (where[0], .1, where[1]), (.3, .3, .3), material("Brick"))
                    for obj in bpy.data.objects:
                        obj.matrix_world = turn.to_matrix().to_4x4() @ obj.matrix_world
                    bpy.context.view_layer.update()
                    (found,) = facts()["overlaps"]
                    self.assertEqual(found["parts"], ["Block", "Wall"])

    def test_faces_that_cross_at_a_small_angle_are_not_coincident(self):
        def panel(angle, size=1):
            bpy.ops.wm.read_factory_settings(use_empty=True)
            box("Wall", (0, .1, 1), (2, .2, 2), material("Plaster"))
            bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, 1), rotation=(math.radians(90), 0, math.radians(angle)))
            bpy.context.object.name = "Panel"
            bpy.context.object.data.materials.append(material("Paint"))
            bpy.context.view_layer.update()
            return facts()["overlaps"]

        # They flicker within a pixel or two of the line where they meet, and nowhere else.
        self.assertEqual(panel(1), [])
        self.assertEqual(panel(2, .3), [])
        # Nearly in one plane, the strip is wide. A small panel ends before the two part.
        for angle, size in ((0, 1), (.1, 1), (.3, 1), (1, .03)):
            with self.subTest(angle=angle, size=size):
                (found,) = panel(angle, size)
                place = found["places"][0]
                self.assertAlmostEqual(place["angle"], angle, delta=.01)
                self.assertLess(place["distance"], 1e-3)
                self.assertEqual([name for name, _ in place["faces"]], ["Panel", "Wall"])
                # The faces it names hold the place it gives.
                for name, index in place["faces"]:
                    obj = bpy.data.objects[name]
                    face = obj.data.polygons[index]
                    away = (obj.matrix_world.inverted() @ Vector(place["at"]) - face.center).dot(face.normal)
                    self.assertLess(abs(away), 1e-3)

    def test_two_tubes_of_one_radius_are_coincident_all_round(self):
        for name, sides, depth in (("Pipe", 32, 1), ("Sleeve", 24, .5)):
            bpy.ops.mesh.primitive_cylinder_add(vertices=sides, radius=.5, depth=depth, location=(0, 0, .5))
            bpy.context.object.name = name
            bpy.context.object.data.materials.append(material(name))
        (found,) = facts()["overlaps"]
        self.assertGreater(found["samples"], 100)

    def test_the_space_beside_a_swept_fin_a_leaf_or_a_limb_is_no_slit(self):
        def sheet(name, corners, thickness):
            mesh = bpy.data.meshes.new(name)
            mesh.from_pydata(corners, [], [range(len(corners))])
            obj = bpy.data.objects.new(name, mesh)
            bpy.context.scene.collection.objects.link(obj)
            solid = obj.modifiers.new("Solid", "SOLIDIFY")
            solid.thickness, solid.offset = thickness, 0

        # A fin that joins the body along its root and hangs beside it below that.
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=.2, depth=1.6, location=(0, 0, 1))
        sheet("Fin", [(.19, 0, .9), (.19, 0, .5), (.48, 0, 0), (.48, 0, .3)], .03)
        self.assertEqual(facts()["gaps"], [])
        # An arm held up, its flat end in a round hand.
        bpy.ops.wm.read_factory_settings(use_empty=True)
        box("Body", (0, 0, .7), (.3, .46, 1.4))
        bpy.ops.mesh.primitive_cylinder_add(vertices=10, radius=.1, depth=.6, location=(0, .25, 1.6))
        bpy.context.object.name = "Arm"
        bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=.1, location=(0, .25, 1.96))
        bpy.context.object.name = "Hand"
        self.assertEqual(facts()["gaps"], [])
        # A post that stops short of the slab it should carry is still found.
        bpy.ops.wm.read_factory_settings(use_empty=True)
        box("Back", (0, 1.4, 1), (3, .15, 2))
        box("Slab", (0, 0, 2.05), (3, 3, .1))
        box("Post", (-1.3, -1.3, .97), (.4, .4, 1.94))
        self.assertEqual([gap["parts"] for gap in facts()["gaps"]], [["Post", "Slab"]])

    def test_deep_backing_closes_a_channel_between_thin_panels(self):
        box("Frame", (-.45, 0, 1), (.85, .04, 2))
        box("Edge", (.21, 0, 1), (.37, .04, 2))
        (gap,) = facts()["gaps"]
        self.assertAlmostEqual(gap["width"], .05, places=3)
        box("Backing", (0, .24, 1), (1.8, .04, 2))
        self.assertEqual(facts()["gaps"], [])

    def test_a_small_coincident_face_on_a_long_one_is_found(self):
        # The end of a stake, between the points a long board's own face is sampled at.
        for names in (("Bed", "Stake"), ("Plank", "Leg")):
            with self.subTest(names=names):
                bpy.ops.wm.read_factory_settings(use_empty=True)
                box(names[0], (0, 0, .018), (.034, .08, .008), material("Beech"))
                box(names[1], (.0149, .0301, .031), (.0035, .0035, .034), material("Green"))
                (found,) = facts()["overlaps"]
                self.assertEqual(sorted(found["parts"]), sorted(names))
                self.assertGreaterEqual(found["samples"], 3)
                self.assertAlmostEqual(found["places"][0]["at"][2], .014, delta=1e-4)

    def test_a_board_flat_against_its_posts_is_held(self):
        # Every corner of each is far from the other: only the middles of their faces meet.
        for x in (-.55, .55):
            box(f"Post {x}", (x, 0, 1.05), (.06, .06, 2.1), material("Frame"))
        board = box("Board", (0, -.055, 1.8), (1.4, .05, .5), material("Board"))
        self.assertEqual(facts()["floating"], [])
        # Two centimetres in front of them it does float.
        board.location.y -= .02
        found = facts()["floating"]
        self.assertEqual([item["parts"] for item in found], [["Board"]])

    def test_cards_are_one_mass_that_still_floats_and_z_fights(self):
        leaves = cards["catkit_paint_image"]("Leaves", [{"ellipse": (.5, .5, .35, .3), "color": "#3f7a2e"}], 64, None)
        leaf = cards["catkit_cutout_material"]("Leaves", leaves)
        box("Trunk", (0, 0, .75), (.15, .15, 1.5), material("Bark"))
        # Forty crossing cards round the trunk's top: one part resting on it, no gaps or rims.
        cards["catkit_card_canopy"]("Crown", leaf, (0, 0, 1.6), (.6, .6, .45), 40, .4)
        cards["catkit_card_tuft"]("Grass", leaf, .3, .25, count=5, at=(.6, 0, 0))
        found = facts()
        names = [part["name"] for part in job._construction_parts(bpy.context.scene)]
        self.assertEqual(sorted(names), ["Crown", "Grass", "Trunk"])
        self.assertEqual(found["floating"], [])
        self.assertEqual(found["gaps"], [])
        self.assertEqual(found["nonManifold"], [])
        self.assertEqual(found["inverted"], [])
        self.assertEqual(found["overlaps"], [])
        # Lifted off the trunk, the crown floats as a whole.
        bpy.data.objects["Crown"].location.z = 1.2
        self.assertEqual([item["parts"] for item in facts()["floating"]], [["Crown"]])

    def test_a_cutout_that_is_not_a_card_material_is_checked_as_any_other(self):
        # catkit_psx_material cuts out, double-sided, as soon as its atlas has a hole, and a
        # face patch cuts out too. Their open pieces are not cards: each stays its own part.
        holed = bpy.data.materials.new("PSX atlas")
        holed.use_nodes = True
        value = holed.node_tree.nodes.new("ShaderNodeValue")
        holed.node_tree.links.new(value.outputs[0], holed.node_tree.nodes["Principled BSDF"].inputs["Alpha"])
        holed.use_backface_culling = False
        mesh = bpy.data.meshes.new("Panels")
        mesh.from_pydata([(0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1), (3, 0, 0), (4, 0, 0), (4, 0, 1), (3, 0, 1)],
                         [], [(0, 1, 2, 3), (4, 5, 6, 7)])
        mesh.materials.append(holed)
        bpy.context.scene.collection.objects.link(bpy.data.objects.new("Panels", mesh))
        parts = job._construction_parts(bpy.context.scene)
        self.assertEqual(len(parts), 2)
        self.assertFalse(any(part["card"] for part in parts))

    def test_ivy_laid_in_a_wall_z_fights(self):
        leaves = cards["catkit_paint_image"]("Leaves", [{"ellipse": (.5, .5, .35, .45), "color": "#3f7a2e"}], 64, None)
        leaf = cards["catkit_cutout_material"]("Leaves", leaves)
        box("Wall", (0, .1, .5), (1, .2, 1), material("Stone"))
        cards["catkit_card_strip"]("Ivy", leaf, [(-.2, 0, .05), (0, 0, .5), (.2, 0, .95)], .3)
        self.assertEqual([item["parts"] for item in facts()["overlaps"]], [["Ivy", "Wall"]])
        # A few millimetres off the wall, it no longer does.
        bpy.data.objects["Ivy"].location.y = -.004
        self.assertEqual(facts()["overlaps"], [])

    def test_surface_area_and_faces_left_between_joined_shapes(self):
        box("Plinth", (0, 0, .5), (1, 1, 1), material("Stone"))
        lower = box("Column", (3, 0, .5), (1, 1, 1), material("Stone"))
        upper = box("Upper", (3, 0, 1.5), (1, 1, 1))
        # Joined without removing the shared faces: each edge of that square joins four faces.
        bpy.ops.object.select_all(action="DESELECT")
        upper.select_set(True)
        lower.select_set(True)
        bpy.context.view_layer.objects.active = lower
        bpy.ops.object.join()
        found = facts()
        plinth = next(item for item in found["objects"] if item["name"] == "Plinth")
        self.assertAlmostEqual(plinth["area"], 6, places=4)
        self.assertEqual([(item["name"], item["edges"]) for item in found["nonManifold"]], [("Column", 4)])
        self.assertEqual(found["nonManifold"][0]["at"][2], 1)

    def test_voxel_model_sits_on_its_grid_after_a_glb_round_trip(self):
        size = 1 / 16
        # Three voxels deep, so building centres it half a voxel off the world grid,
        # and one voxel touching the block only along an edge.
        grid = job.CatkitVoxelGrid(size).box((0, 0, 0), (4, 2, 3), "#8a5a32").set(5, 3, 0, "#3f8f3a")
        grid.build("Voxels")
        with tempfile.TemporaryDirectory() as work:
            path = str(Path(work) / "voxels.glb")
            bpy.ops.export_scene.gltf(filepath=path, export_format="GLB")
            bpy.ops.wm.read_factory_settings(use_empty=True)
            bpy.ops.import_scene.gltf(filepath=path)
        found = facts()["grid"]
        self.assertGreater(found["faces"], 0)
        self.assertEqual(found["aligned"], found["faces"])
        for values in found["offsets"]:
            self.assertEqual(values[0], 0)
            for value in values:
                self.assertAlmostEqual(value / size, round(value / size), places=3)
        self.assertEqual([values[-1] for values in found["offsets"]], [6 * size, 4 * size, 4 * size])
        self.assertEqual([(item["edges"], item["diagonal"]) for item in facts()["nonManifold"]], [(1, 1)])

    def test_turned_box_is_off_the_axes(self):
        box("Crate", (0, 0, .5), (1, 1, 1), material("Wood")).rotation_euler.z = .5
        found = facts()["grid"]
        # Only the top and bottom of a box turned about Z face along an axis.
        self.assertEqual((found["faces"], found["aligned"]), (12, 4))
        self.assertNotIn("offsets", found)
        self.assertEqual(found["sloped"]["part"], "Crate")

    def test_a_small_fault_in_a_joined_room_is_found_and_shown_up_close(self):
        wood, lead = material("Wood"), material("Lead")
        pieces = [box("Room", (0, 0, .05), (6, 6, .1), wood), box("Table", (2, -2, .5), (1, 1, .8), wood),
                  box("Pencil", (2.2, -2.2, .91), (.2, .02, .02), wood),
                  # Its top lies in the pencil's top.
                  box("Lead", (2.29, -2.2, .915), (.03, .01, .01), lead)]
        for piece in pieces:
            piece.select_set(True)
        bpy.context.view_layer.objects.active = pieces[0]
        bpy.ops.object.join()
        found = facts()
        (overlap,) = found["overlaps"]
        self.assertEqual(overlap["parts"], ["Room", "Room"])
        place = overlap["places"][0]
        for value, wanted in zip(place["at"], (2.29, -2.2, .92)):
            self.assertAlmostEqual(value, wanted, delta=.02)
        finding = {"kind": "overlap", "parts": overlap["parts"], "finding": "Coincident faces", **place}
        first = job.catkit_contact_hotspots(bpy.context.scene, findings=[finding])[0]
        self.assertEqual(first["finding"], "Coincident faces")
        self.assertLess((Vector(first["camera"]) - Vector(place["at"])).length, .4)

    def test_crossing_and_touching_pairs_say_where(self):
        wood = material("Wood")
        box("Post", (0, 0, 1), (.1, .1, 2), wood)
        box("Beam", (0, .5, 1.5), (.1, 1.4, .1), wood)
        box("Step", (.5, 0, .1), (.8, .8, .2), wood)
        pairs = {tuple(pair["parts"]): pair for pair in facts()["pairs"]}
        crossing = pairs["Beam", "Post"]
        self.assertTrue(crossing["crossing"])
        self.assertAlmostEqual(crossing["at"][2], 1.5, delta=.06)
        self.assertLess(abs(crossing["at"][1]), .06)
        self.assertAlmostEqual(pairs["Post", "Step"]["at"][0], .075, delta=.03)

    def test_part_buried_in_another_is_attached(self):
        box("Head", (0, 0, .5), (.4, .4, .4), material("Skin"))
        box("Neck", (0, 0, .15), (.1, .1, .3), material("Skin"))
        box("Brain", (0, 0, .5), (.1, .1, .1), material("Skin"))
        self.assertEqual(facts()["floating"], [])


class ReviewColourTests(unittest.TestCase):
    def test_back_faces_disappear_only_on_single_sided_materials(self):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        for x in (-.5, .5):
            bpy.ops.mesh.primitive_plane_add(size=.8, location=(x, 0, 0), rotation=(-math.pi / 2, 0, 0))
            red = material("Red", culled=x < 0)
            red.use_nodes = True
            red.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (1, 0, 0, 1)
            bpy.context.object.data.materials.append(red)
        with tempfile.TemporaryDirectory() as work:
            namespace = {"catkit_scene": bpy.context.scene, "catkit_view": "front", "catkit_output_dir": work}
            exec((ROOT / "scripts/blender_inspect.py").read_text(), namespace)
            image = bpy.data.images.load(str(Path(work) / "preview.png"))
            pixels = image.pixels[:]
            bpy.data.images.remove(image)
        for x, red in ((220, False), (548, True)):
            index = (384 * 768 + x) * 4
            self.assertEqual(pixels[index] - pixels[index + 1] > .4, red)

    def test_lit_faces_keep_a_saturated_palette_colour(self):
        # Neon green #39ff9c read as pastel mint under AgX and the old lamps.
        bpy.ops.wm.read_factory_settings(use_empty=True)
        neon = material("Neon")
        neon.use_nodes = True
        neon.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (
            0.0409, 1.0, 0.3325, 1)
        box("Block", (0, 0, .5), (1, 1, 1), neon)
        with tempfile.TemporaryDirectory() as work:
            namespace = {"bpy": bpy, "catkit_scene": bpy.context.scene, "catkit_view": "front",
                         "catkit_output_dir": work, "catkit_contact_hotspots": job.catkit_contact_hotspots}
            exec((ROOT / "scripts/blender_inspect.py").read_text(), namespace)
            image = bpy.data.images.load(str(Path(work) / "preview.png"))
            width, height = image.size
            pixels = image.pixels[:]
            # Grain flips the 8-bit shade from pixel to pixel along a flat background; a
            # renderer's faint gradient may step once or twice in 100 pixels.
            reds = pixels[:100 * 4:4]
            self.assertLessEqual(sum(a != b for a, b in zip(reds, reds[1:])), 2)
            start = ((height // 2) * width + width // 2) * 4
            red, green, blue = pixels[start:start + 3]
            bpy.data.images.remove(image)
        # Displayed sRGB: about 90% of #39ff9c, never washed toward white or grey.
        self.assertLess(red, .35, (red, green, blue))
        self.assertGreater(green, .8)
        self.assertAlmostEqual(blue / green, 156 / 255, delta=.12)

    def test_wireframe_draws_triangle_edges_on_clay(self):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        box("Block", (0, 0, .5), (1, 1, 1), material("Paint"))
        with tempfile.TemporaryDirectory() as work:
            namespace = {"bpy": bpy, "catkit_scene": bpy.context.scene, "catkit_view": "wireframe",
                         "catkit_output_dir": work, "catkit_contact_hotspots": job.catkit_contact_hotspots}
            exec((ROOT / "scripts/blender_inspect.py").read_text(), namespace)
            image = bpy.data.images.load(str(Path(work) / "preview.png"))
            width, height = image.size
            pixels = image.pixels[:]
            row = [pixels[((height // 2) * width + x) * 4] for x in range(width)]
            bpy.data.images.remove(image)
        # Across the middle: lit clay brighter than the backdrop, crossed by the
        # darker lines of the cube's edges and diagonals.
        self.assertGreater(sum(1 for value in row if value > .45), width // 4)
        self.assertGreaterEqual(sum(1 for value in row if value < .36), 2)


if __name__ == "__main__":
    unittest.main(argv=[__file__])
