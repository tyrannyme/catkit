"""Run with blender --background --factory-startup --python tests/blender_paint_test.py.

This test runs only in a separate headless Blender process.
"""

import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import time
import unittest

import bpy
import numpy as np


ROOT = Path(os.environ.get("CATKIT_TEST_ROOT") or Path(__file__).parents[1])
helpers = {}
exec((ROOT / "scripts/blender_palette.py").read_text(), helpers)
exec((ROOT / "scripts/blender_surfaces.py").read_text(), helpers)
exec((ROOT / "scripts/blender_paint.py").read_text(), helpers)
paint_surface = helpers["catkit_paint_surface"]


def glb_json(path):
    data = Path(path).read_bytes()
    length = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + length])


def flat_material(name, color, roughness=0.5):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*helpers["_linear"](color), 1)
    shader.inputs["Roughness"].default_value = roughness
    return material


def textured_material(name, size=64, color=(0.5, 0.5, 0.5)):
    """A material whose base colour is one image laid out over the mesh's own UVs."""
    image = bpy.data.images.new(name, size, size, alpha=False)
    pixels = np.ones((size, size, 4), np.float32)
    pixels[..., :3] = color
    image.pixels.foreach_set(pixels.ravel())
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = image
    links.new(texture.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
    return material, image


PALETTE = {"name": "Study", "colors": [
    {"name": "Stone", "color": "#a09080", "shadow": "#302820", "highlight": "#f0e8d8"},
    {"name": "Iron", "color": "#434b5a"},
]}


def pixels(image):
    width, height = image.size
    values = np.empty(width * height * 4, np.float32)
    image.pixels.foreach_get(values)
    return values.reshape(height, width, 4)


class PaintSurfaceTests(unittest.TestCase):
    def setUp(self):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        helpers["_PAINT_SPOTS"].clear()
        self.work = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.work.cleanup()

    def sphere(self, name="Head", material=None, location=(0, 0, 1)):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, segments=24, ring_count=12, location=location)
        obj = bpy.context.object
        obj.name = name
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
        obj.data.materials.append(material or flat_material(name, "#e8d0b0"))
        return obj

    def cube(self, name, location, material):
        bpy.ops.mesh.primitive_cube_add(size=1, location=location)
        obj = bpy.context.object
        obj.name = name
        obj.data.materials.append(material)
        return obj

    def test_a_decal_paints_the_side_it_faces_and_never_the_far_side(self):
        head = self.sphere()
        surface = paint_surface(head, size=256)
        self.assertTrue(surface.own)
        surface.decal([{"ellipse": (0.5, 0.5, 0.3, 0.3), "color": "#101010"}],
                      rect=(-0.5, 0.5, 0.5, 1.5), axis="-Y", label="eye")
        dark = surface.color.max(1) < 0.1
        self.assertGreater(dark.sum(), 100)
        self.assertTrue((surface.pos[dark, 1] < 0).all(), "paint reached the back of the head")
        self.assertTrue((surface.nrm[dark] @ np.array([0, -1, 0]) > 0.08).all())
        surface.save()
        self.assertEqual(surface._ops[0]["landed"], 1.0)
        self.assertEqual([spot["label"] for spot in helpers["_PAINT_SPOTS"]], ["eye"])
        camera = np.array(helpers["_PAINT_SPOTS"][0]["camera"])
        self.assertGreater(np.linalg.norm(camera - np.array([0, 0, 1])), 0.5, "the close-up camera is inside the head")

    def test_every_step_gets_a_close_up_and_a_meaningful_name(self):
        # A row of stones with moss on all their tops, a darker core in part of it,
        # gloss on the moss and an unlabelled stain: the live moss pass showed only
        # its first step and named the gloss "roughness 3".
        material = flat_material("Stone", "#a09080")
        stones = [self.cube(f"Stone_{i:02d}", (i * 1.2, 0, 0.5), material) for i in range(12)]
        surface = paint_surface(stones, size=512)
        moss = surface.facing((0, 0, 1), 0.5, 0.85)
        surface.paint("#637342", moss, label="moss")
        surface.paint("#4f5d33", moss * surface.box((-1, -1, -1), (4, 1, 2)), label="damp moss")
        surface.roughness(0.95, moss)
        surface.paint("#3b2c22", surface.part("Stone_11") * surface.facing((0, -1, 0)))
        surface.save()
        names = [op["name"] for op in surface._ops]
        self.assertEqual(names, ["moss", "damp moss", "roughness 0.95 on moss", "paint #3b2c22"])
        self.assertTrue(surface._lines[0].startswith("Surface paint on 12 objects (Stone_"), surface._lines[0])
        self.assertIn("and 8 more", surface._lines[0])
        self.assertLess(len(surface._lines[0]), 300)
        labels = [spot["label"] for spot in helpers["_PAINT_SPOTS"]]
        self.assertIn("moss + roughness 0.95 on moss", labels)
        for name in ("damp moss", "paint #3b2c22"):
            self.assertTrue(any(name in label for label in labels), (name, labels))
        # A step spread along the row is shown close up where it is densest, not as the whole row.
        spot = helpers["_PAINT_SPOTS"][labels.index("moss + roughness 0.95 on moss")]
        distance = np.linalg.norm(np.array(spot["camera"]) - np.array(spot["location"]))
        self.assertLess(distance, 6)
        self.assertLessEqual(len(labels), helpers["_PAINT_SPOT_LIMIT"])

    def test_a_decal_past_the_silhouette_is_reported(self):
        head = self.sphere()
        surface = paint_surface(head, size=128)
        with self.assertRaisesRegex(ValueError, "covers no surface facing that side"):
            surface.decal([{"ellipse": (0.5, 0.5, 0.2, 0.2), "color": "#000000"}],
                          rect=(3, 4, 3, 4), axis="-Y")
        # Half the artwork hangs past the head's outline.
        surface.decal([{"ellipse": (0.5, 0.5, 0.45, 0.45), "color": "#000000"}],
                      rect=(0.0, 1.0, 0.5, 1.5), axis="-Y", label="half")
        self.assertLess(surface._ops[0]["landed"], 0.8)

    def test_own_texture_bakes_flat_colours_and_one_line_crosses_both_parts(self):
        red, blue = flat_material("Red", "#cc2020", 0.3), flat_material("Blue", "#2020cc", 0.8)
        left = self.cube("Left", (-0.5, 0, 0.5), red)
        right = self.cube("Right", (0.5, 0, 0.5), blue)
        surface = paint_surface([left, right], size=256)
        self.assertTrue(surface.own)
        on_left = surface.part("Left") > 0.5
        np.testing.assert_allclose(surface.color[on_left].mean(0), helpers["_linear"]("#cc2020"), atol=1e-3)
        np.testing.assert_allclose(surface.rough[~on_left], 0.8, atol=1e-6)
        # A stripe around the top, straight across where the two cubes meet.
        stripe = surface.line([(-1.2, 0, 1.0), (1.2, 0, 1.0)], 0.1)
        surface.paint("#ffffff", stripe, label="stripe")
        painted = surface.part("Left", "Right")[stripe > 0.5]
        self.assertTrue(len(painted))
        self.assertTrue((surface.part("Left")[stripe > 0.5] > 0.5).any())
        self.assertTrue((surface.part("Right")[stripe > 0.5] > 0.5).any())
        surface.save()
        for obj in (left, right):
            self.assertEqual([layer.name for layer in obj.data.uv_layers], ["CatKitPaint"])
            self.assertEqual(len(obj.data.materials), 1)
        self.assertIs(left.data.materials[0], right.data.materials[0])
        path = os.path.join(self.work.name, "own.glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB")
        document = glb_json(path)
        self.assertEqual(len(document["materials"]), 1)
        material = document["materials"][0]["pbrMetallicRoughness"]
        self.assertIn("baseColorTexture", material)
        self.assertIn("metallicRoughnessTexture", material, "the two roughnesses need a map")

    def test_own_uv_islands_do_not_overlap(self):
        left = self.cube("Left", (-1, 0, 0.5), flat_material("A", "#808080"))
        right = self.sphere("Right", flat_material("B", "#808080"), (1, 0, 0.5))
        surface = paint_surface([left, right], size=256)
        self.assertLess(surface._overlap, 0.001)
        self.assertGreater(surface.count, 256 * 256 * 0.3, "the islands should fill the texture")

    def test_painting_an_existing_texture_changes_only_the_masked_place(self):
        material, image = textured_material("Atlas", 128)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
        cube = bpy.context.object
        cube.data.materials.append(material)
        # Lay the six faces out side by side, once.
        uv = cube.data.uv_layers.active.data
        for polygon in cube.data.polygons:
            for corner, index in enumerate(polygon.loop_indices):
                u, v = [(0, 0), (1, 0), (1, 1), (0, 1)][corner]
                uv[index].uv = ((polygon.index + 0.1 + 0.8 * u) / 6, 0.1 + 0.8 * v)
        surface = paint_surface(cube)
        self.assertFalse(surface.own)
        self.assertIs(surface.image, image)
        top = surface.facing((0, 0, 1), 0.9, 0.95)
        surface.paint("#00ff00", top, label="top")
        surface.save()
        result = pixels(image)
        green = (result[..., 1] > 0.9) & (result[..., 0] < 0.1)
        top_face = next(p.index for p in cube.data.polygons if p.normal.z > 0.9)
        columns = np.nonzero(green.any(0))[0]
        self.assertGreater(green.sum(), 100)
        # Only the top face's island (plus its padding) turned green.
        self.assertGreaterEqual(columns.min(), (top_face + 0.1) / 6 * 128 - 9)
        self.assertLessEqual(columns.max(), (top_face + 0.9) / 6 * 128 + 9)
        self.assertAlmostEqual(float(result[2, 2, 0]), 0.5, places=2)

    def test_recolour_keeps_the_light_and_dark_of_the_texture(self):
        material, image = textured_material("Shaded", 64)
        values = pixels(image)
        values[:, :32, :3] = 0.3
        values[:, 32:, :3] = 0.6
        image.pixels.foreach_set(values.ravel())
        head = self.sphere(material=material)
        surface = paint_surface(head)
        before = surface.color.mean(1)
        surface.recolor("#3355aa", None, label="blue")
        after = surface.color[:, 2]
        darker, lighter = before < before.mean(), before > before.mean()
        self.assertLess(after[darker].mean(), after[lighter].mean())

    def test_masks_explain_what_they_missed(self):
        head = self.sphere()
        surface = paint_surface(head, size=128)
        with self.assertRaisesRegex(ValueError, "main colours: #"):
            surface.color_like("#00ff00", within=0.05)
        with self.assertRaisesRegex(ValueError, "paints nothing.*bounds"):
            surface.paint("#000000", surface.box((5, 5, 5), (6, 6, 6)))
        with self.assertRaisesRegex(ValueError, "No object, material or vertex group"):
            surface.part("Nose")
        with self.assertRaisesRegex(ValueError, "one value per texel"):
            surface.paint("#000000", np.ones(3))

    def test_relief_and_detail_save_a_normal_map_and_gloss_saves_roughness(self):
        head = self.sphere()
        surface = paint_surface(head, size=256)
        band = surface.box((-1, -1, 0.9), (1, 1, 1.1), soft=0.02)
        surface.relief(-0.004, band, label="groove")
        surface.detail("fabric", surface.height(0.5, 0.8), tile=0.3)
        surface.roughness(0.1, surface.facing((0, -1, 0)), label="gloss")
        surface.save()
        material = head.data.materials[0]
        shader = helpers["_paint_shader"](material)
        self.assertEqual(shader.inputs["Normal"].links[0].from_node.type, "NORMAL_MAP")
        self.assertEqual(shader.inputs["Roughness"].links[0].from_node.type, "SEPARATE_COLOR")
        path = os.path.join(self.work.name, "relief.glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB")
        document = glb_json(path)["materials"][0]
        self.assertIn("normalTexture", document)
        self.assertIn("metallicRoughnessTexture", document["pbrMetallicRoughness"])

    def test_detail_refuses_a_tile_the_texture_cannot_show(self):
        head = self.sphere()
        surface = paint_surface(head, size=64)
        with self.assertRaisesRegex(ValueError, "would alias"):
            surface.detail("fabric", tile=0.01)

    def test_cavity_edges_and_noise_are_continuous_masks(self):
        floor = self.cube("Floor", (0, 0, -0.5), flat_material("Floor", "#888888"))
        floor.scale = (4, 4, 1)
        block = self.cube("Block", (0, 0, 0.5), flat_material("Block", "#888888"))
        bpy.context.view_layer.update()
        surface = paint_surface([floor, block], size=256)
        cavity = surface.cavity(0.5)
        on_floor_top = (surface.part("Floor") > 0.5) & (surface.nrm[:, 2] > 0.9)
        near = on_floor_top & (np.abs(surface.pos[:, 0]) < 0.7) & (np.abs(surface.pos[:, 1]) < 0.7)
        far = on_floor_top & (np.abs(surface.pos[:, 0]) > 1.5)
        self.assertGreater(cavity[near].mean(), cavity[far].mean() + 0.1)
        edges = surface.edges(0.05)
        top = (surface.part("Block") > 0.5) & (surface.nrm[:, 2] > 0.9)
        corner = top & (np.abs(surface.pos[:, 0]) > 0.47) & (np.abs(surface.pos[:, 1]) > 0.47)
        middle = top & (np.abs(surface.pos[:, 0]) < 0.2) & (np.abs(surface.pos[:, 1]) < 0.2)
        self.assertGreater(edges[corner].mean(), 0.5)
        self.assertLess(edges[middle].max(), 0.01)
        noise = surface.noise(0.3)
        self.assertTrue(0 <= noise.min() and noise.max() <= 1)
        self.assertGreater(noise.std(), 0.05)

    def test_own_texture_bakes_tiling_detail_colours_not_grey(self):
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
        crate = bpy.context.object
        helpers["catkit_detail_uvs"](crate)
        crate.data.materials.append(helpers["catkit_detail_material"]("Wood", "#c8873a", "wood"))
        surface = paint_surface(crate, size=128)
        self.assertTrue(surface.own)
        mean = helpers["_srgb"](surface.color.mean(0))
        self.assertGreater(mean[0], mean[2] + 0.2, f"baked {mean}, expected warm wood")

    def test_modifiers_that_copy_the_new_uvs_are_refused(self):
        bpy.ops.mesh.primitive_cube_add(size=1, location=(1, 0, 0.5))
        half = bpy.context.object
        half.data.materials.append(flat_material("Grey", "#808080"))
        half.modifiers.new("Mirror", "MIRROR")
        with self.assertRaisesRegex(ValueError, "catkit_apply_modifiers"):
            paint_surface(half, size=128)

    def test_unused_slots_and_one_roughness_everywhere(self):
        material, image = textured_material("Atlas", 64)
        head = self.sphere(material=material)
        head.data.materials.append(bpy.data.materials.new("Unused"))
        shader = head.data.materials[0].node_tree.nodes["Principled BSDF"]
        texture = head.data.materials[0].node_tree.nodes.new("ShaderNodeTexImage")
        texture.image = bpy.data.images.new("Old roughness", 8, 8)
        head.data.materials[0].node_tree.links.new(texture.outputs["Color"], shader.inputs["Roughness"])
        surface = paint_surface(head)
        surface.roughness(0.2)
        surface.save()
        self.assertFalse(shader.inputs["Roughness"].is_linked)
        self.assertAlmostEqual(shader.inputs["Roughness"].default_value, 0.2, places=5)

    def test_a_lone_convex_part_has_no_cavity(self):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, segments=32, ring_count=16)
        ball = bpy.context.object
        for polygon in ball.data.polygons:
            polygon.use_smooth = True
        ball.data.materials.append(flat_material("Ball", "#808080"))
        surface = paint_surface(ball, size=512)
        self.assertLess(float(surface.cavity(0.2).max()), 0.1)

    def paint_top_of_palette_stack(self):
        """Three stacked blocks of one palette colour with a world gradient; paint only the top."""
        atlas = helpers["catkit_make_palette"](PALETTE, scene=bpy.context.scene)
        blocks = []
        for index, name in enumerate(("Lower", "Middle", "Top")):
            bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5 + index))
            block = bpy.context.object
            block.name = name
            helpers["catkit_assign_palette"](block, atlas, "Stone")
            blocks.append(block)
        surface = paint_surface(blocks[2], size=256)
        surface.paint("#556b2f", surface.part("Top") * surface.facing((0, 0, 1)), label="moss")
        surface.save()
        # What the job does after the asset code: palette gradients over the parts still on it.
        helpers["catkit_resolve_palette_gradients"](bpy.context.scene)
        return blocks, surface

    def test_painting_one_palette_part_keeps_the_model_at_one_material(self):
        blocks, surface = self.paint_top_of_palette_stack()
        self.assertEqual({obj.name for obj in surface.objects}, {"Lower", "Middle", "Top"})
        used = {slot.material.name for obj in blocks for slot in obj.material_slots}
        self.assertEqual(used, {"CatKit paint: Top"})

    def test_painted_palette_parts_keep_one_gradient_over_the_model(self):
        blocks, _ = self.paint_top_of_palette_stack()

        def colour_at(obj, z):
            """The exported colour of a side face at height z: the painted or palette texture."""
            mesh = obj.data
            material = mesh.materials[0]
            node = next(n for n in material.node_tree.nodes if n.type == "TEX_IMAGE")
            source = node.inputs["Vector"].links[0].from_node.uv_map if node.inputs["Vector"].is_linked else None
            layer = mesh.uv_layers[source] if source else mesh.uv_layers.active
            image = pixels(node.image)
            for polygon in mesh.polygons:
                if abs(polygon.normal.y + 1) > 1e-3:
                    continue  # the front side, facing -Y
                corners = [(obj.matrix_world @ mesh.vertices[mesh.loops[i].vertex_index].co, layer.data[i].uv)
                           for i in polygon.loop_indices]
                low = min(corners, key=lambda c: c[0].z)
                high = max(corners, key=lambda c: c[0].z)
                t = (z - low[0].z) / (high[0].z - low[0].z)
                u = sum(c[1][0] for c in corners) / len(corners)
                v = low[1][1] + t * (high[1][1] - low[1][1])
                h, w = image.shape[:2]
                return image[min(int(v * h), h - 1), min(int(u * w), w - 1), :3]

        below, above = colour_at(blocks[1], 1.98), colour_at(blocks[2], 2.02)
        self.assertLess(float(np.abs(below - above).max()), 0.05, f"step at the joint: {below} against {above}")

    def test_painting_one_object_of_a_shared_texture_leaves_the_others_alone(self):
        material, image = textured_material("Shared", 64, color=(0.2, 0.4, 0.6))
        material.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.8
        parts = []
        for name, x, u0 in (("A", -1, 0.05), ("B", 1, 0.55)):
            bpy.ops.mesh.primitive_plane_add(size=1, location=(x, 0, 0))
            plane = bpy.context.object
            plane.name = name
            plane.data.materials.append(material)
            # Each plane fills one half of the image; their islands sit 4 texels apart.
            uv = plane.data.uv_layers.active.data
            for index, (u, v) in enumerate(uv[i].uv[:] for i in range(len(uv))):
                uv[index].uv = (u0 + u * 0.4, 0.1 + v * 0.8)
            parts.append(plane)
        before = pixels(image).copy()
        surface = paint_surface(parts[0])
        a = surface.part("A")
        surface.paint("#ff0000", a, label="red")
        surface.roughness(0.1, a)
        surface.save()
        after = pixels(image)
        # B's island: u 0.55-0.95, v 0.1-0.9, four texels from A's padding reach.
        island = (slice(7, 57), slice(36, 60))
        np.testing.assert_allclose(after[island], before[island], atol=1e-6)
        orm = next(node.image for node in material.node_tree.nodes
                   if node.type == "TEX_IMAGE" and node.image is not image)
        np.testing.assert_allclose(pixels(orm)[island][..., 1], 0.8, atol=1e-3)

    def test_mirrored_uvs_get_an_own_texture_so_each_half_paints_alone(self):
        verts = [(-1, 0, 0), (0, 0, 0), (0, 0, 1), (-1, 0, 1), (0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1)]
        mesh = bpy.data.meshes.new("Mirrored")
        mesh.from_pydata(verts, [], [(0, 1, 2, 3), (4, 5, 6, 7)])
        uv = mesh.uv_layers.new(name="UVMap")
        # The right half reuses the left half's texels, mirrored.
        for index, (u, v) in enumerate([(0, 0), (1, 0), (1, 1), (0, 1), (1, 0), (0, 0), (0, 1), (1, 1)]):
            uv.data[index].uv = (0.1 + 0.8 * u, 0.1 + 0.8 * v)
        obj = bpy.data.objects.new("Mirrored", mesh)
        bpy.context.scene.collection.objects.link(obj)
        material, _ = textured_material("Mirror", 64)
        obj.data.materials.append(material)
        with self.assertRaisesRegex(ValueError, r"mirrored or overlapping UVs\), around Mirrored from \[-1\.0, 0\.0, 0\.0\] to \[1\.0"):
            paint_surface(obj, own=False)
        surface = paint_surface(obj)
        self.assertTrue(surface.own)
        self.assertIn("mirrored", surface.reason)
        right = surface.box((0.05, -1, -1), (2, 1, 2))
        surface.paint("#ff0000", right, label="right")
        left = surface.pos[:, 0] < -0.05
        self.assertLess(float(surface.color[left, 0].max()), 0.3)

    def test_textures_past_the_texel_limit_are_refused(self):
        material, _ = textured_material("Huge", 8)
        material.node_tree.nodes["Image Texture"].image = bpy.data.images.new("Huge", 4100, 4100, alpha=False)
        bpy.ops.mesh.primitive_plane_add(size=1)
        plane = bpy.context.object
        plane.data.materials.append(material)
        with self.assertRaisesRegex(ValueError, "16M texels"):
            paint_surface(plane)

    def test_a_glowing_face_on_a_palette_part_keeps_its_material(self):
        atlas = helpers["catkit_make_palette"](PALETTE, scene=bpy.context.scene)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
        body = bpy.context.object
        helpers["catkit_assign_palette"](body, atlas, "Stone")
        glow = flat_material("Crystal", "#30e0ff")
        shader = glow.node_tree.nodes["Principled BSDF"]
        shader.inputs["Emission Color"].default_value = (0.2, 0.9, 1, 1)
        shader.inputs["Emission Strength"].default_value = 3
        body.data.materials.append(glow)
        top = next(p for p in body.data.polygons if p.normal.z > 0.9)
        top.material_index = len(body.data.materials) - 1
        surface = paint_surface(body, size=128)
        surface.paint("#556b2f", surface.facing((0, -1, 0)), label="moss")
        surface.save()
        top = next(p for p in body.data.polygons if p.normal.z > 0.9)
        self.assertEqual(body.material_slots[top.material_index].material, glow)
        others = {body.material_slots[p.material_index].material.name for p in body.data.polygons if p != top}
        self.assertEqual(others, {"CatKit paint: Cube"})
        self.assertFalse(surface._lost)

    def test_uvs_shifted_by_whole_tiles_paint_the_same_texture(self):
        material, image = textured_material("Tiled", 64)
        bpy.ops.mesh.primitive_plane_add(size=1)
        plane = bpy.context.object
        plane.data.materials.append(material)
        layer = plane.data.uv_layers.active.data
        for loop in layer:
            loop.uv = (loop.uv[0] * 0.8 + 1.1, loop.uv[1] * 0.8 - 1.9)  # one tile right, two down
        surface = paint_surface(plane)
        self.assertFalse(surface.own, surface.reason)
        self.assertIs(surface.image, image)
        surface.paint("#ff0000", surface.box((-1, -1, -1), (0, 1, 1)), label="left half")
        surface.save()
        red = pixels(image)[..., 0] > 0.9
        self.assertGreater(red.sum(), 200)
        self.assertLess(np.flatnonzero(red.any(0)).max(), 64 * 0.6)

    def test_other_faces_of_an_object_sharing_the_texture_are_left_out(self):
        material, image = textured_material("Shared", 64)
        bpy.ops.mesh.primitive_plane_add(size=1, location=(-1, 0, 0))
        a = bpy.context.object
        a.name = "A"
        a.data.materials.append(material)
        for loop in a.data.uv_layers.active.data:
            loop.uv = (0.05 + loop.uv[0] * 0.4, 0.1 + loop.uv[1] * 0.8)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(1, 0, 0.5))
        b = bpy.context.object
        b.name = "B"
        flat = flat_material("Painted metal", "#808080")
        b.data.materials.append(flat)
        b.data.materials.append(material)
        # B shows the texture on its top face only; its flat faces' UVs overlap A's island.
        for polygon in b.data.polygons:
            polygon.material_index = 1 if polygon.normal.z > 0.9 else 0
            for index in polygon.loop_indices:
                u, v = b.data.uv_layers.active.data[index].uv
                b.data.uv_layers.active.data[index].uv = ((0.55 + u * 0.4) if polygon.normal.z > 0.9 else 0.1 + u * 0.3,
                                                          0.1 + v * 0.8 if polygon.normal.z > 0.9 else 0.2 + v * 0.5)
        surface = paint_surface(a)
        self.assertFalse(surface.own, surface.reason)
        self.assertLess(surface._overlap, 0.005)
        surface.paint("#ff0000", surface.part("A"), label="red")
        surface.save()
        self.assertEqual([slot.material for slot in b.material_slots], [flat, material])

    def test_own_false_refuses_a_palette_model(self):
        atlas = helpers["catkit_make_palette"](PALETTE, scene=bpy.context.scene)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
        block = bpy.context.object
        helpers["catkit_assign_palette"](block, atlas, "Stone")
        with self.assertRaisesRegex(ValueError, "palette atlas.*own=None"):
            paint_surface(block, own=False)
        self.assertEqual(block.data.materials[0], atlas["material"])

    def glowing(self):
        material = flat_material("Crystal", "#30e0ff")
        shader = material.node_tree.nodes["Principled BSDF"]
        shader.inputs["Emission Color"].default_value = (0.2, 0.9, 1, 1)
        shader.inputs["Emission Strength"].default_value = 3
        return material

    def palette_cube_with_glowing_top(self, name="Body", location=(0, 0, 0.5), atlas=None):
        atlas = atlas or helpers["catkit_make_palette"](PALETTE, scene=bpy.context.scene)
        bpy.ops.mesh.primitive_cube_add(size=1, location=location)
        body = bpy.context.object
        body.name = name
        helpers["catkit_assign_palette"](body, atlas, "Stone")
        glow = self.glowing()
        body.data.materials.append(glow)
        next(p for p in body.data.polygons if p.normal.z > 0.9).material_index = len(body.data.materials) - 1
        return body, glow, atlas

    def test_painting_a_painted_palette_part_again_keeps_its_glowing_face(self):
        body, glow, _ = self.palette_cube_with_glowing_top()
        first = paint_surface(body, size=128)
        first.paint("#556b2f", first.facing((0, -1, 0)), label="moss")
        first.save()
        second = paint_surface(body)
        self.assertFalse(second.own, second.reason)
        second.paint("#202020", second.facing((1, 0, 0)), label="soot")
        second.save()
        top = next(p for p in body.data.polygons if p.normal.z > 0.9)
        self.assertEqual(body.material_slots[top.material_index].material, glow)

    def test_a_plain_glowing_face_on_a_textured_model_keeps_its_material(self):
        material, image = textured_material("Skin", 64)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
        cube = bpy.context.object
        cube.data.materials.append(material)
        glow = self.glowing()
        cube.data.materials.append(glow)
        uv = cube.data.uv_layers.active.data
        for polygon in cube.data.polygons:
            for corner, index in enumerate(polygon.loop_indices):
                u, v = [(0, 0), (1, 0), (1, 1), (0, 1)][corner]
                uv[index].uv = ((polygon.index + 0.1 + 0.8 * u) / 6, 0.1 + 0.8 * v)
        next(p for p in cube.data.polygons if p.normal.z > 0.9).material_index = 1
        surface = paint_surface(cube)
        self.assertFalse(surface.own, surface.reason)
        self.assertIs(surface.image, image)
        surface.paint("#ff0000", surface.facing((0, -1, 0)), label="front")
        surface.save()
        top = next(p for p in cube.data.polygons if p.normal.z > 0.9)
        self.assertEqual(cube.material_slots[top.material_index].material, glow)

    def test_the_paint_material_exports_once_beside_kept_materials(self):
        body, glow, atlas = self.palette_cube_with_glowing_top()
        # The crystal reads a texture through the default UV map, which must stay its own.
        sparkle = glow.node_tree.nodes.new("ShaderNodeTexImage")
        sparkle.image = bpy.data.images.new("Sparkle", 8, 8)
        glow.node_tree.links.new(sparkle.outputs["Color"], glow.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, -0.5))
        base = bpy.context.object
        base.name = "Base"
        helpers["catkit_assign_palette"](base, atlas, "Stone")
        surface = paint_surface(body, size=128)
        surface.paint("#556b2f", surface.facing((0, -1, 0)), label="moss")
        surface.save()
        self.assertEqual(body.data.uv_layers[0].name, base.data.uv_layers[0].name)
        path = os.path.join(self.work.name, "kept.glb")
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB")
        document = glb_json(path)
        names = [material["name"] for material in document["materials"]]
        self.assertEqual(sorted(names), ["CatKit paint: Body", "Crystal"])
        paint = names.index("CatKit paint: Body")
        crystal = names.index("Crystal")
        for mesh in document["meshes"]:
            for primitive in mesh["primitives"]:
                if primitive["material"] == crystal:
                    texture = document["materials"][crystal]["pbrMetallicRoughness"]["baseColorTexture"]
                    self.assertIn(f"TEXCOORD_{texture.get('texCoord', 0)}", primitive["attributes"])
        self.assertEqual(document["materials"][paint]["pbrMetallicRoughness"]["baseColorTexture"].get("texCoord", 0), 0)

    def test_a_triangle_across_a_tile_edge_is_painted_whole(self):
        material, image = textured_material("Wrapped", 64)
        bpy.ops.mesh.primitive_plane_add(size=1)
        plane = bpy.context.object
        plane.data.materials.append(material)
        for loop in plane.data.uv_layers.active.data:
            loop.uv = (0.7 + loop.uv[0] * 0.5, 0.1 + loop.uv[1] * 0.8)  # u from 0.7 to 1.2
        surface = paint_surface(plane)
        self.assertFalse(surface.own, surface.reason)
        expected = 0.5 * 0.8 * 64 * 64
        self.assertGreater(surface.count, expected * 0.95, f"{surface.count} of about {expected:.0f} texels")
        surface.paint("#ff0000", None, label="all")
        surface.save()
        red = pixels(image)[..., 0] > 0.9
        self.assertTrue(red[:, :12].any() and red[:, 46:].any(), "both sides of the tile edge")

    def test_uv_maps_a_kept_face_reads_without_a_named_node_stay(self):
        body, glow, _ = self.palette_cube_with_glowing_top()
        # The crystal reads UVs through Texture Coordinate -> Mapping -> Image.
        nodes, links = glow.node_tree.nodes, glow.node_tree.links
        coords, mapping, texture = (nodes.new("ShaderNodeTexCoord"), nodes.new("ShaderNodeMapping"),
                                    nodes.new("ShaderNodeTexImage"))
        texture.image = bpy.data.images.new("Facets", 8, 8)
        links.new(coords.outputs["UV"], mapping.inputs["Vector"])
        links.new(mapping.outputs["Vector"], texture.inputs["Vector"])
        links.new(texture.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
        before = np.array([loop.uv[:] for loop in body.data.uv_layers["UVMap"].data])
        surface = paint_surface(body, size=128)
        surface.paint("#556b2f", surface.facing((0, -1, 0)), label="moss")
        surface.save()
        layers = body.data.uv_layers
        self.assertEqual(layers[0].name, "CatKitPaint")
        self.assertIn("UVMap", [layer.name for layer in layers])
        self.assertTrue(layers["UVMap"].active_render)
        np.testing.assert_allclose([loop.uv[:] for loop in layers["UVMap"].data], before)

    def test_a_repeating_texture_goes_straight_to_an_own_texture(self):
        material, image = textured_material("Tiles", 1024)
        bpy.ops.mesh.primitive_plane_add(size=20)
        plane = bpy.context.object
        plane.data.materials.append(material)
        for loop in plane.data.uv_layers.active.data:
            loop.uv = (loop.uv[0] * 50, loop.uv[1] * 50)
        with self.assertRaisesRegex(ValueError, "repeats on Plane.*own=None"):
            paint_surface(plane, own=False)
        started = time.perf_counter()
        surface = paint_surface(plane, size=256)
        self.assertLess(time.perf_counter() - started, 10)
        self.assertTrue(surface.own)
        self.assertIn("repeats on Plane", surface.reason)
        # One triangle wrapping onto itself repeats too.
        mesh = bpy.data.meshes.new("Wrap")
        mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
        layer = mesh.uv_layers.new(name="UVMap")
        for loop, uv in zip(layer.data, [(0.1, 0.1), (1.6, 0.1), (0.1, 0.9)]):
            loop.uv = uv
        lone = bpy.data.objects.new("Wrap", mesh)
        bpy.context.scene.collection.objects.link(lone)
        lone.data.materials.append(textured_material("Wrapping", 64)[0])
        wrapped = paint_surface(lone, size=64)
        self.assertTrue(wrapped.own)
        self.assertIn("repeats on Wrap", wrapped.reason)

    def test_uvs_filling_exactly_one_tile_paint_in_place(self):
        material, image = textured_material("Full", 64)
        bpy.ops.mesh.primitive_plane_add(size=2)
        plane = bpy.context.object
        plane.name = "FullTile"
        plane.data.materials.append(material)
        surface = paint_surface(plane, own=False)
        self.assertFalse(surface.own)


if __name__ == "__main__":
    result = unittest.main(argv=[sys.argv[0]], exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
