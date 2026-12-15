"""Makes models with several textures, and checks that a wrong FBX is noticed.

Usage: blender --background --factory-startup --python blender_convert_test.py -- FOLDER"""

import os
import sys

import bpy

folder = sys.argv[sys.argv.index("--") + 1]
script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts", "blender_convert.py")
with open(script, encoding="utf-8") as stream:
    source, _, _ = stream.read().partition("\ntry:\n    result = ")
convert = {"__name__": "convert", "__file__": script}
exec(compile(source, script, "exec"), convert)


def image(name, color):
    made = bpy.data.images.new(name, 8, 8, alpha=True)
    made.pixels[:] = list(color) * 64
    made.pack()
    return made


def box(name, place, textures):
    """A cube whose material takes one image for each of its inputs."""
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes["Principled BSDF"]
    for field, (picture, color) in textures.items():
        texture = nodes.new("ShaderNodeTexImage")
        texture.image = image(picture, color)
        output = texture.outputs["Color"]
        if field == "Normal":
            texture.image.colorspace_settings.name = "Non-Color"
            between = nodes.new("ShaderNodeNormalMap")
            links.new(output, between.inputs["Color"])
            output = between.outputs["Normal"]
        if field == "Roughness":
            texture.image.colorspace_settings.name = "Non-Color"
            between = nodes.new("ShaderNodeSeparateColor")
            links.new(output, between.inputs["Color"])
            output = between.outputs["Green"]
        if field == "Emission Color":
            shader.inputs["Emission Strength"].default_value = 1
        links.new(output, shader.inputs[field])
    bpy.ops.mesh.primitive_cube_add(size=1, location=(place * 2, 0, 0.5))
    bpy.context.object.name = f"{name} box"
    bpy.context.object.data.materials.append(material)


def save(name, *boxes):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for place, (material, textures) in enumerate(boxes):
        box(material, place, textures)
    path = os.path.join(folder, name)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB")
    return path


red = ("Red", {"Base Color": ("Paint", (1, 0, 0, 1))})
# The same name but for its case is the same file on Windows and macOS.
green = ("Green", {"Base Color": ("paint", (0, 1, 0, 1))})
two = save("two.glb", red, green)
save("maps.glb", red, green, ("Lamp", {
    "Base Color": ("Lamp/paint", (0, 0, 1, 1)), "Emission Color": ("Glow", (1, 1, 0, 1)),
    "Normal": ("Bumps", (0.5, 0.5, 1, 1)), "Roughness": ("Wear", (0, 0.3, 0, 1))}))

# An FBX of other models than the one it should hold.
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=two)
expected = {**convert["described"](), "shown": {}}
swapped = save("swapped.glb", ("Red", green[1]), ("Green", red[1]))
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=swapped)
bpy.data.objects["Red box"].location.x -= 1
convert["ready_textures"]()
wrong = os.path.join(folder, "wrong.fbx")
bpy.ops.export_scene.fbx(filepath=wrong, path_mode="COPY", embed_textures=True)
try:
    convert["compare_fbx"](wrong, expected, ["walk"])
except RuntimeError as error:
    for part in ("Red has another colour texture", "size or position", "no clip walk"):
        assert part in str(error), str(error)
else:
    raise AssertionError("A wrong FBX passed.")

# Textures on a second UV map, one of them tiled, and a cube with a material for each half.
bpy.ops.wm.read_factory_settings(use_empty=True)
box("Label", 0, {"Base Color": ("Label", (1, 0, 0, 1))})
box("Tiles", 1, {"Base Color": ("Tiles", (0, 1, 0, 1)), "Normal": ("Dents", (0.5, 0.5, 1, 1))})
for name, scale, offset in (("Label", 1, 0), ("Tiles", 4, 0.25)):
    nodes, links = (getattr(bpy.data.materials[name].node_tree, kind) for kind in ("nodes", "links"))
    for texture in [node for node in nodes if node.type == "TEX_IMAGE"]:
        uv, mapping = nodes.new("ShaderNodeUVMap"), nodes.new("ShaderNodeMapping")
        # The dents use the first map, unlike their material's colour.
        uv.uv_map = "UVMap" if texture.image.name == "Dents" else "Second"
        mapping.inputs["Scale"].default_value = (scale, scale, 1)
        mapping.inputs["Location"].default_value = (offset, 0, 0)
        links.new(uv.outputs["UV"], mapping.inputs["Vector"])
        links.new(mapping.outputs["Vector"], texture.inputs["Vector"])
for item in bpy.data.objects:
    second = item.data.uv_layers.new(name="Second")
    for corner, value in enumerate(second.uv):
        value.vector = (corner / 24, 0.5)
half = bpy.data.objects["Label box"].data
half.materials.append(bpy.data.materials["Tiles"])
for face in list(half.polygons)[3:]:
    face.material_index = 1
uvs = os.path.join(folder, "uvs.glb")
bpy.ops.export_scene.gltf(filepath=uvs, export_format="GLB")


def written(ready):
    """Whether an FBX of the model holds its textures in place, with or without the step that sees to it."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=uvs)
    convert["ready_textures"]()
    shown = {item.name: convert["shown_uvs"](item) for item in bpy.data.objects}
    left_out = convert["use_first_uv_map"]() if ready else []
    before = {**convert["described"](), "shown": shown}
    path = os.path.join(folder, "uvs.fbx")
    bpy.ops.export_scene.fbx(filepath=path, path_mode="COPY", embed_textures=True)
    try:
        convert["compare_fbx"](path, before, [])
    except RuntimeError as error:
        return left_out, str(error)
    return left_out, None


_, problem = written(ready=False)
assert problem and "Label box has its textures in another place" in problem, problem
left_out, problem = written(ready=True)
assert problem is None, problem
assert left_out == ["Tiles: Normal, on other UVs than its colour"], left_out
first = bpy.data.objects["Label box"].data.uv_layers[0].uv
found = [[round(value, 3) for value in corner.vector] for corner in first]
halves = [(min(corners), max(corners)) for corners in (found[:18], found[18:])]
# glTF measures V from the top, so the tiles turn round the top edge on the way.
assert halves == [([0, 0.5], [0.458, 0.5]), ([2.25, 2], [4.083, 2])], halves
