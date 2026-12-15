"""Run with blender --background --factory-startup --python tests/blender_shapes_test.py.

This test runs only in a separate headless Blender process.
"""

import math
import os
from pathlib import Path
import sys
import unittest

import bmesh
import bpy
from mathutils import Vector


ROOT = Path(os.environ.get("CATKIT_TEST_ROOT") or Path(__file__).parents[1])
helpers = {}
exec((ROOT / "scripts/blender_shapes.py").read_text(), helpers)
sweep = helpers["catkit_sweep"]


def world_points(obj):
    return [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]


def is_closed(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    closed = all(edge.is_manifold for edge in bm.edges)
    bm.free()
    return closed


class CenterTests(unittest.TestCase):
    def setUp(self):
        for obj in list(bpy.data.objects):
            bpy.data.objects.remove(obj)

    def test_the_footprint_is_centred_and_stands_on_the_ground(self):
        bpy.ops.mesh.primitive_cube_add(size=2, location=(5, 3, 4))
        body = bpy.context.object
        bpy.ops.mesh.primitive_cube_add(size=1, location=(7, 3, 4))
        arm = bpy.context.object
        arm.parent, arm.matrix_parent_inverse = body, body.matrix_world.inverted()
        scene = bpy.context.scene
        self.assertEqual(helpers["catkit_center"](scene), (-5.75, -3, -3))
        points = world_points(body) + world_points(arm)
        for axis, (low, high) in enumerate(((-1.75, 1.75), (-1, 1), (0, 2))):
            self.assertAlmostEqual(min(point[axis] for point in points), low, places=5)
            self.assertAlmostEqual(max(point[axis] for point in points), high, places=5)

    def test_it_refuses_once_clips_hold_positions(self):
        bpy.ops.mesh.primitive_cube_add()
        bpy.context.scene["catkit_clips"] = "{}"
        try:
            with self.assertRaisesRegex(ValueError, "before catkit_add_clip"):
                helpers["catkit_center"](bpy.context.scene)
        finally:
            del bpy.context.scene["catkit_clips"]


class SweepTests(unittest.TestCase):
    def setUp(self):
        for obj in list(bpy.data.objects):
            bpy.data.objects.remove(obj)

    def test_round_tube_has_the_requested_diameter_and_closed_caps(self):
        obj = sweep("Rod", [(0, 0, 0), (0, 0, 1)], 0.2, caps=("flat", "flat"), sides=16)
        points = world_points(obj)
        self.assertAlmostEqual(max(p.x for p in points) - min(p.x for p in points), 0.2, places=4)
        self.assertAlmostEqual(max(p.z for p in points) - min(p.z for p in points), 1.0, places=4)
        self.assertTrue(is_closed(obj))
        self.assertIn(obj.name, bpy.context.scene.objects)
        self.assertTrue(all(polygon.use_smooth for polygon in obj.data.polygons))

    def test_ribbon_faces_up_and_tapers_to_a_point(self):
        obj = sweep("Lock", [(0, 0, 1), (0, 0.1, 0.5), (0, 0, 0)], [0.3, 0.3, 0.0], [0.05, 0.05, 0.0], up=(0, -1, 0))
        points = world_points(obj)
        # The wide side faces -Y, so the ribbon is wide in X and thin in Y.
        self.assertAlmostEqual(max(p.x for p in points) - min(p.x for p in points), 0.3, delta=0.01)
        self.assertLess(max(p.y for p in points) - min(p.y for p in points), 0.2)
        bottom = [p for p in points if p.z < 0.001]
        self.assertTrue(bottom and all(p.length < 1e-4 for p in bottom), "the tip closes to a point")
        self.assertTrue(is_closed(obj))

    def test_round_caps_extend_past_the_ends(self):
        obj = sweep("Bead", ((0, 0, 0), (1, 0, 0)), 0.2, caps=("round", "round"))
        xs = [p.x for p in world_points(obj)]
        self.assertAlmostEqual(min(xs), -0.1, places=4)
        self.assertAlmostEqual(max(xs), 1.1, places=4)

    def test_closed_loop_makes_a_ring(self):
        square = [(-1, 0, -1), (1, 0, -1), (1, 0, 1), (-1, 0, 1)]
        obj = sweep("Frame", square, 0.05, closed=True, sides=8)
        self.assertTrue(is_closed(obj))
        # The spline passes through every corner.
        for corner in square:
            nearest = min((p - Vector(corner)).length for p in world_points(obj))
            self.assertLess(nearest, 0.03)

    def test_closed_loops_that_are_not_flat_join_without_a_twist(self):
        sides = 8
        obj = sweep("Twisted frame", [(0, 0, 0), (2, 0, 0), (2, 2, 1), (0, 2, 0), (-1, 1, 2)], 0.3, 0.05,
                    closed=True, sides=sides, samples=200)
        points = [vertex.co.copy() for vertex in obj.data.vertices]
        rings = [points[index:index + sides] for index in range(0, len(points), sides)]
        centers = [sum(ring, Vector()) / sides for ring in rings]
        # Vertex 0 and vertex sides/2 lie on opposite edges of the ribbon's width.
        across = [ring[0] - ring[sides // 2] for ring in rings]

        def twist(a, b):
            # Rotation between neighbouring rings about the path, ignoring its bends.
            tangent = (centers[b] - centers[a]).normalized()
            first = (across[a] - tangent * across[a].dot(tangent)).normalized()
            second = (across[b] - tangent * across[b].dot(tangent)).normalized()
            return math.degrees(first.angle(second))

        turns = [twist(index, index + 1) for index in range(len(rings) - 1)]
        self.assertLess(twist(len(rings) - 1, 0), max(turns) * 3 + 0.5,
                        "the last ring meets the first without a twist")

    def test_round_caps_are_domes_not_cones(self):
        obj = sweep("Capsule", [(0, 0, 0), (1, 0, 0)], 0.2, caps=("round", "round"), sides=16)
        beyond = [p for p in world_points(obj) if p.x > 1.06]
        self.assertTrue(beyond)
        # Halfway around a dome the radius is still about 0.07; a cone has narrowed to 0.03.
        self.assertGreater(max((p.y ** 2 + p.z ** 2) ** 0.5 for p in beyond), 0.06)
        self.assertTrue(is_closed(obj))

    def test_bad_input_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "at least two points"):
            sweep("One", [(0, 0, 0)], 0.1)
        with self.assertRaisesRegex(ValueError, "Caps"):
            sweep("Cap", [(0, 0, 0), (0, 0, 1)], 0.1, caps=("bulb", "flat"))
        with self.assertRaisesRegex(ValueError, "repeat"):
            sweep("Same", [(0, 0, 0), (0, 0, 0), (0, 0, 1)], 0.1)


class HairTests(unittest.TestCase):
    def setUp(self):
        for obj in list(bpy.data.objects):
            bpy.data.objects.remove(obj)

    def points(self, parts):
        return [p for obj in parts for p in world_points(obj)]

    def test_long_hair_reaches_its_length_and_leaves_the_face_open(self):
        center, r = Vector((0, 0, 1.5)), 0.2
        material = bpy.data.materials.new("Hair")
        parts = helpers["catkit_hair"]("Hair", center, r, 1.0, seed=2, material=material)
        names = [obj.name for obj in parts]
        self.assertIn("Hair cap", names)
        self.assertIn("Hair volume", names)
        self.assertGreater(sum("clump" in name for name in names), 16)
        self.assertEqual(sum("bang" in name for name in names), 7)
        self.assertTrue(all(obj.data.materials[0] == material for obj in parts))
        points = self.points(parts)
        crown = max(p.z for p in points)
        self.assertAlmostEqual(crown - min(p.z for p in points), 1.0 + r * 0.15, delta=r * 0.4)
        # Nothing but bangs sits in front of the face below the eye line.
        face = [p for obj in parts if "bang" not in obj.name and "side lock" not in obj.name
                for p in world_points(obj)
                if p.y < center.y - r * 0.5 and abs(p.x - center.x) < r * 0.45 and p.z < center.z + r * 0.2
                and p.z > center.z - r]
        self.assertEqual(face, [])
        bang_tips = [min(p.z for p in world_points(obj)) for obj in parts if "bang" in obj.name]
        self.assertTrue(all(tip > center.z - r * 0.1 for tip in bang_tips), "bangs stop above the eyes")
        self.assertTrue(all(tip < center.z + r * 0.55 for tip in bang_tips), "bangs reach down the forehead")

    def test_short_hair_has_no_back_volume_and_a_seed_repeats_exactly(self):
        first = helpers["catkit_hair"]("Bob", (0, 0, 1), 0.2, 0.25, bangs=0, seed=5)
        self.assertFalse(any("volume" in obj.name or "clump" in obj.name for obj in first))
        a = [tuple(round(c, 6) for c in p) for p in self.points(first)]
        for obj in first:
            bpy.data.objects.remove(obj)
        b = [tuple(round(c, 6) for c in p) for p in self.points(helpers["catkit_hair"]("Bob", (0, 0, 1), 0.2, 0.25,
                                                                                        bangs=0, seed=5))]
        self.assertEqual(a, b)

    def test_front_locks_follow_the_count_for_short_hair_too(self):
        none = helpers["catkit_hair"]("Bob", (0, 0, 1), 0.2, 0.25, bangs=0, front_locks=0)
        self.assertFalse(any("side lock" in obj.name for obj in none))
        two = helpers["catkit_hair"]("Pigtails", (0, 0, 1), 0.2, 0.25, bangs=0, front_locks=2)
        self.assertEqual(sum("side lock" in obj.name for obj in two), 4)

    def test_bad_sizes_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "positive"):
            helpers["catkit_hair"]("Bad", (0, 0, 0), 0, 1)
        with self.assertRaisesRegex(ValueError, "at least 4 clumps"):
            helpers["catkit_hair"]("Bad", (0, 0, 0), 0.2, 1, clumps=2)


class GroundTests(unittest.TestCase):
    def test_grid_and_optional_flat_triangles(self):
        materials = {key: bpy.data.materials.new(key) for key in "ab"}
        args = ("Bank", 2, [[0, 0, 0], [0, .51, 0], [0, 0, 0]], ["ab", "ba"], materials)
        mesh = helpers["catkit_tile"](*args).data
        self.assertEqual(len(mesh.polygons), 4)
        self.assertEqual(tuple(mesh.vertices[4].co), (0, 0, .5))
        self.assertEqual(tuple(mesh.vertices[0].co), (-1, -1, 0))
        mesh.calc_loop_triangles()
        small = helpers["catkit_tile"](*args, triangulate=True).data
        self.assertEqual(len(small.polygons), 8)
        for tri, face in zip(mesh.loop_triangles, small.polygons):
            self.assertEqual(tuple(face.vertices), tuple(tri.vertices))
            self.assertEqual(face.material_index, mesh.polygons[tri.polygon_index].material_index)
            self.assertFalse(face.use_smooth)

    def test_grid_needs_one_key_per_quad(self):
        with self.assertRaisesRegex(ValueError, "material keys"):
            helpers["catkit_tile"]("Bank", 1, [[0, 0], [1, 1]], [], {})


if __name__ == "__main__":
    result = unittest.main(argv=[sys.argv[0]], exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
