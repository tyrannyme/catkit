"""Run with blender --background --factory-startup --python tests/blender_surfaces_test.py.

This test runs only in a separate headless Blender process.
"""

import json
import math
import os
from pathlib import Path
import struct
import sys
import tempfile
import time
import unittest

import bpy
from mathutils import Matrix
import numpy as np


ROOT = Path(os.environ.get("CATKIT_TEST_ROOT") or Path(__file__).parents[1])
helpers = {}
exec((ROOT / "scripts/blender_surfaces.py").read_text(), helpers)


def glb_json(path):
    data = Path(path).read_bytes()
    length = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + length])


def evaluated_triangles(obj):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    mesh.calc_loop_triangles()
    count = len(mesh.loop_triangles)
    corners = [evaluated.matrix_world @ v.co for v in mesh.vertices]
    evaluated.to_mesh_clear()
    return count, corners


class SurfaceTests(unittest.TestCase):
    def setUp(self):
        for obj in list(bpy.data.objects):
            bpy.data.objects.remove(obj)
        self.work = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.work.cleanup()

    def cube(self, size=1.0, location=(0, 0, 0.5)):
        bpy.ops.mesh.primitive_cube_add(size=size, location=location)
        return bpy.context.object

    def test_every_kind_makes_a_seamless_normal_map(self):
        for kind in helpers["CATKIT_SURFACES"]:
            material = helpers["catkit_detail_material"](f"{kind} test", "#808080", kind, size=128)
            normal = next(node.image for node in material.node_tree.nodes
                          if node.type == "TEX_IMAGE" and node.image.colorspace_settings.name == "Non-Color")
            pixels = np.array(normal.pixels[:]).reshape(128, 128, 4)[..., :3]
            # The wrap from the last column to the first must be no rougher than
            # the steps inside the map, or the repeat shows a seam.
            inside = np.abs(np.diff(pixels, axis=1)).mean()
            wrap = np.abs(pixels[:, 0] - pixels[:, -1]).mean()
            self.assertLess(wrap, inside * 2 + 1e-3, kind)
            wrap_rows = np.abs(pixels[0] - pixels[-1]).mean()
            inside_rows = np.abs(np.diff(pixels, axis=0)).mean()
            self.assertLess(wrap_rows, inside_rows * 2 + 1e-3, kind)
            self.assertTrue(np.all(pixels[..., 2] >= 0.5), f"{kind} normals must face outward")

    def test_unknown_kind_and_tile_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "Unknown surface kind"):
            helpers["catkit_detail_material"]("bad", "#ffffff", "velvet")
        with self.assertRaisesRegex(ValueError, "tile"):
            helpers["catkit_detail_material"]("bad", "#ffffff", "wood", tile=0)

    def test_detail_uvs_are_world_metres_with_grain_along_the_requested_axis(self):
        obj = self.cube(size=2, location=(3, 0, 1))
        helpers["catkit_detail_uvs"](obj, along="Z")
        layer = obj.data.uv_layers["CatKitDetail"]
        for polygon in obj.data.polygons:
            normal = obj.matrix_world.to_3x3() @ polygon.normal
            facing = max(range(3), key=lambda index: abs(normal[index]))
            for loop_index in polygon.loop_indices:
                point = obj.matrix_world @ obj.data.vertices[obj.data.loops[loop_index].vertex_index].co
                u, v = layer.data[loop_index].uv
                if facing != 2:
                    # Side faces run V up the world Z axis, in metres.
                    self.assertAlmostEqual(v, point[2], places=5)
                self.assertIn(round(u, 5), {round(point[i], 5) for i in range(3)})

    def test_soften_rounds_edges_without_changing_size(self):
        obj = self.cube(size=1)
        before, _ = evaluated_triangles(obj)
        helpers["catkit_soften"](obj, 0.08, segments=3)
        after, points = evaluated_triangles(obj)
        self.assertGreater(after, before * 10)
        for axis in range(3):
            extent = max(p[axis] for p in points) - min(p[axis] for p in points)
            self.assertAlmostEqual(extent, 1.0, places=4)
        self.assertTrue(all(polygon.use_smooth for polygon in obj.data.polygons))

    def test_base_colour_pixels_keep_the_requested_display_colour(self):
        # Plastic barely tints, so its colour image should stay close to #808080.
        material = helpers["catkit_detail_material"]("Grey", "#808080", "plastic", size=64)
        image = next(node.image for node in material.node_tree.nodes
                     if node.type == "TEX_IMAGE" and node.image.colorspace_settings.name == "sRGB")
        pixels = np.array(image.pixels[:]).reshape(-1, 4)[:, :3]
        self.assertAlmostEqual(float(pixels.max()), 128 / 255, delta=0.02)
        self.assertGreater(float(pixels.min()), 0.45)

    def test_detail_uvs_follow_transforms_assigned_in_code(self):
        obj = self.cube(size=1, location=(0, 0, 0))
        obj.location = (5, 0, 0)
        obj.scale = (2, 2, 2)
        helpers["catkit_detail_uvs"](obj, along="Z")
        us = [loop.uv[0] for loop in obj.data.uv_layers["CatKitDetail"].data]
        vs = [loop.uv[1] for loop in obj.data.uv_layers["CatKitDetail"].data]
        # The cube spans X 4..6 and Z -1..1 in the world once scaled and moved.
        self.assertAlmostEqual(max(us + vs), 6, places=5)
        self.assertAlmostEqual(min(vs), -1, places=5)

    def test_detail_uvs_pick_the_world_facing_axis_under_non_uniform_scale(self):
        bpy.ops.mesh.primitive_plane_add(size=1)
        obj = bpy.context.object
        # Tilt the plane so its local normal is about (2, 0, 1), then stretch X.
        obj.data.transform(Matrix.Rotation(math.atan2(2, 1), 4, "Y"))
        obj.scale = (10, 1, 1)
        helpers["catkit_detail_uvs"](obj)
        bpy.context.view_layer.update()
        normal = (obj.matrix_world.to_3x3().inverted().transposed() @ obj.data.polygons[0].normal)
        self.assertGreater(abs(normal.z), abs(normal.x))
        # Facing Z, the face takes world X and Y as its UVs.
        corners = [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]
        us = {round(loop.uv[0], 4) for loop in obj.data.uv_layers["CatKitDetail"].data}
        self.assertEqual(us, {round(point.x, 4) for point in corners})

    def test_soften_keeps_one_radius_on_non_uniformly_scaled_objects(self):
        obj = self.cube(size=1)
        obj.scale = (4, 1, 1)
        child = self.cube(size=0.2, location=(1, 0, 1))
        child.parent = obj
        child.matrix_parent_inverse = obj.matrix_world.inverted()
        bpy.context.view_layer.update()
        before = child.matrix_world.copy()
        helpers["catkit_soften"](obj, 0.1, segments=1)
        bpy.context.view_layer.update()
        self.assertEqual(tuple(obj.scale), (1, 1, 1))
        self.assertAlmostEqual(obj.modifiers["CatKit soften"].width, 0.1)
        self.assertTrue(all(abs(a - b) < 1e-6 for row_a, row_b in zip(before, child.matrix_world)
                            for a, b in zip(row_a, row_b)), "children must not move")
        _, points = evaluated_triangles(obj)
        self.assertAlmostEqual(max(p[0] for p in points) - min(p[0] for p in points), 4, places=4)

    def test_soften_rejects_an_inherited_non_uniform_scale(self):
        parent = self.cube()
        parent.scale = (3, 1, 1)
        obj = self.cube(size=0.5, location=(0, 0, 2))
        obj.parent = parent
        with self.assertRaisesRegex(ValueError, "non-uniform scale"):
            helpers["catkit_soften"](obj, 0.05)

    def test_soften_accepts_uniform_and_mirrored_scales_without_baking(self):
        parent = self.cube()
        parent.scale = (-2, 2, 2)
        obj = self.cube(size=0.5, location=(0, 0, 2))
        obj.scale = (3, 3, 3)
        array = obj.modifiers.new("Row", "ARRAY")
        array.use_relative_offset = False
        array.use_constant_offset = True
        array.constant_offset_displace = (2, 0, 0)
        obj.parent = parent
        bpy.context.view_layer.update()
        _, before = evaluated_triangles(obj)
        helpers["catkit_soften"](obj, 0.12, segments=1)
        self.assertEqual(tuple(obj.scale), (3, 3, 3), "a uniform scale stays on the object")
        self.assertAlmostEqual(obj.modifiers["CatKit soften"].width, 0.12 / 6, places=6)
        _, after = evaluated_triangles(obj)
        for axis in range(3):
            self.assertAlmostEqual(max(p[axis] for p in after) - min(p[axis] for p in after),
                                   max(p[axis] for p in before) - min(p[axis] for p in before), places=4)

    def test_soften_scales_shape_keys_with_the_mesh(self):
        obj = self.cube()
        obj.shape_key_add(name="Basis")
        wide = obj.shape_key_add(name="Wide")
        for point in wide.data:
            point.co.x *= 3
        wide.value = 1
        obj.scale = (2, 1, 1)
        helpers["catkit_soften"](obj, 0.02, segments=1)
        _, points = evaluated_triangles(obj)
        self.assertAlmostEqual(max(p[0] for p in points) - min(p[0] for p in points), 6, places=3)

    def test_soften_refuses_to_bake_scale_under_existing_modifiers(self):
        obj = self.cube()
        obj.scale = (2, 1, 1)
        obj.modifiers.new("Row", "ARRAY")
        with self.assertRaisesRegex(ValueError, "catkit_apply_modifiers"):
            helpers["catkit_soften"](obj, 0.05)

    def test_soften_rejects_shear_inherited_through_a_rotated_child(self):
        parent = self.cube()
        parent.scale = (2, 1, math.sqrt(2.5))
        obj = self.cube(size=0.5, location=(0, 0, 2))
        obj.rotation_euler = (0, 0, math.radians(45))
        obj.parent = parent
        with self.assertRaisesRegex(ValueError, "shear"):
            helpers["catkit_soften"](obj, 0.05)

    def pixel(self, image, x, y):
        size = image.size[0]
        index = 4 * (int(y * size) * size + int(x * size))
        return image.pixels[index:index + 3]

    def test_paint_draws_shapes_in_display_colours_with_gradients(self):
        image = helpers["catkit_paint_image"]("Face", [
            {"ellipse": (0.25, 0.5, 0.1, 0.2), "color": "#ff0000"},
            {"ellipse": (0.75, 0.5, 0.1, 0.2), "color": "#000000", "to": "#ffffff"},
            {"stroke": [(0.1, 0.1), (0.9, 0.1)], "width": [0.02, 0.06], "color": "#0000ff"},
            {"polygon": [(0.4, 0.8), (0.6, 0.8), (0.5, 0.95)], "color": "#00ff00"},
        ], size=200, background="#808080")
        red = self.pixel(image, 0.25, 0.5)
        self.assertGreater(red[0], 0.99)
        self.assertLess(red[1], 0.01)
        self.assertAlmostEqual(self.pixel(image, 0.02, 0.98)[0], 128 / 255, delta=0.01)
        # The gradient runs from "color" at the bottom to "to" at the top.
        self.assertLess(self.pixel(image, 0.75, 0.33)[0], self.pixel(image, 0.75, 0.67)[0])
        # The stroke widens from 0.02 to 0.06 along its length.
        self.assertGreater(self.pixel(image, 0.85, 0.125)[2], 0.9)
        self.assertAlmostEqual(self.pixel(image, 0.15, 0.125)[2], 128 / 255, delta=0.01)
        self.assertGreater(self.pixel(image, 0.5, 0.85)[1], 0.9)
        self.assertAlmostEqual(self.pixel(image, 0.45, 0.93)[1], 128 / 255, delta=0.01)

    def test_gradients_span_the_ellipse_however_it_is_turned(self):
        for angle in (0, 90):
            rx, ry = (0.4, 0.1) if angle == 0 else (0.1, 0.4)
            image = helpers["catkit_paint_image"]("Band", [
                {"ellipse": (0.5, 0.5, rx, ry), "angle": angle, "color": "#000000", "to": "#ffffff"},
            ], size=200, background="#808080")
            # Wide in x, 0.1 tall in y: the gradient runs bottom to top over 0.4-0.6.
            # It blends in linear light, so 5% of the way up encodes as about 0.28;
            # spread over the ellipse's width instead it would read about 0.66.
            self.assertLess(self.pixel(image, 0.5, 0.41)[0], 0.4, angle)
            self.assertGreater(self.pixel(image, 0.5, 0.59)[0], 0.85, angle)

    def test_paint_takes_time_by_what_the_shapes_cover(self):
        # Letters of a timetable, some over the image's edge and some past it.
        shapes = [{"polygon": [(x / 20, y / 20), (x / 20 + .02, y / 20), (x / 20 + .01, y / 20 + .03)], "color": "#202020"}
                  for x in range(-2, 22) for y in range(-2, 22)]
        started = time.monotonic()
        image = helpers["catkit_paint_image"]("Timetable", shapes, size=1024)
        self.assertLess(time.monotonic() - started, 8)
        self.assertLess(self.pixel(image, 0.51, 0.51)[0], 0.2)
        self.assertEqual(self.pixel(image, 0.54, 0.54)[0], 1)

    def test_a_soft_edge_is_painted_to_its_end(self):
        paint = helpers["catkit_paint_image"]
        for shape in ({"ellipse": (.5, .5, .3, .05), "angle": 30}, {"stroke": [(.3, .5), (.7, .6)], "width": [.02, .1]},
                      {"polygon": [(.4, .4), (.6, .4), (.5, .6)]}):
            shape = {**shape, "soft": .1, "color": "#000000"}
            whole, box = helpers["_paint_box"], None
            near = np.array(paint("Near", [shape], 128).pixels[:])
            helpers["_paint_box"] = lambda *_: box
            try:
                everywhere = np.array(paint("Everywhere", [shape], 128).pixels[:])
            finally:
                helpers["_paint_box"] = whole
            self.assertEqual(np.abs(near - everywhere).max(), 0, shape)

    def test_paint_rejects_unknown_shapes(self):
        with self.assertRaisesRegex(ValueError, "ellipse, stroke or polygon"):
            helpers["catkit_paint_image"]("Bad", [{"circle": (0.5, 0.5, 0.1), "color": "#ffffff"}], size=32)
        with self.assertRaisesRegex(ValueError, "one width per point"):
            helpers["catkit_paint_image"]("Bad", [{"stroke": [(0, 0), (1, 1)], "width": [0.1], "color": "#fff"}],
                                          size=32)

    def test_projection_maps_the_rect_onto_the_image_from_each_side(self):
        obj = self.cube(size=2, location=(1, 0, 1))
        # Front: left is -X, so world X 0..2 spans u 0..1 and Z 0..2 spans v 0..1.
        helpers["catkit_project_uvs"](obj, (0, 2, 0, 2), "-Y", "Front")
        # Back: seen from behind, +X is on the left.
        helpers["catkit_project_uvs"](obj, (-2, 0, 0, 2), "+Y", "Back")
        front, back = obj.data.uv_layers["Front"], obj.data.uv_layers["Back"]
        checked = 0
        for polygon in obj.data.polygons:
            for index in polygon.loop_indices:
                point = obj.matrix_world @ obj.data.vertices[obj.data.loops[index].vertex_index].co
                if polygon.normal.y < 0:
                    self.assertAlmostEqual(front.data[index].uv[0], point.x / 2, places=5)
                    self.assertAlmostEqual(front.data[index].uv[1], point.z / 2, places=5)
                    checked += 1
                if polygon.normal.y > 0:
                    self.assertAlmostEqual(back.data[index].uv[0], (-point.x + 2) / 2, places=5)
                    checked += 1
        self.assertEqual(checked, 8)

    def test_projection_keeps_the_artwork_off_faces_turned_away(self):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=16, ring_count=8)
        head = bpy.context.object
        helpers["catkit_project_uvs"](head, (-1, 1, -1, 1), "-Y", "Face")
        uv = head.data.uv_layers["Face"]
        for polygon in head.data.polygons:
            inside = all(0 <= value <= 1 for index in polygon.loop_indices for value in uv.data[index].uv)
            # The back of the head lies inside the rect too, but takes the image's edge colour.
            self.assertEqual(inside, polygon.normal.y < 0, polygon.index)

    def test_projected_decals_export_clamped_to_their_edge(self):
        obj = self.cube(size=2)
        helpers["catkit_project_uvs"](obj, (-0.5, 0.5, 0.5, 1.5), "-Y", "Decal")
        image = helpers["catkit_paint_image"]("Decal", [{"ellipse": (0.5, 0.5, 0.2, 0.2), "color": "#ff0000"}],
                                              size=32, background="#808080")
        material = bpy.data.materials.new("Decal")
        material.use_nodes = True
        nodes, links = material.node_tree.nodes, material.node_tree.links
        texture, uv = nodes.new("ShaderNodeTexImage"), nodes.new("ShaderNodeUVMap")
        texture.image, texture.extension, uv.uv_map = image, "EXTEND", "Decal"
        links.new(uv.outputs["UV"], texture.inputs["Vector"])
        links.new(texture.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
        obj.data.materials.append(material)
        # The cube is twice the rect, so its UVs run outside 0-1.
        us = [loop.uv[0] for loop in obj.data.uv_layers["Decal"].data]
        self.assertLess(min(us), 0)
        self.assertGreater(max(us), 1)
        path = os.path.join(self.work.name, "decal.glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB")
        sampler = glb_json(path)["samplers"][0]
        self.assertEqual((sampler["wrapS"], sampler["wrapT"]), (33071, 33071))

    def test_apply_modifiers_keeps_the_evaluated_mesh(self):
        obj = self.cube()
        helpers["catkit_soften"](obj, 0.05)
        evaluated, _ = evaluated_triangles(obj)
        helpers["catkit_apply_modifiers"](obj)
        self.assertEqual(len(obj.modifiers), 0)
        applied, _ = evaluated_triangles(obj)
        self.assertEqual(applied, evaluated)

    def test_glb_carries_detail_maps_and_tile_scale(self):
        obj = self.cube()
        helpers["catkit_soften"](obj, 0.05)
        helpers["catkit_detail_uvs"](obj)
        obj.data.materials.append(helpers["catkit_detail_material"]("Lid wood", "#a0662e", "wood", tile=0.25,
                                                                    size=64))
        path = os.path.join(self.work.name, "surface.glb")
        result = bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_apply=True)
        self.assertIn("FINISHED", result)
        gltf = glb_json(path)
        material = gltf["materials"][0]
        normal = material["normalTexture"]
        base = material["pbrMetallicRoughness"]["baseColorTexture"]
        for texture in (normal, base):
            transform = texture["extensions"]["KHR_texture_transform"]
            self.assertAlmostEqual(transform["scale"][0], 4, places=4)
        self.assertAlmostEqual(normal["scale"], helpers["CATKIT_SURFACES"]["wood"][1], places=4)
        # The texture coordinates the material reads must be the detail UVs.
        primitive = gltf["meshes"][0]["primitives"][0]
        self.assertIn(f"TEXCOORD_{normal['texCoord']}", primitive["attributes"])
        self.assertIn("KHR_texture_transform", gltf["extensionsUsed"])


if __name__ == "__main__":
    result = unittest.main(argv=[sys.argv[0]], exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
